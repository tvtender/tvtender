// Guide refresh: download every enabled feed, re-match every source's channels, then store
// programmes only for channels players can actually see. Runs in-process (single container).
//
// Feeds: each source's own list (the provider's xmltv.php plus any URLs added on its page) and
// shared feeds (sourceId null) used by every source. Earlier feeds win when several match.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "../db";
import { refreshLogos } from "../logos";
import { visibleChannelWhere } from "../player";
import { downloadProviderXmltv, type SourceWithUrls } from "../xtream";
import { channelCountry, GuideIndex, matchChannels, type FeedChannel } from "./match";
import { guideDays, loadGuideSettings, namedGuidesForAll } from "../guide-settings";
import { isEventChannel } from "./events";
import { is247 } from "./named";
import { downloadPublicTo, downloadTo, readChannels, readProgrammes } from "./xmltv";

const REFRESH_AFTER_MS = 12 * 3_600_000;
const MIN_GAP_MS = 60 * 60_000; // after a run (even a failed one) wait this long unless requested
const REQUEST_DEBOUNCE_MS = 2 * 60_000;
const PAST_MS = 6 * 3_600_000;
const WRITE_BATCH = 5000;

let running = false;
let rerun = false;
let lastRunAt = 0;
let progress = "";
/** Where a running refresh is, for the progress card on Admin → EPG. Phase 1 download, 2 match, 3 store. */
let step = { phase: 0, at: 0, of: 0, item: "", startedAt: 0 };
/** How the last refresh went. */
let lastRun: { tookMs: number; feeds: number; failed: string[] } | null = null;
const setStep = (phase: number, at: number, of: number, item: string, text: string) => {
  step = { ...step, phase, at, of, item };
  progress = text;
};

export function guideStatus() {
  return {
    running,
    progress,
    lastRunAt: lastRunAt ? new Date(lastRunAt) : null,
    step: running ? step : null,
    lastRun,
  };
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

export type FeedRow = { id: string; name: string; url: string | null; sourceId: string | null; priority: number };

/** Feeds a source uses, in priority order: its own first, then shared ones. */
export async function feedsForSource(sourceId: string): Promise<FeedRow[]> {
  const sel = { id: true, name: true, url: true, sourceId: true, priority: true } as const;
  const [own, shared] = await Promise.all([
    db.epgSource.findMany({ where: { sourceId, enabled: true }, orderBy: { priority: "asc" }, select: sel }),
    db.epgSource.findMany({ where: { sourceId: null, enabled: true }, orderBy: { priority: "asc" }, select: sel }),
  ]);
  return [...own, ...shared];
}

/** A feed preview (preview.ts) is downloading or matching: scheduled refreshes wait for it (memory). */
let previewing = false;
/** Refresh now was clicked during a preview: it starts when the preview ends. */
let afterPreview = false;
export const setPreviewing = (on: boolean) => {
  previewing = on;
  if (!on && afterPreview) {
    afterPreview = false;
    startGuideRefresh();
  }
};

export async function loadFeedChannels(feeds: FeedRow[]): Promise<FeedChannel[]> {
  const out: FeedChannel[] = [];
  for (const f of feeds) {
    const rows = await db.epgChannel.findMany({ where: { epgSourceId: f.id }, select: { xmltvId: true, name: true } });
    for (const r of rows) out.push({ feedId: f.id, xmltvId: r.xmltvId, name: r.name });
  }
  return out;
}

/**
 * Channels in use (some playlist channel is matched to them) that this download of the feed left out,
 * but that still have stored programmes ahead. A feed often drops a channel for one download; keeping
 * it means its guide doesn't go blank until the next refresh. Kept until its stored data runs out.
 */
async function droppedInUse(feedId: string, present: string[]) {
  return db.$queryRaw<{ id: string; name: string; icon: string | null }[]>`
    SELECT ec."xmltvId" AS id, ec.name, ec.icon
    FROM "EpgChannel" ec
    WHERE ec."epgSourceId" = ${feedId}
      AND ec."xmltvId" IN (SELECT DISTINCT c."epgMatch" FROM "Channel" c WHERE c."epgMatchFeedId" = ${feedId})
      AND NOT (ec."xmltvId" = ANY(${present}::text[]))
      AND EXISTS (SELECT 1 FROM "Program" p
                  WHERE p."epgSourceId" = ${feedId} AND p."epgChannelId" = ec."xmltvId" AND p.stop > now())`;
}

async function storeFeedChannels(feedId: string, chans: { id: string; name: string; icon: string | null }[]) {
  const seen = new Set<string>();
  const unique = chans.filter((c) => !seen.has(c.id) && seen.add(c.id));
  await db.$transaction(
    async (tx) => {
      await tx.epgChannel.deleteMany({ where: { epgSourceId: feedId } });
      for (let i = 0; i < unique.length; i += WRITE_BATCH) {
        const b = unique.slice(i, i + WRITE_BATCH);
        await tx.$executeRaw`
          INSERT INTO "EpgChannel" ("id", "epgSourceId", "xmltvId", "name", "icon")
          SELECT gen_random_uuid()::text, ${feedId}::text, x, n, ic
          FROM unnest(${b.map((c) => c.id)}::text[], ${b.map((c) => c.name)}::text[], ${b.map((c) => c.icon)}::text[]) AS t(x, n, ic)`;
      }
    },
    { timeout: 5 * 60_000 },
  );
  return unique.length;
}

/** Re-matches all channels of one source against its feeds. Returns per-feed wanted ids (visible only). */
export async function rematchSource(sourceId: string) {
  const feeds = await feedsForSource(sourceId);
  await loadGuideSettings(); // ignore words, guide days, logo library (Admin → Settings)
  const index = new GuideIndex(await loadFeedChannels(feeds), new Map());
  const channels = await db.channel.findMany({
    where: { sourceId },
    select: { id: true, name: true, epgChannelId: true, epgOverride: true, category: { select: { name: true } } },
  });
  const forMatch = channels.map((c) => ({ ...c, categoryName: c.category?.name ?? null }));
  const results = matchChannels(forMatch, index);
  // Event / PPV channels without a guide get one built from their name (see events.ts).
  const byId = new Map(forMatch.map((c) => [c.id, c]));
  const now = new Date();
  for (const r of results) {
    if (r.target || r.how) continue;
    const c = byId.get(r.id)!;
    if (isEventChannel(c.name, c.categoryName, channelCountry(c), now)) r.how = "event";
    // 24/7 channels, and with the setting on every other channel, get a guide made from the name (named.ts).
    else if (is247(c.name, c.categoryName) || namedGuidesForAll()) r.how = "named";
  }
  for (let i = 0; i < results.length; i += WRITE_BATCH) {
    const b = results.slice(i, i + WRITE_BATCH);
    await db.$executeRaw`
      UPDATE "Channel" AS c SET "epgMatch" = t.m, "epgMatchFeedId" = t.f, "epgMatchHow" = t.h
      FROM unnest(${b.map((r) => r.id)}::text[], ${b.map((r) => r.target?.xmltvId ?? null)}::text[],
                  ${b.map((r) => r.target?.feedId ?? null)}::text[], ${b.map((r) => r.how)}::text[]) AS t(id, m, f, h)
      WHERE c."id" = t.id
        AND (c."epgMatch" IS DISTINCT FROM t.m OR c."epgMatchFeedId" IS DISTINCT FROM t.f OR c."epgMatchHow" IS DISTINCT FROM t.h)`;
  }

  const visible = await db.channel.findMany({
    // Visible channels, plus channels on players' own lists (those may be hidden on the playlist).
    where: { OR: [visibleChannelWhere(sourceId), { sourceId, playerChannels: { some: { login: { customList: true, revokedAt: null } } } }] },
    select: { epgMatch: true, epgMatchFeedId: true, epgMatchHow: true },
  });
  const wanted = new Map<string, Set<string>>();
  const byHow: Record<string, number> = {};
  const real = visible.filter((v) => v.epgMatchHow !== "separator"); // the provider's dividers aren't channels
  for (const v of real) {
    if (!v.epgMatch || !v.epgMatchFeedId) continue;
    let s = wanted.get(v.epgMatchFeedId);
    if (!s) wanted.set(v.epgMatchFeedId, (s = new Set()));
    s.add(v.epgMatch);
    byHow[v.epgMatchHow ?? "?"] = (byHow[v.epgMatchHow ?? "?"] ?? 0) + 1;
  }
  const matched = Object.values(byHow).reduce((a, b) => a + b, 0);
  // Coverage (see coverage.ts): where the guides come from. The provider's own feed has no URL.
  const providerFeeds = new Set(feeds.filter((f) => !f.url).map((f) => f.id));
  const fromProvider = real.filter((v) => v.epgMatch && v.epgMatchFeedId && providerFeeds.has(v.epgMatchFeedId)).length;
  const built = real.filter((v) => !v.epgMatch && (v.epgMatchHow === "event" || v.epgMatchHow === "named")).length;
  return { wanted, visible: real.length, matched, byHow, feedChannels: index.size, fromProvider, fromPublic: matched - fromProvider, built };
}

/** Replaces a feed's programmes with this download's, except for `keep` (channels it left out, see droppedInUse). */
async function storeProgrammes(feedId: string, path: string, wanted: Set<string>, keep: string[], shiftMinutes: number) {
  const now = Date.now();
  const shift = shiftMinutes * 60_000;
  // The window is in corrected time; the file's times are shift behind it.
  const from = new Date(now - PAST_MS - shift);
  const to = new Date(now + guideDays() * 86_400_000 - shift);
  const moved = (d: Date) => new Date(d.getTime() + shift).toISOString();
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`DELETE FROM "Program" WHERE "epgSourceId" = ${feedId} AND NOT ("epgChannelId" = ANY(${keep}::text[]))`;
      if (!wanted.size) return 0;
      return readProgrammes(path, wanted, from, to, async (rows) => {
        await tx.$executeRaw`
          INSERT INTO "Program" ("epgSourceId", "epgChannelId", "start", "stop", "title", "description", "subTitle", "category", "flags")
          SELECT ${feedId}::text, ch, s::timestamp, e::timestamp, ti, de, su, ca, fl
          FROM unnest(${rows.map((r) => r.channel)}::text[], ${rows.map((r) => moved(r.start))}::text[],
                      ${rows.map((r) => moved(r.stop))}::text[], ${rows.map((r) => r.title)}::text[],
                      ${rows.map((r) => r.description)}::text[], ${rows.map((r) => r.subTitle)}::text[],
                      ${rows.map((r) => r.category)}::text[], ${rows.map((r) => r.flags)}::int[]) AS t(ch, s, e, ti, de, su, ca, fl)`;
      });
    },
    { timeout: 20 * 60_000, maxWait: 30_000 },
  );
}

/** Full refresh of every feed and every source. Concurrent calls queue one re-run. */
export async function refreshGuides(): Promise<void> {
  if (running) {
    rerun = true;
    return;
  }
  if (previewing) {
    afterPreview = true;
    return;
  }
  running = true;
  const startedAt = new Date();
  step = { phase: 1, at: 0, of: 0, item: "", startedAt: startedAt.getTime() };
  const failed = new Set<string>();
  let feedCount = 0;
  await loadGuideSettings().catch((err) => console.error("[guide] settings", err)); // days kept, logo library, ignore words
  const dir = await mkdtemp(join(tmpdir(), "guide-"));
  // Peak memory during the refresh, sampled every 2 s, so the heap cap can be sized from real use.
  const peak = { heap: 0, rss: 0 };
  const sample = () => {
    const m = process.memoryUsage();
    peak.heap = Math.max(peak.heap, m.heapUsed);
    peak.rss = Math.max(peak.rss, m.rss);
  };
  const sampler = setInterval(sample, 2000);
  sampler.unref();
  try {
    const sources = await db.source.findMany({
      where: { enabled: true, OR: [{ ownerUserId: null }, { owner: { disabled: false } }] },
      select: { id: true, type: true, username: true, passwordEnc: true, urls: true },
    });
    const sourceById = new Map<string, SourceWithUrls & { type: string }>(sources.map((s) => [s.id, s]));
    const feeds = await db.epgSource.findMany({
      where: { enabled: true, OR: [{ sourceId: null }, { sourceId: { in: sources.map((s) => s.id) } }] },
      orderBy: { priority: "asc" },
    });

    // 1. Download each feed once and refresh its channel list.
    feedCount = feeds.length;
    const files = new Map<string, string>();
    const kept = new Map<string, string[]>(); // feed id → channels this download left out but still in use
    for (const [i, f] of feeds.entries()) {
      setStep(1, i + 1, feeds.length, f.name, `Downloading ${f.name} (${i + 1}/${feeds.length})…`);
      const path = join(dir, `${f.id}.xml`);
      try {
        if (f.url) await (f.fromPlaylist ? downloadPublicTo : downloadTo)(f.url, path);
        else {
          const src = f.sourceId ? sourceById.get(f.sourceId) : null;
          if (!src || src.type !== "XTREAM") continue; // only Xtream servers have xmltv.php
          await downloadProviderXmltv(src, path, downloadTo);
        }
        setStep(1, i + 1, feeds.length, f.name, `Reading ${f.name} channels…`);
        const read = await readChannels(path);
        const dropped = await droppedInUse(f.id, read.channels.map((c) => c.id));
        if (dropped.length) {
          kept.set(f.id, dropped.map((d) => d.id));
          console.log(`[guide] ${f.name}: kept the stored guide of ${dropped.length} channel(s) missing from this download`);
        }
        const count = await storeFeedChannels(f.id, [...read.channels, ...dropped]);
        await db.epgSource.update({ where: { id: f.id }, data: { channelCount: count, dataUntil: read.until && new Date(read.until.getTime() + f.shiftMinutes * 60_000), lastError: null } });
        files.set(f.id, path);
      } catch (err) {
        console.error(`[guide] feed ${f.name} failed: ${msg(err)}`);
        failed.add(f.name);
        await db.epgSource.update({ where: { id: f.id }, data: { lastError: msg(err) } });
      }
    }

    // 2. Match channels, source by source, and collect what each feed must keep.
    const wanted = new Map<string, Set<string>>();
    for (const [i, s] of sources.entries()) {
      setStep(2, i + 1, sources.length, "", `Matching channels (${i + 1}/${sources.length})…`);
      const log = await db.syncLog.create({ data: { sourceId: s.id, type: "EPG" } });
      try {
        const r = await rematchSource(s.id);
        // Fallback logos depend on the guide match, so they are refreshed right after it.
        setStep(2, i + 1, sources.length, "logos", `Matching logos (${i + 1}/${sources.length})…`);
        const logos = await refreshLogos(s.id, visibleChannelWhere(s.id)).catch((err) => {
          console.error(`[logos] source ${s.id} failed: ${msg(err)}`);
          return null;
        });
        for (const [feedId, ids] of r.wanted) {
          const all = wanted.get(feedId) ?? new Set<string>();
          ids.forEach((id) => all.add(id));
          wanted.set(feedId, all);
        }
        await db.syncLog.update({
          where: { id: log.id },
          data: {
            status: "OK",
            finishedAt: new Date(),
            stats: { visible: r.visible, matched: r.matched, byHow: r.byHow, feedChannels: r.feedChannels, fromProvider: r.fromProvider, fromPublic: r.fromPublic, built: r.built, logos },
            message:
              `Guide matched for ${r.matched.toLocaleString()} of ${r.visible.toLocaleString()} visible channels` +
              (logos ? `; logos: ${logos.team.toLocaleString()} team, ${logos.library.toLocaleString()} from tv-logos, ${logos.org.toLocaleString()} from iptv-org, ${logos.guide.toLocaleString()} from guide feeds` : ""),
          },
        });
      } catch (err) {
        await db.syncLog.update({ where: { id: log.id }, data: { status: "ERROR", finishedAt: new Date(), message: msg(err) } });
      }
      await db.source.updateMany({
        where: { id: s.id, guideRequestedAt: { lte: startedAt } },
        data: { guideRequestedAt: null },
      });
    }

    // 3. Programmes, for matched visible channels only.
    const stored = feeds.filter((f) => files.has(f.id));
    for (const [i, f] of stored.entries()) {
      const path = files.get(f.id)!;
      setStep(3, i + 1, stored.length, f.name, `Storing ${f.name} programmes…`);
      try {
        const keep = kept.get(f.id) ?? [];
        const want = new Set(wanted.get(f.id) ?? []);
        keep.forEach((id) => want.delete(id)); // not in this file anyway
        const count = await storeProgrammes(f.id, path, want, keep, f.shiftMinutes);
        await db.epgSource.update({ where: { id: f.id }, data: { programCount: count, lastSyncAt: new Date(), lastError: null } });
      } catch (err) {
        console.error(`[guide] programmes for ${f.name} failed: ${msg(err)}`);
        failed.add(f.name);
        await db.epgSource.update({ where: { id: f.id }, data: { lastError: msg(err) } });
      }
      await rm(path, { force: true });
    }
    await db.program.deleteMany({ where: { stop: { lt: new Date(Date.now() - PAST_MS) } } });
    sample();
    const mb = (n: number) => Math.round(n / 1048576);
    console.log(
      `[guide] refresh done in ${Math.round((Date.now() - startedAt.getTime()) / 1000)}s` +
        ` (peak heap ${mb(peak.heap)} MB, peak rss ${mb(peak.rss)} MB)`,
    );
  } catch (err) {
    console.error("[guide] refresh failed:", err);
  } finally {
    clearInterval(sampler);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    running = false;
    progress = "";
    lastRunAt = Date.now();
    lastRun = { tookMs: lastRunAt - startedAt.getTime(), feeds: feedCount, failed: [...failed] };
    if (rerun) {
      rerun = false;
      void refreshGuides();
    }
  }
}

export function startGuideRefresh() {
  void refreshGuides().catch((err) => console.error("[guide]", err));
}

/** Marks a source's guide as stale (visible channels changed). The scheduler picks it up. */
export async function requestGuideRefresh(sourceId: string) {
  await db.source.update({ where: { id: sourceId }, data: { guideRequestedAt: new Date() } }).catch(() => {});
}

/** Called from the scheduler tick. */
export async function runDueGuides() {
  if (running || previewing) return;
  const requested = await db.source.findFirst({
    where: { guideRequestedAt: { lt: new Date(Date.now() - REQUEST_DEBOUNCE_MS) } },
    select: { id: true },
  });
  if (!requested && Date.now() - lastRunAt < MIN_GAP_MS) return;
  const stale = await db.epgSource.findFirst({
    where: {
      enabled: true,
      OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: new Date(Date.now() - REFRESH_AFTER_MS) } }],
      AND: [{ OR: [{ sourceId: null }, { source: { enabled: true } }] }],
    },
    select: { id: true },
  });
  if (requested || stale) await refreshGuides();
}

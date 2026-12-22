// Guide refresh: download every enabled feed, re-match every source's channels, then store
// programmes only for channels players can actually see. Runs in-process (single container).
//
// Feeds: each source's own list (the provider's xmltv.php plus any URLs added on its page) and
// shared feeds (sourceId null) used by every source. Earlier feeds win when several match.
//
// Quick update: showing or hiding categories or channels only changes which channels are visible, so a
// full refresh (minutes: every feed downloaded again, every programme rewritten) isn't needed for it. A
// full refresh keeps each feed's download in CACHE_DIR, with the channels whose programmes it stored;
// a playlist that asks for a refresh then only gets its channels matched again and programmes added
// for channels that have none yet, read from the kept files. Channels hidden since keep theirs until
// the next full refresh, which also comes after 12 h, when nothing is kept (a new container), and after
// changes that move programme times or the window (guide days, a feed's time shift).
import { Prisma } from "@prisma/client";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, refreshStats } from "../db";
import { refreshLogos } from "../logos";
import { visibleChannelWhere } from "../player";
import { withCategory } from "../with-category";
import { downloadProviderXmltv, type SourceWithUrls } from "../xtream";
import { channelCountry, GuideIndex, matchChannels, type FeedChannel } from "./match";
import { guideDays, loadGuideSettings, namedGuidesForAll } from "../guide-settings";
import { isEventChannel } from "./events";
import { is247 } from "./named";
import { downloadPublicTo, downloadTo, readChannels, readProgrammes } from "./xmltv";

const REFRESH_AFTER_MS = 12 * 3_600_000;
const MIN_GAP_MS = 60 * 60_000; // after a run (even a failed one) wait this long unless requested
const REQUEST_DEBOUNCE_MS = Number(process.env.GUIDE_REQUEST_DEBOUNCE_MS) || 2 * 60_000; // the env is for the e2e tests
const PAST_MS = 6 * 3_600_000;
const WRITE_BATCH = 5000;

/** Each feed's last full download (<feed id>.xml) and what was stored from it (<feed id>.json). */
const CACHE_DIR = join(tmpdir(), "tvtender-guides");
/** Present when the next refresh must be a full one (see requestFullGuideRefresh). */
const FULL_MARKER = join(CACHE_DIR, "full-requested");
type FeedCache = { downloadedAt: number; shiftMinutes: number; stored: string[] };
const cacheFile = (feedId: string) => join(CACHE_DIR, `${feedId}.xml`);
const cacheMeta = (feedId: string) => join(CACHE_DIR, `${feedId}.json`);

async function readFeedCache(feedId: string): Promise<FeedCache | null> {
  try {
    const meta = JSON.parse(await readFile(cacheMeta(feedId), "utf8")) as FeedCache;
    if (!existsSync(cacheFile(feedId)) || Date.now() - meta.downloadedAt > REFRESH_AFTER_MS) return null;
    return meta;
  } catch {
    return null;
  }
}
const writeFeedCache = (feedId: string, meta: FeedCache) => writeFile(cacheMeta(feedId), JSON.stringify(meta));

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
  const channels = await withCategory(sourceId, db.channel.findMany({
    where: { sourceId },
    select: { id: true, name: true, epgChannelId: true, epgOverride: true, categoryId: true },
  }));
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

const PROGRAM = Prisma.raw('"Program"');
const INCOMING = Prisma.raw('"incoming_programs"');
/** The same programme in both tables, down to its description and marks. */
const SAME_PROGRAMME = Prisma.sql`i."epgChannelId" = p."epgChannelId" AND i.start = p.start AND i.stop = p.stop AND i.title = p.title
  AND i.flags = p.flags AND i.description IS NOT DISTINCT FROM p.description
  AND i."subTitle" IS NOT DISTINCT FROM p."subTitle" AND i.category IS NOT DISTINCT FROM p.category`;

/**
 * Makes a feed's stored programmes match this download, except for `keep` (channels it left out, see droppedInUse).
 * Most programmes are the same as at the last refresh, so the download goes into a temporary table first and only the
 * differences are written. Rewriting all of them (a few hundred thousand rows, twice a day) grew the table to several
 * times its size and pushed everything else out of a small server's memory.
 */
async function storeProgrammes(feedId: string, path: string, wanted: Set<string>, keep: string[], shiftMinutes: number) {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`
        CREATE TEMP TABLE ${INCOMING} ("epgSourceId" text, "epgChannelId" text, start timestamp(3), stop timestamp(3), title text,
                                       description text, "subTitle" text, category text, flags int) ON COMMIT DROP`;
      const count = await insertProgrammes(tx, feedId, path, wanted, shiftMinutes, INCOMING);
      // Joined by hashing, never row by row: right after an install or a clean-up the planner thinks these tables are
      // tiny, and looking every programme up one at a time takes minutes.
      await tx.$executeRaw`SET LOCAL enable_nestloop = off`;
      await tx.$executeRaw`ANALYZE ${INCOMING}`;
      await tx.$executeRaw`
        DELETE FROM "Program" p WHERE p."epgSourceId" = ${feedId} AND NOT (p."epgChannelId" = ANY(${keep}::text[]))
          AND NOT EXISTS (SELECT 1 FROM ${INCOMING} i WHERE ${SAME_PROGRAMME})`;
      await tx.$executeRaw`DELETE FROM ${INCOMING} i USING "Program" p WHERE p."epgSourceId" = ${feedId} AND ${SAME_PROGRAMME}`;
      await tx.$executeRaw`
        INSERT INTO "Program" ("epgSourceId", "epgChannelId", "start", "stop", "title", "description", "subTitle", "category", "flags")
        SELECT "epgSourceId", "epgChannelId", start, stop, title, description, "subTitle", category, flags FROM ${INCOMING}`;
      return count;
    },
    { timeout: 20 * 60_000, maxWait: 30_000 },
  );
}

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

/** Adds the file's programmes for `wanted` channels, within the guide window. Deletes nothing. */
async function insertProgrammes(tx: Tx, feedId: string, path: string, wanted: Set<string>, shiftMinutes: number, table = PROGRAM) {
  if (!wanted.size) return 0;
  const now = Date.now();
  const shift = shiftMinutes * 60_000;
  // The window is in corrected time; the file's times are shift behind it.
  const from = new Date(now - PAST_MS - shift);
  const to = new Date(now + guideDays() * 86_400_000 - shift);
  const moved = (d: Date) => new Date(d.getTime() + shift).toISOString();
  return readProgrammes(path, wanted, from, to, async (rows) => {
    await tx.$executeRaw`
      INSERT INTO ${table} ("epgSourceId", "epgChannelId", "start", "stop", "title", "description", "subTitle", "category", "flags")
      SELECT ${feedId}::text, ch, s::timestamp, e::timestamp, ti, de, su, ca, fl
      FROM unnest(${rows.map((r) => r.channel)}::text[], ${rows.map((r) => moved(r.start))}::text[],
                  ${rows.map((r) => moved(r.stop))}::text[], ${rows.map((r) => r.title)}::text[],
                  ${rows.map((r) => r.description)}::text[], ${rows.map((r) => r.subTitle)}::text[],
                  ${rows.map((r) => r.category)}::text[], ${rows.map((r) => r.flags)}::int[]) AS t(ch, s, e, ti, de, su, ca, fl)`;
  });
}

/**
 * Matches one source's channels again (and its fallback logos), with a line in its sync log, and clears its
 * refresh request. Returns the channels each feed must have programmes for (empty when matching failed).
 */
async function matchSource(sourceId: string, startedAt: Date, note: string): Promise<Map<string, Set<string>>> {
  const log = await db.syncLog.create({ data: { sourceId, type: "EPG" } });
  let wanted = new Map<string, Set<string>>();
  try {
    const r = await rematchSource(sourceId);
    wanted = r.wanted;
    // Fallback logos depend on the guide match, so they are refreshed right after it.
    const logos = await refreshLogos(sourceId, visibleChannelWhere(sourceId)).catch((err) => {
      console.error(`[logos] source ${sourceId} failed: ${msg(err)}`);
      return null;
    });
    await db.syncLog.update({
      where: { id: log.id },
      data: {
        status: "OK",
        finishedAt: new Date(),
        stats: { visible: r.visible, matched: r.matched, byHow: r.byHow, feedChannels: r.feedChannels, fromProvider: r.fromProvider, fromPublic: r.fromPublic, built: r.built, logos },
        message:
          `Guide matched for ${r.matched.toLocaleString()} of ${r.visible.toLocaleString()} visible channels` +
          (logos ? `; logos: ${logos.team.toLocaleString()} team, ${logos.library.toLocaleString()} from tv-logos, ${logos.org.toLocaleString()} from iptv-org, ${logos.guide.toLocaleString()} from guide feeds` : "") +
          note,
      },
    });
  } catch (err) {
    await db.syncLog.update({ where: { id: log.id }, data: { status: "ERROR", finishedAt: new Date(), message: msg(err) } });
  }
  await db.source.updateMany({ where: { id: sourceId, guideRequestedAt: { lte: startedAt } }, data: { guideRequestedAt: null } });
  return wanted;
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
  await mkdir(CACHE_DIR, { recursive: true });
  await rm(FULL_MARKER, { force: true }); // this run is the full one that was asked for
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
      const path = cacheFile(f.id);
      // Downloaded beside the kept copy, which it replaces only once it's complete.
      const part = `${path}.part`;
      try {
        if (f.url) await (f.fromPlaylist ? downloadPublicTo : downloadTo)(f.url, part);
        else {
          const src = f.sourceId ? sourceById.get(f.sourceId) : null;
          if (!src || src.type !== "XTREAM") continue; // only Xtream servers have xmltv.php
          await downloadProviderXmltv(src, part, downloadTo);
        }
        await rm(cacheMeta(f.id), { force: true }); // what was stored from the old file no longer holds
        await rename(part, path);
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
        await rm(part, { force: true });
        console.error(`[guide] feed ${f.name} failed: ${msg(err)}`);
        failed.add(f.name);
        await db.epgSource.update({ where: { id: f.id }, data: { lastError: msg(err) } });
      }
    }

    // 2. Match channels, source by source, and collect what each feed must keep.
    const wanted = new Map<string, Set<string>>();
    for (const [i, s] of sources.entries()) {
      setStep(2, i + 1, sources.length, "", `Matching channels (${i + 1}/${sources.length})…`);
      const r = await matchSource(s.id, startedAt, "");
      for (const [feedId, ids] of r) {
        const all = wanted.get(feedId) ?? new Set<string>();
        ids.forEach((id) => all.add(id));
        wanted.set(feedId, all);
      }
    }

    // 3. Programmes, for matched visible channels only.
    const stored = feeds.filter((f) => files.has(f.id));
    for (const [i, f] of stored.entries()) {
      const path = files.get(f.id)!;
      setStep(3, i + 1, stored.length, f.name, `Storing ${f.name} programs…`);
      try {
        const keep = kept.get(f.id) ?? [];
        const want = new Set(wanted.get(f.id) ?? []);
        keep.forEach((id) => want.delete(id)); // not in this file anyway
        const count = await storeProgrammes(f.id, path, want, keep, f.shiftMinutes);
        await db.epgSource.update({ where: { id: f.id }, data: { programCount: count, lastSyncAt: new Date(), lastError: null } });
        // Kept for quick updates: the file, and the channels that now have their programmes stored.
        await writeFeedCache(f.id, { downloadedAt: Date.now(), shiftMinutes: f.shiftMinutes, stored: [...want, ...keep] });
      } catch (err) {
        console.error(`[guide] programs for ${f.name} failed: ${msg(err)}`);
        failed.add(f.name);
        await db.epgSource.update({ where: { id: f.id }, data: { lastError: msg(err) } });
        await rm(path, { force: true });
      }
    }
    // Files of feeds that are gone or turned off.
    const current = new Set(feeds.map((f) => f.id));
    for (const name of await readdir(CACHE_DIR).catch(() => [] as string[])) {
      const id = name.replace(/\.(xml|json|xml\.part)$/, "");
      if (id !== name && !current.has(id)) await rm(join(CACHE_DIR, name), { force: true });
    }
    await db.program.deleteMany({ where: { stop: { lt: new Date(Date.now() - PAST_MS) } } });
    await refreshStats("guide");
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

/**
 * For changes that move programme times or the guide window (guide days, a feed's time shift): the next
 * refresh is a full one, since the programmes already stored are no longer right.
 */
export async function requestFullGuideRefresh(sourceIds: string[]) {
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(FULL_MARKER, new Date().toISOString());
  for (const id of sourceIds) await requestGuideRefresh(id);
}

/**
 * Quick update for the sources that asked (see the top of this file). False when nothing is kept from a
 * full refresh yet, so the caller runs a full one instead.
 */
async function quickRefresh(sourceIds: string[]): Promise<boolean> {
  const feeds = await db.epgSource.findMany({ where: { enabled: true }, select: { id: true, name: true } });
  const caches = new Map<string, FeedCache>();
  for (const f of feeds) {
    const c = await readFeedCache(f.id);
    if (c) caches.set(f.id, c);
  }
  if (!caches.size) return false;
  if (running || previewing) return true; // a refresh started while the caches were read: it covers this request

  running = true;
  const startedAt = new Date();
  step = { phase: 2, at: 0, of: 0, item: "", startedAt: startedAt.getTime() };
  try {
    await loadGuideSettings().catch((err) => console.error("[guide] settings", err));
    const wanted = new Map<string, Set<string>>();
    for (const [i, id] of sourceIds.entries()) {
      setStep(2, i + 1, sourceIds.length, "", `Matching channels (${i + 1}/${sourceIds.length})…`);
      for (const [feedId, ids] of await matchSource(id, startedAt, " (quick update)")) {
        const all = wanted.get(feedId) ?? new Set<string>();
        ids.forEach((x) => all.add(x));
        wanted.set(feedId, all);
      }
    }
    // Programmes only for channels that have none stored yet; hidden ones keep theirs until the next full refresh.
    let added = 0;
    const todo = [...wanted].filter(([feedId]) => caches.has(feedId));
    for (const [i, [feedId, ids]] of todo.entries()) {
      const cache = caches.get(feedId)!;
      const stored = new Set(cache.stored);
      const missing = new Set([...ids].filter((x) => !stored.has(x)));
      if (!missing.size) continue;
      const name = feeds.find((f) => f.id === feedId)?.name ?? "";
      setStep(3, i + 1, todo.length, name, `Adding ${name} programs…`);
      const count = await db.$transaction((tx) => insertProgrammes(tx, feedId, cacheFile(feedId), missing, cache.shiftMinutes), {
        timeout: 10 * 60_000,
        maxWait: 30_000,
      });
      await db.epgSource.update({ where: { id: feedId }, data: { programCount: { increment: count } } });
      await writeFeedCache(feedId, { ...cache, stored: [...stored, ...missing] });
      added += count;
    }
    if (added) await refreshStats("guide");
    console.log(`[guide] quick update in ${Math.round((Date.now() - startedAt.getTime()) / 1000)}s (${added.toLocaleString()} programs added)`);
  } catch (err) {
    console.error("[guide] quick update failed:", err);
  } finally {
    running = false;
    progress = "";
    if (rerun) {
      rerun = false;
      void refreshGuides();
    }
  }
  return true;
}

/** Called from the scheduler tick. */
export async function runDueGuides() {
  if (running || previewing) return;
  const requested = await db.source.findMany({
    where: { guideRequestedAt: { lt: new Date(Date.now() - REQUEST_DEBOUNCE_MS) } },
    select: { id: true },
  });
  if (!requested.length && Date.now() - lastRunAt < MIN_GAP_MS) return;
  const stale = await db.epgSource.findFirst({
    where: {
      enabled: true,
      OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: new Date(Date.now() - REFRESH_AFTER_MS) } }],
      AND: [{ OR: [{ sourceId: null }, { source: { enabled: true } }] }],
    },
    select: { id: true },
  });
  if (stale || (requested.length && existsSync(FULL_MARKER))) return refreshGuides();
  if (requested.length && !(await quickRefresh(requested.map((r) => r.id)))) await refreshGuides();
}

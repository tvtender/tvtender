import { mkdtemp, rm } from "node:fs/promises";
import { applyPendingFixes } from "./carry-fixes";
import { relinkLists } from "./channel-list";
import { afterSyncTvIds } from "./tv-ids";
import { removeStaleVodCategories, syncVodCategories, type VodSyncResult } from "./vod";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptSecret, encryptSecret } from "./crypto";
import { db, refreshStats } from "./db";
import { downloadTo } from "./epg/xmltv";
import { addressSecrets, redactLogin } from "./redact";
import { syncIsDue } from "./sync-interval";
import { PlaylistError, readPlaylist, streamIdFor, type PlaylistEntry } from "./m3u";
import {
  getAccountInfo,
  getLiveCategories,
  withLiveStreams,
  USER_AGENT,
  XtreamError,
  type SourceWithUrls,
  type XtreamLiveStream,
} from "./xtream";

const BATCH = 1000;
const STALE_RUN_MS = 30 * 60_000;
/** A much shorter list is believed after this long: the provider has really dropped the channels. */
const SHORT_LIST_MS = 3 * 86_400_000;
const CHECK_AFTER_MS = 60 * 60_000; // light account check for Xtream sources between full syncs

// One sync per source at a time inside this process. The app runs as a single container.
const running = new Set<string>();
/** Sources to sync again as soon as their running sync finishes. */
const again = new Set<string>();

export function isSyncRunning(sourceId: string) {
  return running.has(sourceId);
}

async function loadSource(sourceId: string) {
  return db.source.findUniqueOrThrow({
    where: { id: sourceId },
    select: { id: true, type: true, username: true, passwordEnc: true, playlistUrlEnc: true, vodEnabled: true, shortListAt: true, skipNewCategories: true, urls: true },
  });
}

function errorMessage(err: unknown) {
  // Hidden before cut: a provider login cut in half would no longer be recognised.
  return redactLogin(err instanceof Error ? err.message : String(err)).slice(0, 1000);
}

// ---------- Playlist download (M3U sources) ----------

async function downloadPlaylist(playlistUrlEnc: string | null, dir: string) {
  if (!playlistUrlEnc) throw new PlaylistError("No playlist URL configured");
  const path = join(dir, "playlist.m3u");
  let url = "";
  try {
    url = decryptSecret(playlistUrlEnc);
    await downloadTo(url, path, USER_AGENT);
  } catch (err) {
    // The playlist URL carries the login and its host is the server: neither goes into the stored message.
    const m = redactLogin(errorMessage(err), addressSecrets(url ? [url] : []));
    const hint = /HTTP (401|403)\b/.test(m)
      ? " (login rejected?)"
      : /HTTP (884|[6-9]\d\d)\b/.test(m)
        ? " (the provider has turned off M3U downloads; add it as Xtream Codes instead)"
        : "";
    throw new PlaylistError(`Playlist download failed: ${m}${hint}`);
  }
  return path;
}

/** Checks the login on the first working mirror (Xtream) or that the playlist loads (M3U). */
export async function testSource(sourceId: string) {
  const source = await loadSource(sourceId);
  try {
    if (source.type === "M3U") {
      const dir = await mkdtemp(join(tmpdir(), "m3u-test-"));
      try {
        let n = 0;
        const path = await downloadPlaylist(source.playlistUrlEnc, dir);
        await readPlaylist(path, async () => {
          n++;
        });
        if (!n) throw new PlaylistError("The playlist has no live channels.");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      await db.source.update({ where: { id: sourceId }, data: { lastError: null, lastCheckedAt: new Date() } });
      return { ok: true as const };
    }
    const { result: info, baseUrl } = await getAccountInfo(source);
    await db.source.update({
      where: { id: sourceId },
      data: {
        expiresAt: info.expiresAt,
        maxConnections: info.maxConnections,
        activeConnections: info.activeConnections,
        activeCheckedAt: new Date(),
        lastError: null,
        lastCheckedAt: new Date(),
      },
    });
    return { ok: true as const, info, baseUrl };
  } catch (err) {
    const message = errorMessage(err);
    await db.source.update({ where: { id: sourceId }, data: { lastError: message, lastCheckedAt: new Date() } });
    return { ok: false as const, message };
  }
}

// ---------- A list that is suddenly much shorter ----------

/**
 * The provider answered with far fewer channels (or categories) than are stored. That is more often a hiccup on
 * its side than a real change, and dropping channels loses the admin's work on them (names, numbers, guide fixes,
 * hidden categories), so the sync stops before writing anything.
 */
class ShortListError extends Error {}

const LIST_MIN = 5; // smaller lists change too much to tell

function checkListSize(what: "channels" | "categories", listed: number, stored: number) {
  if (listed > 0 ? stored >= LIST_MIN && listed * 2 < stored : stored > 0) {
    throw new ShortListError(`The provider listed only ${listed.toLocaleString()} ${what} instead of ${stored.toLocaleString()}.`);
  }
}

/** The provider ids of categories that are stored, and whether a category's channels are not imported. */
async function storedCategories(sourceId: string, skipNew: boolean) {
  const rows = await db.category.findMany({ where: { sourceId }, select: { extId: true, skipped: true } });
  const known = new Map(rows.map((c) => [c.extId, c.skipped]));
  return { count: rows.length, notImported: (ext: string) => known.get(ext) ?? skipNew };
}

// ---------- Shared writes ----------

/**
 * Upserts categories by provider id. "hidden" and "skipped" are only set on insert, so admin choices
 * stick. Returns the row id per provider id and the ids of categories that are not imported.
 */
async function upsertCategories(sourceId: string, cats: { ext: string; name: string; order: number }[]) {
  if (cats.length) {
    const { hideNewCategories, skipNewCategories } = await db.source.findUniqueOrThrow({
      where: { id: sourceId },
      select: { hideNewCategories: true, skipNewCategories: true },
    });
    await db.$executeRaw`
      INSERT INTO "Category" ("id", "sourceId", "extId", "name", "sortOrder", "hidden", "skipped", "lastSeenAt")
      SELECT gen_random_uuid()::text, ${sourceId}::text, e, n, o, ${hideNewCategories || skipNewCategories}::boolean,
             ${skipNewCategories}::boolean, now()
      FROM unnest(${cats.map((c) => c.ext)}::text[], ${cats.map((c) => c.name)}::text[], ${cats.map((c) => c.order)}::int[]) AS t(e, n, o)
      ON CONFLICT ("sourceId", "extId") DO UPDATE
        SET "name" = EXCLUDED."name", "sortOrder" = EXCLUDED."sortOrder", "lastSeenAt" = now()`;
  }
  const rows = await db.category.findMany({ where: { sourceId }, select: { id: true, extId: true, skipped: true } });
  const skipped = new Set(rows.filter((c) => c.skipped).map((c) => c.id));
  // Channels of categories that are not imported: gone before the download, so they never look like
  // channels the provider dropped or re-numbered.
  if (skipped.size) await db.channel.deleteMany({ where: { sourceId, categoryId: { in: [...skipped] } } });
  return { catIdByExt: new Map(rows.map((c) => [c.extId, c.id])), skipped };
}

/** Counts the provider's channels per category during a sync, stored or not. */
function categoryCounter() {
  const counts = new Map<string, number>();
  return {
    add(categoryId: string | null) {
      if (categoryId) counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
    },
    async save(sourceId: string) {
      await db.$executeRaw`
        UPDATE "Category" c SET "providerChannels" = COALESCE(t.n, 0)
        FROM (SELECT k.id, x.n FROM "Category" k
              LEFT JOIN unnest(${[...counts.keys()]}::text[], ${[...counts.values()]}::int[]) AS x(id, n) ON x.id = k.id
              WHERE k."sourceId" = ${sourceId}) t
        WHERE c.id = t.id`;
    },
  };
}

type ChannelRow = {
  categoryId: string | null;
  streamId: number;
  name: string;
  logo: string | null;
  epg: string | null;
  order: number;
  archive: boolean;
  archiveDays: number | null;
  streamUrlEnc: string | null;
};

/** A source's provider id → player id map, loaded once per sync. `created` collects new provider ids. */
type IdState = { hubByStream: Map<number, number>; hubs: Set<number>; created: Set<number> };

async function loadIdState(sourceId: string): Promise<IdState> {
  const rows = await db.channel.findMany({ where: { sourceId }, select: { streamId: true, hubId: true } });
  return {
    hubByStream: new Map(rows.map((r) => [r.streamId, r.hubId])),
    hubs: new Set(rows.map((r) => r.hubId)),
    created: new Set(),
  };
}

/** Player id for a row: its existing one, else the provider id when free, else a random free id. */
function hubIdFor(streamId: number, ids: IdState): number {
  const known = ids.hubByStream.get(streamId);
  if (known !== undefined) return known;
  let hub = streamId;
  while (ids.hubs.has(hub)) hub = 1 + Math.floor(Math.random() * 2_147_483_646);
  ids.hubs.add(hub);
  ids.hubByStream.set(streamId, hub);
  ids.created.add(streamId);
  return hub;
}

/**
 * Upserts channels by (source, stream id). Admin edits (displayName, hidden, number, epgOverride)
 * and the player id (hubId) are kept. A channel that is just as it was isn't written again: a sync usually finds
 * nothing new, and rewriting tens of thousands of rows for that bloats the table. So "lastSeenAt" is when a channel
 * was last changed, not listed; what the provider listed is in SyncResult.seen. Playlist (M3U) channels are always
 * written: their encrypted address differs every time.
 */
async function upsertChannels(sourceId: string, rows: ChannelRow[], ids: IdState) {
  if (!rows.length) return;
  const hubs = rows.map((r) => hubIdFor(r.streamId, ids));
  await db.$executeRaw`
    INSERT INTO "Channel" ("id", "sourceId", "categoryId", "streamId", "hubId", "name", "logo", "epgChannelId",
                           "sortOrder", "tvArchive", "tvArchiveDays", "streamUrlEnc", "lastSeenAt")
    SELECT gen_random_uuid()::text, ${sourceId}::text, c, s, h, n, l, e, o, a, d, u, now()
    FROM unnest(${rows.map((r) => r.categoryId)}::text[], ${rows.map((r) => r.streamId)}::int[], ${hubs}::int[],
                ${rows.map((r) => r.name)}::text[], ${rows.map((r) => r.logo)}::text[], ${rows.map((r) => r.epg)}::text[],
                ${rows.map((r) => r.order)}::int[], ${rows.map((r) => r.archive)}::boolean[],
                ${rows.map((r) => r.archiveDays)}::int[], ${rows.map((r) => r.streamUrlEnc)}::text[])
         AS t(c, s, h, n, l, e, o, a, d, u)
    ON CONFLICT ("sourceId", "streamId") DO UPDATE SET
      "categoryId" = EXCLUDED."categoryId", "name" = EXCLUDED."name", "logo" = EXCLUDED."logo",
      "epgChannelId" = EXCLUDED."epgChannelId", "sortOrder" = EXCLUDED."sortOrder",
      "tvArchive" = EXCLUDED."tvArchive", "tvArchiveDays" = EXCLUDED."tvArchiveDays",
      "streamUrlEnc" = EXCLUDED."streamUrlEnc", "lastSeenAt" = now()
    WHERE EXCLUDED."streamUrlEnc" IS NOT NULL
      OR ("Channel"."categoryId", "Channel"."name", "Channel"."logo", "Channel"."epgChannelId", "Channel"."sortOrder",
          "Channel"."tvArchive", "Channel"."tvArchiveDays")
         IS DISTINCT FROM
         (EXCLUDED."categoryId", EXCLUDED."name", EXCLUDED."logo", EXCLUDED."epgChannelId", EXCLUDED."sortOrder",
          EXCLUDED."tvArchive", EXCLUDED."tvArchiveDays")`;
}

/** Ids of a source's channels that this sync didn't list. */
async function unlistedChannels(sourceId: string, seen: Set<number>): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM "Channel" c WHERE c."sourceId" = ${sourceId}
      AND NOT EXISTS (SELECT 1 FROM unnest(${[...seen]}::int[]) AS s(id) WHERE s.id = c."streamId")`;
  return rows.map((r) => r.id);
}

type SyncResult = {
  channels: number;
  categories: number;
  skipped: number;
  note?: string;
  created: Set<number>;
  /** Provider ids of every channel this sync stored or found stored. */
  seen: Set<number>;
  /** Xtream only: the film and series categories that were read. */
  vod?: VodSyncResult;
};

const norm = (s: string | null | undefined) =>
  (s ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");

type RelinkCandidate = { id: string; name: string; epgChannelId: string | null; category: { name: string } | null };

// Tried in order; a pair is linked only when the key is unique on both sides.
const RELINK_KEYS: ((c: RelinkCandidate) => string | null)[] = [
  (c) => (norm(c.name) ? `n:${norm(c.name)}|${norm(c.category?.name)}` : null),
  (c) => (c.epgChannelId ? `g:${c.epgChannelId.toLowerCase()}|${norm(c.category?.name)}` : null),
  (c) => (norm(c.name) ? `n:${norm(c.name)}` : null),
];

/**
 * Providers sometimes re-id channels. Before channels the provider no longer lists are deleted, each
 * one is matched to a channel that appeared in this sync (same name and category, then same guide id
 * and category, then same name), and the old row takes over the new provider id. The row keeps its id,
 * player id (hubId) and admin edits, so favourites and channel lists on devices keep working.
 * Returns how many were re-linked, and the names of old channels with more than one possible match.
 */
async function relinkChannels(sourceId: string, seen: Set<number>, created: Set<number>) {
  if (!created.size) return { relinked: 0, ambiguous: [] as string[] };
  const select = { id: true, name: true, epgChannelId: true, category: { select: { name: true } } } as const;
  const staleIds = await unlistedChannels(sourceId, seen);
  if (!staleIds.length) return { relinked: 0, ambiguous: [] as string[] };
  const stale: RelinkCandidate[] = [];
  for (let i = 0; i < staleIds.length; i += BATCH) stale.push(...(await db.channel.findMany({ where: { id: { in: staleIds.slice(i, i + BATCH) } }, select })));
  const newIds = [...created];
  const fresh = [];
  for (let i = 0; i < newIds.length; i += BATCH) {
    fresh.push(...(await db.channel.findMany({
      where: { sourceId, streamId: { in: newIds.slice(i, i + BATCH) } },
      select: {
        ...select,
        streamId: true,
        streamUrlEnc: true,
        logo: true,
        categoryId: true,
        sortOrder: true,
        tvArchive: true,
        tvArchiveDays: true,
      },
    })));
  }

  type Fresh = (typeof fresh)[number];
  const pairs: { oldId: string; next: Fresh }[] = [];
  const unsure = new Set<string>();
  let olds: RelinkCandidate[] = stale;
  let news: Fresh[] = fresh;
  for (const key of RELINK_KEYS) {
    const group = <T extends RelinkCandidate>(list: T[]) => {
      const m = new Map<string, T[]>();
      for (const c of list) {
        const k = key(c);
        if (k) m.set(k, [...(m.get(k) ?? []), c]);
      }
      return m;
    };
    const byNew = group(news);
    const linkedOld = new Set<string>();
    const linkedNew = new Set<string>();
    for (const [k, os] of group(olds)) {
      const ns = byNew.get(k);
      if (!ns) continue;
      if (os.length === 1 && ns.length === 1) {
        pairs.push({ oldId: os[0].id, next: ns[0] });
        linkedOld.add(os[0].id);
        linkedNew.add(ns[0].id);
      } else {
        for (const o of os) unsure.add(o.id);
      }
    }
    olds = olds.filter((c) => !linkedOld.has(c.id));
    news = news.filter((c) => !linkedNew.has(c.id));
  }

  for (let i = 0; i < pairs.length; i += BATCH) {
    const chunk = pairs.slice(i, i + BATCH);
    const n = chunk.map((p) => p.next);
    await db.$transaction([
      // The new row goes first: its provider id moves to the old row.
      db.channel.deleteMany({ where: { id: { in: n.map((c) => c.id) } } }),
      db.$executeRaw`
        UPDATE "Channel" AS o SET
          "streamId" = t.s, "streamUrlEnc" = t.u, "name" = t.n, "logo" = t.l, "epgChannelId" = t.e,
          "categoryId" = t.c, "sortOrder" = t.o, "tvArchive" = t.a, "tvArchiveDays" = t.d, "lastSeenAt" = now()
        FROM unnest(${chunk.map((p) => p.oldId)}::text[], ${n.map((c) => c.streamId)}::int[],
                    ${n.map((c) => c.streamUrlEnc)}::text[], ${n.map((c) => c.name)}::text[], ${n.map((c) => c.logo)}::text[],
                    ${n.map((c) => c.epgChannelId)}::text[], ${n.map((c) => c.categoryId)}::text[],
                    ${n.map((c) => c.sortOrder)}::int[], ${n.map((c) => c.tvArchive)}::boolean[],
                    ${n.map((c) => c.tvArchiveDays)}::int[]) AS t(id, s, u, n, l, e, c, o, a, d)
        WHERE o."id" = t.id`,
    ]);
  }
  const ambiguous = olds.filter((c) => unsure.has(c.id)).map((c) => c.name);
  return { relinked: pairs.length, ambiguous };
}

// ---------- Xtream ----------

async function syncXtream(
  sourceId: string,
  source: SourceWithUrls & { vodEnabled: boolean; skipNewCategories: boolean },
  acceptShort: boolean,
  progress: (n: number) => Promise<void>,
): Promise<SyncResult> {
  const { result: info } = await getAccountInfo(source);
  await db.source.update({
    where: { id: sourceId },
    data: { expiresAt: info.expiresAt, maxConnections: info.maxConnections },
  });
  if (info.status.toLowerCase() !== "active") throw new XtreamError(`Account status is "${info.status}"`);

  // Categories (~1k rows): one upsert statement.
  const { result: cats } = await getLiveCategories(source);
  const seenCats = new Set<string>();
  const catRows: { ext: string; name: string; order: number }[] = [];
  cats.forEach((c, i) => {
    const ext = String(c.category_id);
    if (seenCats.has(ext)) return;
    seenCats.add(ext);
    catRows.push({ ext, name: String(c.category_name ?? ext).slice(0, 300), order: i });
  });
  const known = await storedCategories(sourceId, source.skipNewCategories);
  if (!acceptShort) checkListSize("categories", catRows.length, known.count);
  // Film and series categories only while the playlist has them on (a short list each, hidden until shown).
  const vod: VodSyncResult = source.vodEnabled ? await syncVodCategories(sourceId, source) : { kinds: [], problems: [] };
  return withLiveStreams(source, async (read) => {
    if (!acceptShort) {
      // Counted before anything is written, so a short list changes nothing.
      const stored = await db.channel.count({ where: { sourceId } });
      let listed = 0;
      if (stored >= LIST_MIN) {
        await read((s) => {
          const ext = s.category_id ?? s.category_ids?.[0];
          if (ext == null || !known.notImported(String(ext))) listed++;
        });
        checkListSize("channels", listed, stored);
      }
    }
    const { catIdByExt, skipped: skippedCats } = await upsertCategories(sourceId, catRows);
    const counter = categoryCounter();
    let skipped = 0;

    // Channels: streamed, deduped by stream_id, upserted 1000 at a time.
    const ids = await loadIdState(sourceId);
    const seenStreams = new Set<number>();
    const kept = new Set<number>(); // of those, the ones that are stored (their category is imported)
    let batch: ChannelRow[] = [];
    let written = 0;
    let position = 0;
    const flush = async () => {
      await upsertChannels(sourceId, batch, ids);
      written += batch.length;
      batch = [];
      await progress(written);
    };

    await read(async (s: XtreamLiveStream) => {
      const id = Number(s.stream_id);
      if (!Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647 || seenStreams.has(id)) return;
      seenStreams.add(id);
      const ext = s.category_id ?? s.category_ids?.[0];
      const categoryId = ext != null ? (catIdByExt.get(String(ext)) ?? null) : null;
      counter.add(categoryId);
      if (categoryId && skippedCats.has(categoryId)) {
        skipped++;
        position++;
        return;
      }
      kept.add(id);
      const d = Number(s.tv_archive_duration);
      batch.push({
        categoryId,
        streamId: id,
        name: String(s.name ?? `Channel ${s.stream_id}`).slice(0, 300),
        logo: s.stream_icon ? String(s.stream_icon).slice(0, 1000) : null,
        epg: s.epg_channel_id ? String(s.epg_channel_id).slice(0, 300) : null,
        order: Number.isFinite(Number(s.num)) ? Number(s.num) : position,
        archive: String(s.tv_archive ?? "0") === "1",
        archiveDays: Number.isFinite(d) && d > 0 ? Math.trunc(d) : null,
        streamUrlEnc: null,
      });
      position++;
      if (batch.length >= BATCH) await flush();
    });
    await flush();
    await counter.save(sourceId);
    return { channels: written, categories: catRows.length, skipped, created: ids.created, seen: kept, vod };
  });
}

// ---------- M3U ----------

async function syncPlaylist(
  sourceId: string,
  source: { playlistUrlEnc: string | null; skipNewCategories: boolean },
  acceptShort: boolean,
  progress: (n: number) => Promise<void>,
): Promise<SyncResult> {
  const dir = await mkdtemp(join(tmpdir(), "m3u-"));
  try {
    const path = await downloadPlaylist(source.playlistUrlEnc, dir);

    // Pass 1: groups become categories, in playlist order. Also counts, so a short list changes nothing.
    const groups = new Map<string, number>();
    const known = await storedCategories(sourceId, source.skipNewCategories);
    let listed = 0;
    await readPlaylist(path, async (e) => {
      const g = e.group ?? "Ungrouped";
      if (!groups.has(g)) groups.set(g, groups.size);
      if (!known.notImported(g)) listed++;
    });
    if (!acceptShort) checkListSize("channels", listed, await db.channel.count({ where: { sourceId } }));
    const { catIdByExt, skipped: skippedCats } = await upsertCategories(
      sourceId,
      [...groups].map(([name, order]) => ({ ext: name, name, order })),
    );

    // Pass 2: channels. The stream id is a hash of the URL so it stays stable across syncs.
    const ids = await loadIdState(sourceId);
    const used = new Set<number>();
    let batch: ChannelRow[] = [];
    let written = 0;
    let position = 0;
    const flush = async () => {
      await upsertChannels(sourceId, batch, ids);
      written += batch.length;
      batch = [];
      await progress(written);
    };
    const seenUrls = new Set<string>();
    const counter = categoryCounter();
    let skipped = 0;
    const { header, skippedVod } = await readPlaylist(path, async (e: PlaylistEntry) => {
      if (seenUrls.has(e.url)) return; // same stream listed twice
      seenUrls.add(e.url);
      const categoryId = catIdByExt.get(e.group ?? "Ungrouped") ?? null;
      counter.add(categoryId);
      if (categoryId && skippedCats.has(categoryId)) {
        skipped++;
        position++;
        return;
      }
      let id = streamIdFor(e.url);
      while (used.has(id)) id = id >= 2_147_483_646 ? 1 : id + 1;
      used.add(id);
      batch.push({
        categoryId,
        streamId: id,
        name: e.name,
        logo: e.logo,
        epg: e.tvgId,
        order: e.chno ?? position,
        archive: false,
        archiveDays: null,
        streamUrlEnc: encryptSecret(e.url),
      });
      position++;
      if (batch.length >= BATCH) await flush();
    });
    await flush();
    if (!written && !skipped) throw new PlaylistError("The playlist has no live channels.");
    await counter.save(sourceId);

    // The playlist's own guide links (url-tvg) become guide feeds for this source.
    const existing = await db.epgSource.findMany({ where: { sourceId }, select: { url: true, priority: true } });
    let priority = Math.max(0, ...existing.map((e) => e.priority));
    for (const url of header.guideUrls.slice(0, 5)) {
      if (existing.some((e) => e.url === url)) continue;
      await db.epgSource.create({ data: { sourceId, name: "Playlist guide (url-tvg)", url, fromPlaylist: true, priority: ++priority } });
    }
    return {
      channels: written,
      categories: groups.size,
      skipped,
      note: skippedVod ? `skipped ${skippedVod.toLocaleString()} movies/series` : undefined,
      created: ids.created,
      seen: used,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- Sync entry points ----------

/**
 * Full channel sync. Channels and categories missing from a successful sync are deleted, unless most of them are
 * missing: then nothing changes until the list is back, an admin accepts it (`acceptShort`), or it stayed that way
 * for SHORT_LIST_MS.
 */
export async function syncChannels(sourceId: string, acceptShort = false): Promise<void> {
  if (running.has(sourceId)) return;
  running.add(sourceId);
  let log: { id: string };
  try {
    log = await db.syncLog.create({ data: { sourceId, type: "CHANNELS" } });
  } catch (err) {
    running.delete(sourceId); // or this playlist would count as syncing until the next restart
    throw err;
  }
  const startedAt = new Date(Date.now() - 1000); // anything not re-seen after this gets removed
  const t0 = Date.now();
  const progress = (n: number) =>
    db.syncLog.update({ where: { id: log.id }, data: { message: `${n.toLocaleString()} channels written…` } }).then(() => {});

  try {
    const source = await loadSource(sourceId);
    const accept = acceptShort || (source.shortListAt != null && Date.now() - source.shortListAt.getTime() > SHORT_LIST_MS);
    const r = source.type === "M3U" ? await syncPlaylist(sourceId, source, accept, progress) : await syncXtream(sourceId, source, accept, progress);

    // Channels the provider re-id'd keep their row and player id; then remove what it no longer lists
    // (only after a complete, successful download).
    const link = await relinkChannels(sourceId, r.seen, r.created);
    const removedChannels = await db.$executeRaw`
      DELETE FROM "Channel" c WHERE c."sourceId" = ${sourceId}
        AND NOT EXISTS (SELECT 1 FROM unnest(${[...r.seen]}::int[]) AS s(id) WHERE s.id = c."streamId")`;
    const removedCategories = await db.category.deleteMany({ where: { sourceId, lastSeenAt: { lt: startedAt } } });
    await refreshStats("channels");
    const removedVodCategories = await removeStaleVodCategories(sourceId, r.vod?.kinds ?? [], startedAt);
    const carried = await applyPendingFixes(sourceId).catch((err) => (console.error("[fixes]", err), null));
    // Players' own lists: channels that came back, or a list waiting for this playlist's channels after a move.
    await relinkLists(sourceId).catch((err) => console.error("[lists]", err));
    // TVs that moved here keep their channel ids (waiting moves, and new channels whose id a TV already uses).
    await afterSyncTvIds(sourceId).catch((err) => console.error("[tv ids]", err));
    const carriedTotal = carried ? Object.values(carried).reduce((a, b) => a + b, 0) : 0;

    const stats = {
      channels: r.channels,
      categories: r.categories,
      skipped: r.skipped,
      removedChannels,
      removedCategories: removedCategories.count,
      removedVodCategories,
      relinked: link.relinked,
      ambiguous: link.ambiguous.slice(0, 50),
      seconds: Math.round((Date.now() - t0) / 100) / 10,
    };
    const notes = [
      r.note,
      ...(r.vod?.problems ?? []),
      r.skipped ? `skipped ${r.skipped.toLocaleString()} in categories not imported` : null,
      carriedTotal ? `copied ${carriedTotal.toLocaleString()} fixes from the previous playlist` : null,
      link.relinked ? `re-linked ${link.relinked.toLocaleString()} channels the provider re-numbered` : null,
      link.ambiguous.length
        ? `${link.ambiguous.length} removed channels had several possible matches and were not re-linked: ` +
          link.ambiguous.slice(0, 10).join(", ") + (link.ambiguous.length > 10 ? ", …" : "")
        : null,
    ].filter(Boolean);
    await db.$transaction([
      db.syncLog.update({
        where: { id: log.id },
        data: {
          status: "OK",
          finishedAt: new Date(),
          stats,
          message: `${r.channels.toLocaleString()} channels in ${r.categories} categories (${stats.seconds}s)${notes.map((n) => `, ${n}`).join("")}`,
        },
      }),
      // New or renamed channels need matching: ask for a guide refresh.
      db.source.update({ where: { id: sourceId }, data: { lastSyncAt: new Date(), lastCheckedAt: new Date(), lastError: null, shortListAt: null, shortListDetail: null, guideRequestedAt: new Date() } }),
    ]);
  } catch (err) {
    const short = err instanceof ShortListError;
    const message = errorMessage(err) + (short ? " The channels already here were kept." : "");
    await db.syncLog.update({ where: { id: log.id }, data: { status: "ERROR", finishedAt: new Date(), message } });
    if (short) {
      // The login works, so this isn't the playlist's "last error": it has its own notice and alert.
      await db.source.updateMany({ where: { id: sourceId, shortListAt: null }, data: { shortListAt: new Date() } });
      await db.source.update({ where: { id: sourceId }, data: { shortListDetail: errorMessage(err), lastError: null, lastCheckedAt: new Date() } });
    } else await db.source.update({ where: { id: sourceId }, data: { lastError: message, lastCheckedAt: new Date() } }).catch(() => {});
    console.error(`[sync] source ${sourceId} failed: ${message}`);
  } finally {
    running.delete(sourceId);
    if (again.delete(sourceId)) startChannelSync(sourceId);
  }
}

/**
 * Starts a sync without waiting for it (used by "Sync now" buttons). With `afterRunning`, a sync that
 * is already running is followed by another one (its category choices may be out of date).
 */
export function startChannelSync(sourceId: string, afterRunning = false, acceptShort = false) {
  if (afterRunning && running.has(sourceId)) {
    again.add(sourceId);
    return;
  }
  void syncChannels(sourceId, acceptShort).catch((err) => console.error("[sync]", err));
}

/** Runs due syncs one after another. Called on a timer from instrumentation.ts. */
export async function runDueSyncs() {
  const sources = await db.source.findMany({
    where: { enabled: true, OR: [{ ownerUserId: null }, { owner: { disabled: false } }] },
    select: { id: true, type: true, syncEveryHours: true, lastSyncAt: true, lastError: true, shortListAt: true },
  });
  for (const s of sources.filter((s) => syncIsDue(s))) {
    // Don't hammer a source whose last attempt failed recently.
    const recentFail = await db.syncLog.findFirst({
      where: { sourceId: s.id, type: "CHANNELS", status: "ERROR", startedAt: { gt: new Date(Date.now() - 60 * 60_000) } },
    });
    if (!recentFail) await syncChannels(s.id);
  }
}

/**
 * Hourly status check for Xtream sources: one account-info API call (no stream, no connection slot),
 * so the home page status is never more than about an hour old. M3U sources are only checked by
 * their full sync, because checking one means downloading the whole playlist.
 */
export async function runDueChecks() {
  const due = await db.source.findMany({
    where: {
      type: "XTREAM",
      enabled: true,
      AND: [{ OR: [{ ownerUserId: null }, { owner: { disabled: false } }] }],
      OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(Date.now() - CHECK_AFTER_MS) } }],
    },
    select: { id: true },
  });
  for (const s of due) if (!running.has(s.id)) await testSource(s.id);
}

/** A restart mid-sync leaves RUNNING rows behind; mark them failed. */
export async function failStaleRuns() {
  await db.syncLog.updateMany({
    where: { status: "RUNNING", startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } },
    data: { status: "ERROR", finishedAt: new Date(), message: "Interrupted (app restarted)" },
  });
}

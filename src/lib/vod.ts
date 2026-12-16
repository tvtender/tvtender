// Films & series (VOD) from an Xtream provider. Stored here: the categories (they start hidden), the series of
// known episodes, each film's category and label, and each series' category, so a play doesn't need the
// provider's API.
// Titles are otherwise never kept: the player API asks the provider for them when a TV asks, and filters the
// answer to the categories an admin has shown. Video never goes through this server: a play is a
// redirect to the provider, like live channels (see redirect-stream.ts).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VodKind } from "@prisma/client";
import { db } from "./db";
import { noStore, type PlayerContext } from "./player";
import { downloadProviderList, getCategories, listItems, providerApiJson, safeProviderError, type SourceWithUrls } from "./xtream";

/** Provider action that lists each kind's categories. */
const CATEGORY_ACTION: Record<VodKind, string> = {
  FILM: "get_vod_categories",
  SERIES: "get_series_categories",
};

export type VodSyncResult = {
  /** Kinds whose list the provider answered. Only these may drop categories that disappeared. */
  kinds: VodKind[];
  /** Plain-language reason for a kind that could not be read, for the sync log. */
  problems: string[];
};

/**
 * Reads film and series categories during a channel sync and stores them. A category already known keeps
 * its hidden choice; a new one starts hidden, so nothing shows until an admin picks it. A provider that
 * doesn't answer the list keeps what was stored before, so one failed call never empties the picker.
 */
export async function syncVodCategories(sourceId: string, source: SourceWithUrls): Promise<VodSyncResult> {
  const result: VodSyncResult = { kinds: [], problems: [] };
  for (const kind of ["FILM", "SERIES"] as const) {
    let cats;
    try {
      ({ result: cats } = await getCategories(source, CATEGORY_ACTION[kind], { recordHealth: false }));
    } catch (err) {
      const label = kind === "FILM" ? "movie" : "series";
      result.problems.push(`${label} categories not updated (${safeProviderError(err, source)})`);
      continue;
    }
    const seen = new Set<string>();
    const exts: string[] = [];
    const names: string[] = [];
    const orders: number[] = [];
    cats.forEach((c, i) => {
      const ext = String(c.category_id);
      if (seen.has(ext)) return;
      seen.add(ext);
      exts.push(ext);
      names.push(String(c.category_name ?? ext).slice(0, 300));
      orders.push(i);
    });
    if (exts.length) {
      await db.$executeRaw`
        INSERT INTO "VodCategory" ("id", "sourceId", "kind", "extId", "name", "sortOrder", "hidden", "lastSeenAt")
        SELECT gen_random_uuid()::text, ${sourceId}::text, ${kind}::"VodKind", e, n, o, true, now()
        FROM unnest(${exts}::text[], ${names}::text[], ${orders}::int[]) AS t(e, n, o)
        ON CONFLICT ("sourceId", "kind", "extId") DO UPDATE
          SET "name" = EXCLUDED."name", "sortOrder" = EXCLUDED."sortOrder", "lastSeenAt" = now()`;
    }
    result.kinds.push(kind);
  }
  return result;
}

/**
 * Reads the categories right away when an admin switches films & series on, so the picker isn't empty until
 * the next channel sync. Does nothing when the playlist is off or is not an Xtream playlist.
 */
export async function refreshVodCategories(sourceId: string): Promise<VodSyncResult> {
  const source = await db.source.findUniqueOrThrow({
    where: { id: sourceId },
    select: { id: true, type: true, username: true, passwordEnc: true, vodEnabled: true, urls: true },
  });
  if (source.type !== "XTREAM" || !source.vodEnabled) return { kinds: [], problems: [] };
  return syncVodCategories(sourceId, source);
}

/** Drops stored categories the provider no longer lists, for the kinds that were read successfully. */
export async function removeStaleVodCategories(sourceId: string, kinds: VodKind[], startedAt: Date) {
  if (!kinds.length) return 0;
  const removed = await db.vodCategory.deleteMany({ where: { sourceId, kind: { in: kinds }, lastSeenAt: { lt: startedAt } } });
  return removed.count;
}

// ---------- Player API ----------

/**
 * Films & series reach a TV only when the playlist has them on and that TV does too. Only Xtream
 * playlists have them; a plain M3U playlist has no VOD API behind it.
 */
export function vodOn(ctx: { login: { vodEnabled: boolean }; source: { type: string; vodEnabled: boolean } }): boolean {
  return ctx.source.type === "XTREAM" && ctx.source.vodEnabled && ctx.login.vodEnabled;
}

/** The categories shown for a kind. There are hundreds at most, so this is read per request. */
async function shownCategories(sourceId: string, kind: VodKind) {
  return db.vodCategory.findMany({
    where: { sourceId, kind, hidden: false },
    orderBy: { sortOrder: "asc" },
    select: { extId: true, name: true },
  });
}

/** get_vod_categories / get_series_categories: the shown categories, or nothing when the feature is off. */
export async function vodCategoryJson(ctx: PlayerContext, kind: VodKind) {
  if (!vodOn(ctx)) return [];
  const rows = await shownCategories(ctx.source.id, kind);
  return rows.map((c) => ({ category_id: c.extId, category_name: c.name, parent_id: 0 }));
}

/** With at most this many shown categories, a list is asked for one category at a time (constant, easy to change). */
const PER_CATEGORY_MAX = 10;

/**
 * The items of each provider request in turn. Each list is downloaded to a file in `dir` and read item by item,
 * and the file is deleted once read. A request that fails is logged and skipped, so one bad category doesn't
 * empty the others.
 */
async function* providerItems(source: SourceWithUrls, requests: Record<string, string>[], dir: string) {
  for (const [n, params] of requests.entries()) {
    const path = join(dir, `list-${n}.json`);
    try {
      await downloadProviderList(source, params, path, { recordHealth: false });
    } catch (err) {
      console.error("[vod]", params.action, safeProviderError(err, source));
      continue;
    }
    try {
      yield* listItems<Record<string, unknown>>(path);
    } finally {
      await rm(path, { force: true });
    }
  }
}

/**
 * A films or series list (get_vod_streams / get_series) for one shown category, for each shown category when
 * there are only a few, or for all of them otherwise. Each provider list is read item by item and written out
 * with only the items in shown categories, so memory stays flat on a list of 100k+ titles. A provider that
 * can't be reached gives an empty list, as before.
 */
export async function vodListResponse(ctx: PlayerContext, kind: VodKind, action: string, categoryId: string | null): Promise<Response> {
  const json = (body: string) => new Response(body, noStore({ headers: { "Content-Type": "application/json; charset=utf-8" } }));
  if (!vodOn(ctx)) return json("[]");
  const allowed = new Set((await shownCategories(ctx.source.id, kind)).map((c) => c.extId));
  // Nothing shown (the usual state: categories start hidden) means no list to read, so the provider isn't asked
  // for its whole list just to throw it away.
  if (!allowed.size) return json("[]");
  if (categoryId != null && !allowed.has(categoryId)) return json("[]");

  // One request for the category asked for; with a few shown categories, one request per category (a TV
  // that shows a handful pulls only those, not the whole list on every refresh); otherwise one request for all.
  const requests: Record<string, string>[] =
    categoryId != null
      ? [{ action, category_id: categoryId }]
      : allowed.size <= PER_CATEGORY_MAX
        ? [...allowed].map((category_id) => ({ action, category_id }))
        : [{ action }];
  const dir = await mkdtemp(join(tmpdir(), "vod-"));
  const cleanup = async (items?: AsyncGenerator<unknown>) => {
    await items?.return(undefined).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  };

  const items = providerItems(ctx.source, requests, dir);
  const enc = new TextEncoder();
  let opened = false;
  let written = 0;
  let finished = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!opened) {
          controller.enqueue(enc.encode("["));
          opened = true;
        }
        let batch = "";
        const films: StoredFilm[] = [];
        const series: StoredSeries[] = [];
        for (let n = 0; n < 500 && !finished; ) {
          const next = await items.next();
          if (next.done) {
            finished = true;
            break;
          }
          const item = next.value;
          if (!allowed.has(String(item.category_id))) continue;
          // A film seen in a list is kept, so its plays don't need the provider's info (see vodPlayLabel).
          if (kind === "FILM" && item.stream_id != null) films.push(filmRow(String(item.stream_id), { movie_data: item }));
          // A series' category is kept too: its info may come without one (see seriesCategory).
          if (kind === "SERIES" && item.series_id != null && item.category_id != null) {
            series.push({ seriesId: String(item.series_id), category: String(item.category_id) });
          }
          // The provider's direct link would play without this server's checks, so the player gets none.
          item.direct_source = "";
          batch += (written++ ? "," : "") + JSON.stringify(item);
          n++;
        }
        await storeFilms(ctx.source.id, films);
        await storeSeries(ctx.source.id, series);
        if (batch) controller.enqueue(enc.encode(batch));
        if (finished) {
          controller.enqueue(enc.encode("]"));
          controller.close();
          await cleanup();
        }
      } catch (err) {
        // A parse error partway through: the parser and the file read must be closed too, not just the directory.
        await cleanup(items);
        controller.error(err);
      }
    },
    async cancel() {
      await cleanup(items);
    },
  });
  return new Response(body, noStore({ headers: { "Content-Type": "application/json; charset=utf-8" } }));
}

// What a play is checked against: a film's category and label come from the film table, written when the film is
// listed or its info is asked; an episode's come from the episode table, written when its series is opened.
/** Asks the provider for one film's or series' info. Info calls never mark a mirror as working or failing. */
async function providerInfo(source: SourceWithUrls, kind: VodKind, id: string): Promise<Record<string, unknown> | null> {
  const params: Record<string, string> = kind === "FILM" ? { action: "get_vod_info", vod_id: id } : { action: "get_series_info", series_id: id };
  try {
    const { result } = await providerApiJson(source, params, { recordHealth: false });
    if (result && typeof result === "object" && !Array.isArray(result)) return result as Record<string, unknown>;
  } catch {
    return null;
  }
  return null;
}

/**
 * A series' category: from its info, or when the info has none, from the series list it was seen in. Without
 * either, the series is unknown here (as before this fallback), and its info is `{}` for a TV.
 */
async function seriesCategory(sourceId: string, seriesId: string, data: Record<string, unknown>): Promise<string | null> {
  const fromInfo = (data.info as { category_id?: unknown } | undefined)?.category_id;
  if (fromInfo != null && String(fromInfo) !== "") return String(fromInfo);
  const row = await db.vodSeries.findUnique({
    where: { sourceId_seriesId: { sourceId, seriesId } },
    select: { category: true },
  });
  return row?.category ?? null;
}

/**
 * Writes each episode of a series (from its info) with its series, category and label, so a play after a restart
 * still knows what to check. Upserted, so a series opened again picks up changes.
 */
async function learnEpisodes(sourceId: string, seriesId: string, category: string, data: Record<string, unknown>) {
  const info = (data.info ?? {}) as Record<string, unknown>;
  const series = String(info.name ?? "series");
  const episodes = data.episodes && typeof data.episodes === "object" ? Object.values(data.episodes as Record<string, unknown>) : [];
  // A map keeps one row per episode id: the upsert below can't touch the same row twice in one statement.
  const labels = new Map<string, string>();
  for (const season of episodes) {
    if (!Array.isArray(season)) continue;
    for (const ep of season as Record<string, unknown>[]) {
      if (ep?.id == null) continue;
      ep.direct_source = "";
      const title = String(ep.title ?? `Episode ${ep.episode_num ?? ""}`).trim();
      labels.set(String(ep.id), `Series: ${series} · ${title}`.slice(0, 200));
    }
  }
  if (!labels.size) return;
  const ids = [...labels.keys()];
  const names = [...labels.values()];
  await db.$executeRaw`
    INSERT INTO "VodEpisode" ("sourceId", "episodeId", "seriesId", "category", "label")
    SELECT ${sourceId}::text, e, ${seriesId}::text, ${category}::text, l
    FROM unnest(${ids}::text[], ${names}::text[]) AS t(e, l)
    ON CONFLICT ("sourceId", "episodeId") DO UPDATE
      SET "seriesId" = EXCLUDED."seriesId", "category" = EXCLUDED."category", "label" = EXCLUDED."label"`;
}

/**
 * get_vod_info / get_series_info. Passed through from the provider only when the title's category is shown;
 * otherwise `{}`, the same answer as for a title that doesn't exist.
 */
export async function vodInfoJson(ctx: PlayerContext, kind: VodKind, id: string): Promise<unknown> {
  if (!vodOn(ctx) || !/^\d+$/.test(id)) return {};
  const data = await providerInfo(ctx.source, kind, id);
  if (!data) return {};
  const category =
    kind === "FILM"
      ? (data.movie_data as { category_id?: unknown } | undefined)?.category_id
      : await seriesCategory(ctx.source.id, id, data);
  if (category == null || !(await isShown(ctx.source.id, kind, String(category)))) return {};
  if (kind === "FILM") await storeFilms(ctx.source.id, [filmRow(id, data)]);
  else await learnEpisodes(ctx.source.id, id, String(category), data);
  if (data.movie_data && typeof data.movie_data === "object") (data.movie_data as Record<string, unknown>).direct_source = "";
  return data;
}

/** What a film is kept as: its category, and the label a play is recorded under. */
type StoredFilm = { filmId: string; category: string; label: string };

/** A film's stored row, from its info (`movie_data`, `info`) or from one item of a film list (`movie_data` only). */
function filmRow(filmId: string, data: Record<string, unknown>): StoredFilm {
  const movie = (data.movie_data ?? {}) as Record<string, unknown>;
  const info = (data.info ?? {}) as Record<string, unknown>;
  return {
    filmId,
    category: String(movie.category_id ?? ""),
    label: `Movie: ${String(movie.name ?? info.name ?? "movie")}`.slice(0, 200),
  };
}

/**
 * Keeps films (upserted, one row per film). A row is written only when it changed, so a list asked again writes
 * little. A failure is logged and doesn't stop the list or the play: the film is then asked of the provider.
 */
async function storeFilms(sourceId: string, films: StoredFilm[]) {
  if (!films.length) return;
  // One JSON parameter, unpacked by Postgres: Node holds no per-column arrays or maps of the rows.
  const json = JSON.stringify(films.map((f) => ({ f: f.filmId, c: f.category, l: f.label })));
  try {
    // One statement per call (one pull of at most 500 films). Only a film that is new or whose category or label
    // changed is written: the WHERE of the conflict clause is checked before the row is updated, so an unchanged
    // film isn't rewritten. DISTINCT ON keeps one row per film: a statement can't change the same row twice.
    // If a pull repeats a film, the last one in the list wins (as the old Map did): ORDER BY the list position.
    await db.$executeRaw`
      INSERT INTO "VodFilm" ("sourceId", "filmId", "category", "label")
      SELECT DISTINCT ON (r.f) ${sourceId}::text, r.f, r.c, r.l
      FROM ROWS FROM (jsonb_to_recordset(${json}::jsonb) AS (f text, c text, l text)) WITH ORDINALITY AS r(f, c, l, pos)
      ORDER BY r.f, r.pos DESC
      ON CONFLICT ("sourceId", "filmId") DO UPDATE
        SET "category" = EXCLUDED."category", "label" = EXCLUDED."label"
        WHERE ("VodFilm"."category", "VodFilm"."label") IS DISTINCT FROM (EXCLUDED."category", EXCLUDED."label")`;
  } catch {
    console.error("[vod] films not stored");
  }
}

/** A series' category, kept from the provider's series list. */
type StoredSeries = { seriesId: string; category: string };

/**
 * Keeps series categories (upserted, one row per series), with the same rules as storeFilms: only a changed row is
 * written, and a failure is logged without stopping the list.
 */
async function storeSeries(sourceId: string, rows: StoredSeries[]) {
  if (!rows.length) return;
  const json = JSON.stringify(rows.map((r) => ({ s: r.seriesId, c: r.category })));
  try {
    // DISTINCT ON and the list position: as in storeFilms, a repeated series keeps its last entry.
    await db.$executeRaw`
      INSERT INTO "VodSeries" ("sourceId", "seriesId", "category")
      SELECT DISTINCT ON (r.s) ${sourceId}::text, r.s, r.c
      FROM ROWS FROM (jsonb_to_recordset(${json}::jsonb) AS (s text, c text)) WITH ORDINALITY AS r(s, c, pos)
      ORDER BY r.s, r.pos DESC
      ON CONFLICT ("sourceId", "seriesId") DO UPDATE
        SET "category" = EXCLUDED."category"
        WHERE "VodSeries"."category" IS DISTINCT FROM EXCLUDED."category"`;
  } catch {
    console.error("[vod] series categories not stored");
  }
}

async function isShown(sourceId: string, kind: VodKind, extId: string) {
  const row = await db.vodCategory.findFirst({ where: { sourceId, kind, extId, hidden: false }, select: { id: true } });
  return row != null;
}

/**
 * The label to record for a play of this film or episode, or null when it must not play: films & series are
 * off for this TV, the title is unknown, or its category is hidden.
 */
export async function vodPlayLabel(ctx: PlayerContext, kind: VodKind, id: string): Promise<string | null> {
  if (!vodOn(ctx)) return null;
  if (kind === "FILM") {
    // A film seen before answers from the database, so a play or a seek doesn't wait on the provider's API.
    const row = await db.vodFilm.findUnique({
      where: { sourceId_filmId: { sourceId: ctx.source.id, filmId: id } },
      select: { category: true, label: true },
    });
    if (row) return (await isShown(ctx.source.id, kind, row.category)) ? row.label : null;
    // Not seen yet: the provider's info, once; it is stored only when the film's category is shown.
    const data = await providerInfo(ctx.source, kind, id);
    if (!data) return null;
    const film = filmRow(id, data);
    if (!(await isShown(ctx.source.id, kind, film.category))) return null;
    await storeFilms(ctx.source.id, [film]);
    return film.label;
  }
  const ep = await db.vodEpisode.findUnique({
    where: { sourceId_episodeId: { sourceId: ctx.source.id, episodeId: id } },
    select: { category: true, label: true },
  });
  if (!ep || !(await isShown(ctx.source.id, kind, ep.category))) return null;
  return ep.label;
}

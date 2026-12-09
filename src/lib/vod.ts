// Films & series (VOD) from an Xtream provider. Only the categories are stored, and they start hidden.
// Titles are never kept here: the player API asks the provider for them when a TV asks, and filters the
// answer to the categories an admin has shown. Video never goes through this server: a play is a
// redirect to the provider, like live channels (see redirect-stream.ts).
import type { VodKind } from "@prisma/client";
import { db } from "./db";
import { getCategories, type SourceWithUrls } from "./xtream";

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
      ({ result: cats } = await getCategories(source, CATEGORY_ACTION[kind]));
    } catch (err) {
      const label = kind === "FILM" ? "film" : "series";
      result.problems.push(`${label} categories not updated (${err instanceof Error ? err.message : String(err)})`);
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

/** Drops stored categories the provider no longer lists, for the kinds that were read successfully. */
export async function removeStaleVodCategories(sourceId: string, kinds: VodKind[], startedAt: Date) {
  if (!kinds.length) return 0;
  const removed = await db.vodCategory.deleteMany({ where: { sourceId, kind: { in: kinds }, lastSeenAt: { lt: startedAt } } });
  return removed.count;
}

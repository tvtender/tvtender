// Channel ids per TV. A channel's id on a TV is normally its hubId (stable within one playlist, see
// sync.ts relinkChannels). When a TV moves to another playlist, its apps keep favourites, recents and
// channel-group picks under the ids they knew, so the new playlist's channels that pair with the old
// ones (by name, the same way fixes and custom lists are carried) keep the old ids for that TV only.
// Other TVs on either playlist are untouched. Only ids that differ from the hubId are stored
// (TvChannelId); a pair that isn't clear is left out rather than risk a favourite opening the wrong channel.
import { Prisma } from "@prisma/client";
import { matchKeys } from "./channel-list";
import { db } from "./db";
import { visibleChannelWhere } from "./player";
import { isSyncRunning } from "./sync";

/** What a TV had before a move: the id it saw for each channel, with what's needed to pair it. */
type Entry = { tvId: number; name: string; category: string | null; position?: number };
export type TvIdsKept = { kept: number; total: number } | "pending" | null;

const BATCH = 5000;
const MAX_ID = 2_147_483_646;

/** channel id → the id this TV sees, for channels whose TV id differs from their hubId. */
export async function tvIdOverrides(loginId: string, sourceId: string): Promise<Map<string, number>> {
  const rows = await db.tvChannelId.findMany({ where: { loginId, channel: { is: { sourceId } } }, select: { channelId: true, tvId: true } });
  return new Map(rows.map((r) => [r.channelId, r.tvId]));
}

/**
 * The channel a TV means by an id (from a play, catch-up or guide request): its kept id first, else a
 * channel with that hubId that has no kept id on this TV. `where` limits it to what the TV may see.
 */
export async function channelForTvId<S extends Prisma.ChannelSelect>(loginId: string, tvId: number, where: Prisma.ChannelWhereInput, select: S) {
  const kept = await db.tvChannelId.findUnique({ where: { loginId_tvId: { loginId, tvId } }, select: { channelId: true } });
  return db.channel.findFirst({
    where: kept ? { ...where, id: kept.channelId } : { ...where, hubId: tvId, tvIds: { none: { loginId } } },
    select,
  });
}

/**
 * Before a move: the ids the TV sees now. A custom list's entries by place in the list (the list is
 * re-paired by name on its own); otherwise every channel the TV can see. A move that is still waiting
 * for the last playlist to load carries that wait's ids forward.
 */
export async function snapshotTvIds(loginId: string): Promise<Entry[]> {
  const login = await db.playerLogin.findUniqueOrThrow({ where: { id: loginId }, select: { sourceId: true, customList: true, pendingTvIds: true } });
  if (login.pendingTvIds) return login.pendingTvIds as unknown as Entry[];
  const kept = await tvIdOverrides(loginId, login.sourceId);
  const out: Entry[] = [];
  if (login.customList) {
    const rows = await db.playerChannel.findMany({
      where: { loginId, channel: { is: { sourceId: login.sourceId } } },
      select: { position: true, name: true, categoryName: true, channel: { select: { id: true, hubId: true } } },
    });
    for (const r of rows) out.push({ tvId: kept.get(r.channel!.id) ?? r.channel!.hubId, name: r.name, category: r.categoryName, position: r.position });
    return out;
  }
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.channel.findMany({
      where: visibleChannelWhere(login.sourceId),
      orderBy: { id: "asc" },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, hubId: true, name: true, category: { select: { name: true } } },
    });
    for (const c of rows) out.push({ tvId: kept.get(c.id) ?? c.hubId, name: c.name, category: c.category?.name ?? null });
    if (rows.length < BATCH) return out;
    cursor = rows[rows.length - 1].id;
  }
}

/**
 * After a move (the login already points at the new playlist, and a custom list was re-paired): gives
 * the paired channels their old ids on this TV. Waits for the playlist's channels if they're still loading.
 */
export async function keepTvIds(loginId: string, sourceId: string, snap: Entry[]): Promise<TvIdsKept> {
  if (!snap.length) {
    await db.$transaction([
      db.tvChannelId.deleteMany({ where: { loginId } }),
      db.playerLogin.update({ where: { id: loginId }, data: { pendingTvIds: Prisma.DbNull } }),
    ]);
    return null;
  }
  const loading = isSyncRunning(sourceId) || (await db.channel.count({ where: { sourceId } })) === 0;
  if (loading) {
    await db.$transaction([
      db.tvChannelId.deleteMany({ where: { loginId } }),
      db.playerLogin.update({ where: { id: loginId }, data: { pendingTvIds: snap as unknown as Prisma.InputJsonValue } }),
    ]);
    return "pending";
  }
  return apply(loginId, sourceId, snap);
}

/** After a channel sync: moves that waited for these channels, then new channels whose id a TV already uses. */
export async function afterSyncTvIds(sourceId: string) {
  const waiting = await db.playerLogin.findMany({
    where: { sourceId, pendingTvIds: { not: Prisma.DbNull } },
    select: { id: true, pendingTvIds: true },
  });
  for (const l of waiting) await apply(l.id, sourceId, l.pendingTvIds as unknown as Entry[]);
  const logins = await db.playerLogin.findMany({ where: { sourceId, tvIds: { some: {} } }, select: { id: true } });
  for (const l of logins) await resolveClashes(l.id, sourceId);
}

async function apply(loginId: string, sourceId: string, snap: Entry[]): Promise<{ kept: number; total: number }> {
  const chans = await db.channel.findMany({ where: { sourceId }, select: { id: true, hubId: true, name: true, category: { select: { name: true } } } });
  const pairs = new Map<string, number>(); // channel id → old TV id

  const listed = snap.some((e) => e.position !== undefined);
  if (listed) {
    // Custom list: the list itself was re-paired by name; the entry in the same place gets its old id.
    const rows = await db.playerChannel.findMany({ where: { loginId, channel: { is: { sourceId } } }, select: { position: true, channelId: true } });
    const at = new Map(rows.map((r) => [r.position, r.channelId!]));
    for (const e of snap) {
      const id = e.position !== undefined ? at.get(e.position) : undefined;
      if (id && !pairs.has(id)) pairs.set(id, e.tvId);
    }
  } else {
    const find = strictMatcher(chans);
    const used = new Set<string>();
    for (const e of snap) {
      const c = find(e, used);
      if (c) {
        used.add(c);
        pairs.set(c, e.tvId);
      }
    }
  }

  // Store only what differs from the channel's own id; then any other channel whose own id is now
  // taken on this TV gets a free one.
  const taken = new Set(pairs.values());
  const hubs = new Set(chans.map((c) => c.hubId));
  const rows: { loginId: string; channelId: string; tvId: number }[] = [];
  for (const c of chans) {
    const tv = pairs.get(c.id);
    if (tv !== undefined) {
      if (tv !== c.hubId) rows.push({ loginId, channelId: c.id, tvId: tv });
    } else if (taken.has(c.hubId)) {
      const free = freeId(taken, hubs);
      taken.add(free);
      rows.push({ loginId, channelId: c.id, tvId: free });
    }
  }
  await db.$transaction(async (tx) => {
    await tx.tvChannelId.deleteMany({ where: { loginId } });
    for (let i = 0; i < rows.length; i += BATCH) await tx.tvChannelId.createMany({ data: rows.slice(i, i + BATCH) });
    await tx.playerLogin.update({ where: { id: loginId }, data: { pendingTvIds: Prisma.DbNull } });
  }, { timeout: 60_000 });
  return { kept: pairs.size, total: snap.length };
}

/** New channels from a sync whose own id this TV already uses for another channel get a free one. */
async function resolveClashes(loginId: string, sourceId: string) {
  const kept = await db.tvChannelId.findMany({ where: { loginId, channel: { is: { sourceId } } }, select: { tvId: true } });
  const taken = new Set(kept.map((k) => k.tvId));
  const clashing = await db.channel.findMany({
    where: { sourceId, hubId: { in: [...taken] }, tvIds: { none: { loginId } } },
    select: { id: true },
  });
  if (!clashing.length) return;
  const hubs = new Set((await db.channel.findMany({ where: { sourceId }, select: { hubId: true } })).map((c) => c.hubId));
  const rows = clashing.map((c) => {
    const tvId = freeId(taken, hubs);
    taken.add(tvId);
    return { loginId, channelId: c.id, tvId };
  });
  await db.tvChannelId.createMany({ data: rows, skipDuplicates: true });
}

function freeId(taken: Set<number>, hubs: Set<number>): number {
  for (;;) {
    const id = 1 + Math.floor(Math.random() * MAX_ID);
    if (!taken.has(id) && !hubs.has(id)) return id;
  }
}

/**
 * Pairs by name like the custom lists do (exact name, then without country and HD/4K tags), but only
 * when the answer is clear: several equally good candidates (and no single one in the same category)
 * means no pair.
 */
function strictMatcher(chans: { id: string; name: string; category: { name: string } | null }[]) {
  type C = { id: string; category: string | null };
  const index = { name: new Map<string, C[]>(), exact: new Map<string, C[]>(), loose: new Map<string, C[]>() };
  for (const c of chans) {
    const cat = c.category?.name ?? null;
    const k = matchKeys(c.name, cat);
    for (const kind of ["name", "exact", "loose"] as const) {
      const list = index[kind].get(k[kind]);
      if (list) list.push({ id: c.id, category: cat });
      else index[kind].set(k[kind], [{ id: c.id, category: cat }]);
    }
  }
  return (e: Entry, used: Set<string>): string | null => {
    const k = matchKeys(e.name, e.category);
    for (const kind of ["name", "exact", "loose"] as const) {
      const list = (index[kind].get(k[kind]) ?? []).filter((c) => !used.has(c.id));
      if (!list.length) continue;
      if (list.length === 1) return list[0].id;
      const same = list.filter((c) => c.category === e.category);
      return same.length === 1 ? same[0].id : null;
    }
    return null;
  };
}

/** Query value after a move: "pending", or "kept.total". */
export function tvIdsParam(k: TvIdsKept): string | null {
  if (!k) return null;
  return k === "pending" ? "pending" : `${k.kept}.${k.total}`;
}

/** "Favourites and channel picks on the TV carried over for 412 of 430 channels." */
export function tvIdsNote(param: string | undefined): string | null {
  if (!param) return null;
  if (param === "pending") return "The TV's favorites will carry over as soon as the new playlist's channels finish loading.";
  const [kept, total] = param.split(".").map((x) => Number(x) || 0);
  if (!total) return null;
  if (kept >= total) return `Favorites on the TV carried over for all ${total.toLocaleString()} channels.`;
  return `Favorites on the TV carried over for ${kept.toLocaleString()} of ${total.toLocaleString()} channels (the rest had no clear match).`;
}

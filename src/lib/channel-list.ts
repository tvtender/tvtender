// A player's own channel list (PlayerLogin.customList + PlayerChannel rows). The TV then gets only
// these channels, in this order, numbered 1, 2, 3…, with the list's headings as its categories.
// Entries keep the channel's name, so they survive the provider dropping a channel (shown as
// missing until it comes back) and a move to another playlist (matched again by name).
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { channelCountry, keyOf, splitPrefix, words } from "./epg/match";

export const MAX_CUSTOM_CHANNELS = 400;
export const DEFAULT_GROUP = "My channels";

/** Channel fields the player endpoints need (names, logos, guide ids). */
export const OUTPUT_SELECT = {
  id: true,
  sourceId: true,
  hubId: true,
  name: true,
  displayName: true,
  logo: true,
  libraryLogo: true,
  orgLogo: true,
  guideLogo: true,
  teamLogo: true,
  logoOverride: true,
  epgChannelId: true,
  epgOverride: true,
  epgMatch: true,
  epgMatchHow: true,
  number: true,
  tvArchive: true,
  tvArchiveDays: true,
  category: { select: { extId: true, name: true } },
} satisfies Prisma.ChannelSelect;

const { category: _joined, ...COLUMNS } = OUTPUT_SELECT;
/** The same for a whole playlist, read in pages: the category is added afterwards (see with-category.ts). */
export const LIST_SELECT = { ...COLUMNS, categoryId: true, sortOrder: true } satisfies Prisma.ChannelSelect;

/** The page of a playlist's channels (by sortOrder, then id) that follows `last`. */
export function after(where: Prisma.ChannelWhereInput, last: { id: string; sortOrder: number } | undefined): Prisma.ChannelWhereInput {
  if (!last) return where;
  return { AND: [where, { sortOrder: { gte: last.sortOrder } }, { OR: [{ sortOrder: { gt: last.sortOrder } }, { id: { gt: last.id } }] }] };
}

export type OutputChannel = Prisma.ChannelGetPayload<{ select: typeof OUTPUT_SELECT }>;
export type ListedChannel = { number: number; group: string; groupId: string; channel: OutputChannel };

/**
 * The TV's channels for a custom list, in order. Category ids are "1", "2"… by heading order
 * (some apps want numeric ids). Missing channels are skipped but keep their number free.
 */
export async function listedChannels(loginId: string, sourceId: string): Promise<ListedChannel[]> {
  const rows = await db.playerChannel.findMany({
    where: { loginId, channel: { is: { sourceId } } },
    orderBy: { position: "asc" },
    select: { position: true, group: true, channel: { select: OUTPUT_SELECT } },
  });
  const ids = new Map<string, string>();
  return rows.map((r) => {
    const group = r.group?.trim() || DEFAULT_GROUP;
    if (!ids.has(group)) ids.set(group, String(ids.size + 1));
    return { number: r.position + 1, group, groupId: ids.get(group)!, channel: r.channel! };
  });
}

/** The TV's categories for a custom list, in order. */
export function listedGroups(list: ListedChannel[]) {
  const seen = new Map<string, string>();
  for (const l of list) if (!seen.has(l.groupId)) seen.set(l.groupId, l.group);
  return [...seen].map(([id, name]) => ({ id, name }));
}

// ---------- Matching by name (moves, imports, channels coming back) ----------

type Candidate = { id: string; hubId: number; name: string; category: string | null };

/** Name keys used to pair channels across playlists: exact name, country + core name, core name. */
export function matchKeys(name: string, category: string | null) {
  const k = keyOf(words(splitPrefix(name).rest));
  return { name: name.trim().toLowerCase(), exact: `${channelCountry({ name, categoryName: category }) ?? "*"}:${k}`, loose: k };
}

/** Finds each wanted channel on a playlist: same name (same category first), then the name without country/HD tags. */
export async function channelMatcher(sourceId: string) {
  const chans: Candidate[] = (
    await db.channel.findMany({
      where: { sourceId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true, hubId: true, name: true, category: { select: { name: true } } },
    })
  ).map((c) => ({ id: c.id, hubId: c.hubId, name: c.name, category: c.category?.name ?? null }));
  const byHub = new Map<number, Candidate>();
  const index = { name: new Map<string, Candidate[]>(), exact: new Map<string, Candidate[]>(), loose: new Map<string, Candidate[]>() };
  for (const c of chans) {
    byHub.set(c.hubId, c);
    const k = matchKeys(c.name, c.category);
    for (const kind of ["name", "exact", "loose"] as const) {
      const list = index[kind].get(k[kind]);
      if (list) list.push(c);
      else index[kind].set(k[kind], [c]);
    }
  }
  return {
    /** `used` = channel ids already on the list (a channel is listed once). */
    find(want: { name: string; category?: string | null; hubId?: number | null }, used: Set<string>): Candidate | null {
      const free = (c: Candidate | undefined) => (c && !used.has(c.id) ? c : undefined);
      const k = matchKeys(want.name, want.category ?? null);
      // A hub link from an export: trusted only when it's still the same channel.
      if (want.hubId != null) {
        const h = free(byHub.get(want.hubId));
        if (h && matchKeys(h.name, h.category).loose === k.loose) return h;
      }
      const sameName = (index.name.get(k.name) ?? []).filter((c) => !used.has(c.id));
      const pick = sameName.find((c) => c.category === (want.category ?? null)) ?? sameName[0];
      if (pick) return pick;
      for (const kind of ["exact", "loose"] as const) {
        const list = (index[kind].get(k[kind]) ?? []).filter((c) => !used.has(c.id));
        const p = list.find((c) => c.category === (want.category ?? null)) ?? list[0];
        if (p) return p;
      }
      return null;
    },
  };
}

/**
 * Re-points custom lists at this playlist's channels: entries whose channel is gone or belongs to
 * another playlist (after a move) are matched by name. Unmatched entries stay, shown as missing.
 */
export async function relinkLists(sourceId: string, loginIds?: string[]) {
  const entries = await db.playerChannel.findMany({
    where: {
      login: { sourceId, ...(loginIds ? { id: { in: loginIds } } : {}) },
      OR: [{ channelId: null }, { channel: { is: { sourceId: { not: sourceId } } } }],
    },
    select: { id: true, loginId: true, name: true, categoryName: true },
  });
  if (!entries.length) return { linked: 0, missing: 0 };
  const matcher = await channelMatcher(sourceId);
  const usedBy = new Map<string, Set<string>>();
  for (const loginId of new Set(entries.map((e) => e.loginId))) {
    const kept = await db.playerChannel.findMany({
      where: { loginId, channel: { is: { sourceId } } },
      select: { channelId: true },
    });
    usedBy.set(loginId, new Set(kept.map((k) => k.channelId!)));
  }
  let linked = 0;
  const unlink: string[] = [];
  for (const e of entries) {
    const used = usedBy.get(e.loginId)!;
    const c = matcher.find({ name: e.name, category: e.categoryName }, used);
    if (c) {
      used.add(c.id);
      await db.playerChannel.update({ where: { id: e.id }, data: { channelId: c.id } });
      linked++;
    } else unlink.push(e.id);
  }
  // Left pointing at the old playlist they'd still play from it; clear them so they show as missing.
  if (unlink.length) await db.playerChannel.updateMany({ where: { id: { in: unlink }, channelId: { not: null } }, data: { channelId: null } });
  return { linked, missing: unlink.length };
}

// ---------- M3U export / import ----------

const attr = (v: string) => v.replace(/["\r\n]/g, "'");

/** Extended M3U of a custom list: plays in any IPTV app (VLC, TiviMate…) and loads back in here. */
export function listToM3u(
  items: { number: number; group: string; name: string; sourceName: string; category: string | null; guideId: string | null; logo: string | null; url: string }[],
  guideUrl: string,
) {
  let out = `#EXTM3U url-tvg="${attr(guideUrl)}"\n`;
  for (const i of items) {
    const tags = [
      `tvg-id="${attr(i.guideId ?? "")}"`,
      `tvg-name="${attr(i.name)}"`,
      `tvg-logo="${attr(i.logo ?? "")}"`,
      `tvg-chno="${i.number}"`,
      `group-title="${attr(i.group)}"`,
      i.sourceName !== i.name ? `x-source-name="${attr(i.sourceName)}"` : "",
      i.category ? `x-category="${attr(i.category)}"` : "",
    ].filter(Boolean);
    out += `#EXTINF:-1 ${tags.join(" ")},${i.name.replace(/[\r\n]/g, " ")}\n${i.url}\n`;
  }
  return out;
}

export type M3uItem = { name: string; group: string | null; number: number | null; hubId: number | null; category: string | null };

/** Reads an M3U file (ours or any other app's). Order: tvg-chno when every entry has one, else file order. */
export function parseM3u(text: string): M3uItem[] {
  const items: M3uItem[] = [];
  let pending: M3uItem | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF")) {
      const attrOf = (k: string) => new RegExp(`${k}="([^"]*)"`, "i").exec(line)?.[1]?.trim() || null;
      const title = line.slice(line.lastIndexOf(",") + 1).trim();
      const chno = attrOf("tvg-chno");
      pending = {
        name: attrOf("x-source-name") || attrOf("tvg-name") || title,
        group: attrOf("group-title"),
        number: chno && /^\d+$/.test(chno) ? Number(chno) : null,
        hubId: null,
        category: attrOf("x-category"),
      };
    } else if (line.startsWith("#EXTGRP:") && pending) {
      pending.group ||= line.slice(8).trim() || null;
    } else if (pending && line && !line.startsWith("#")) {
      // Our own export: …/live/<user>/<pass>/<hubId>.ts
      const m = /\/live\/[^/]+\/[^/]+\/(\d+)(?:\.\w+)?$/.exec(line);
      if (m) pending.hubId = Number(m[1]);
      if (pending.name) items.push(pending);
      pending = null;
    }
  }
  if (items.length && items.every((i) => i.number != null)) items.sort((a, b) => a.number! - b.number!);
  return items;
}

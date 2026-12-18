// Live and upcoming games for the admin Sports page and the TV app's Sports screen: the real schedule
// (sports-schedule.ts), each game with the channels that show it. A guide programme shows a game when it names both
// teams and airs at the game's time (not a rerun or a studio show); an event channel when its name names
// both teams and its time is close to the start. Replays never line up with a real game, so they drop out.
import { db } from "./db";
import { parseEvent } from "./epg/events";
import { channelCountry } from "./epg/match";
import { playerChannelName } from "./epg/serve";
import { LIVE, PREVIOUSLY_SHOWN } from "./epg/xmltv";
import type { Prisma } from "@prisma/client";
import { visibleChannelWhere } from "./player";
import { NOT_A_GAME, PRO, RACING, loadSchedule, namesGame, teamTerms, type League, type ScheduledGame } from "./sports-schedule";

export const SPORTS_HOURS = 18;

export type GameChannel = { id: string; hubId: number; name: string; category: string | null; event: boolean };
export type Game = ScheduledGame & { channels: GameChannel[] };

const SPORT_WORDS = ["football", "hockey", "baseball", "basketball", "nfl", "nhl", "mlb", "ncaa", "nascar", "cup series"];

const MIN = 60_000;
/** A programme that carries the game: starts at most 2.5 h before it (pre-game blocks) and covers its start. */
const coversStart = (start: Date, stop: Date, g: ScheduledGame) =>
  start.getTime() <= g.start.getTime() + 45 * MIN && stop.getTime() > g.start.getTime() + 15 * MIN && start.getTime() >= g.start.getTime() - 150 * MIN;

// Which channels show which game, per channel list, for 5 minutes: finding them reads the guide, while
// scores and game state come fresh from the schedule (itself cached 30 s while games are on).
const MATCH_MS = 5 * 60_000;
const cache = new Map<string, { at: number; result: Promise<Map<string, GameChannel[]>> }>();
export type SportsResult = { games: Game[]; failed: League[] };

/**
 * Games live now or in the next `hours`. `channels` limits them to one TV's channels (`key` names that
 * list for the cache); the default is the playlist's visible channels.
 */
export async function loadGames(
  sourceId: string,
  opts: { hours?: number; channels?: Prisma.ChannelWhereInput; key?: string } = {},
): Promise<SportsResult> {
  const hours = opts.hours ?? SPORTS_HOURS;
  const now = new Date();
  const { games: schedule, failed } = await loadSchedule(now, new Date(now.getTime() + hours * 3_600_000));
  const key = `${opts.key ?? sourceId}|${hours}`;
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at >= MATCH_MS) {
    for (const [k, v] of cache) if (Date.now() - v.at >= MATCH_MS) cache.delete(k);
    const result = findChannels(schedule, opts.channels ?? visibleChannelWhere(sourceId), now);
    hit = { at: Date.now(), result };
    cache.set(key, hit);
    result.catch(() => cache.delete(key));
  }
  const channels = await hit.result;
  // College schedules list hundreds of games a day: only those these channels show.
  const games = schedule
    .map((g) => ({ ...g, channels: channels.get(g.id) ?? [] }))
    .filter((g) => PRO.has(g.league) || RACING.has(g.league) || g.channels.length)
    .sort((a, b) => Number(b.live) - Number(a.live) || a.start.getTime() - b.start.getTime());
  return { games, failed };
}

async function findChannels(schedule: ScheduledGame[], where: Prisma.ChannelWhereInput, now: Date): Promise<Map<string, GameChannel[]>> {
  const t0 = Date.now();
  const games: Game[] = schedule.map((g) => ({ ...g, channels: [] }));
  const out = new Map<string, GameChannel[]>();
  if (!games.length) return out;
  const terms = new Map(games.map((g) => [g.id, g.teams.map((t) => teamTerms(g.league, t))]));
  const add = (g: Game, c: GameChannel) => {
    if (!g.channels.some((x) => x.id === c.id)) g.channels.push(c);
  };

  // 1. Matched channels' guides around the games' start times.
  const matched = await db.channel.findMany({
    where: { ...where, epgMatch: { not: null }, epgMatchFeedId: { not: null } },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: { id: true, hubId: true, name: true, displayName: true, epgMatch: true, epgMatchFeedId: true, category: { select: { name: true } } },
  });
  const byGuide = new Map<string, GameChannel[]>();
  for (const c of matched) {
    const k = `${c.epgMatchFeedId}|${c.epgMatch}`;
    const list = byGuide.get(k) ?? [];
    list.push({ id: c.id, hubId: c.hubId, name: c.displayName ?? c.name, category: c.category?.name ?? null, event: false });
    byGuide.set(k, list);
  }
  if (byGuide.size) {
    const starts = games.map((g) => g.start.getTime());
    const from = new Date(Math.min(...starts) - 150 * MIN);
    const to = new Date(Math.max(...starts) + 45 * MIN);
    // Candidates: a team or sport named in the title or sub-title (descriptions are checked below).
    const like = [...new Set([...SPORT_WORDS, ...[...terms.values()].flat(2)])].map((w) => `%${w}%`);
    const rows = await db.$queryRaw<
      { f: string; ch: string; start: Date; stop: Date; title: string; subTitle: string | null; description: string | null; flags: number }[]
    >`
      SELECT "epgSourceId" AS f, "epgChannelId" AS ch, start, stop, title, "subTitle", description, flags
      FROM "Program"
      WHERE start >= ${from} AND start <= ${to} AND stop > ${now}
        AND lower(title || ' ' || coalesce("subTitle", '')) LIKE ANY (${like}::text[])`;
    for (const p of rows) {
      const channels = byGuide.get(`${p.f}|${p.ch}`);
      if (!channels) continue;
      const live = /^live\b/i.test(p.title) || (p.flags & LIVE) !== 0;
      if ((p.flags & PREVIOUSLY_SHOWN) !== 0 && !live) continue;
      if (NOT_A_GAME.test(`${p.title} ${p.subTitle ?? ""}`)) continue;
      const text = `${p.title} ${p.subTitle ?? ""} ${p.description ?? ""}`;
      for (const g of games) {
        if (coversStart(p.start, p.stop, g) && namesGame(g, text, terms.get(g.id)!)) for (const c of channels) add(g, c);
      }
    }
  }

  // 2. Event channels: the event read from the channel name, starting within 90 minutes of the game.
  const events = await db.channel.findMany({
    where: { ...where, epgMatch: null, epgMatchHow: "event" },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: { id: true, hubId: true, name: true, displayName: true, epgMatch: true, epgMatchHow: true, category: { select: { name: true } } },
  });
  for (const c of events) {
    const categoryName = c.category?.name ?? null;
    const ev = parseEvent(c.name, channelCountry({ name: c.name, categoryName }), now);
    if (!ev || ev.stop <= now || NOT_A_GAME.test(ev.title)) continue;
    const text = `${ev.title} ${ev.description ?? ""}`;
    for (const g of games) {
      if (Math.abs(ev.start.getTime() - g.start.getTime()) > 90 * MIN || !namesGame(g, text, terms.get(g.id)!)) continue;
      add(g, { id: c.id, hubId: c.hubId, name: playerChannelName(c, now), category: categoryName, event: true });
    }
  }

  // Channels with a real guide first (they show the game in the TV guide too), then event slots.
  for (const g of games) if (g.channels.length) out.set(g.id, g.channels.sort((a, b) => Number(a.event) - Number(b.event)));
  console.log(`[sports] channels for ${out.size} of ${games.length} games in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
  return out;
}

// Guide output for players: one XMLTV document covering exactly the login's visible channels,
// and Xtream short-EPG answers from the stored programmes.
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { playerLogo } from "../logos";
import { visibleChannelWhere } from "../player";
import { eventGuide, eventGuideId, parseEvent, type GuideEntry } from "./events";
import { is247, namedGuide, namedGuideId } from "./named";
import { eventGuideFix } from "../sports-guide";
import { channelCountry } from "./match";
import { feedsForSource } from "./refresh";
import { LIVE, PREMIERE, PREVIOUSLY_SHOWN } from "./xmltv";
import { tidyProgramme } from "./tidy";

/**
 * The guide id players get for a channel. Matched id first, then a built event or name guide;
 * other unmatched channels keep the provider's.
 */
export function guideId(c: {
  hubId: number;
  epgMatch: string | null;
  epgMatchHow: string | null;
  epgOverride: string | null;
  epgChannelId: string | null;
}) {
  if (!c.epgMatch && c.epgMatchHow === "event") return eventGuideId(c.hubId);
  if (!c.epgMatch && c.epgMatchHow === "named") return namedGuideId(c.hubId);
  return c.epgMatch ?? c.epgOverride ?? c.epgChannelId ?? null;
}

const countryOf = (c: { name: string; category: { name: string } | null }) =>
  channelCountry({ name: c.name, categoryName: c.category?.name ?? null });

type BuiltGuideChannel = { hubId: number; name: string; epgMatchHow: string | null; category: { name: string } | null };
const BUILT = ["event", "named"];

/** A channel's built guide (event or name) and its id; see events.ts and named.ts. */
function builtGuide(c: BuiltGuideChannel, now: Date, fix: Awaited<ReturnType<typeof eventGuideFix>> | undefined): { id: string; rows: GuideEntry[] } {
  if (c.epgMatchHow === "named") return { id: namedGuideId(c.hubId), rows: namedGuide(c.name, is247(c.name, c.category?.name ?? null), now) };
  return { id: eventGuideId(c.hubId), rows: eventGuide(c.name, countryOf(c), now, fix) };
}

/**
 * The channel name players see: the admin's rename, else for event channels just the event
 * ("Canelo vs Mbilli" for "Boxing 4 | Canelo vs Mbilli UK 2:00pm"), else the provider's name.
 * Empty or stale event slots keep the provider's name.
 */
export function playerChannelName(
  c: { name: string; displayName: string | null; epgMatch: string | null; epgMatchHow: string | null; category: { name: string } | null },
  now = new Date(),
) {
  if (c.displayName) return c.displayName;
  if (c.epgMatch || c.epgMatchHow !== "event") return c.name;
  return parseEvent(c.name, countryOf(c), now)?.title ?? c.name;
}

const esc = (s: string) =>
  s.replace(/[<>&"]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[ch]!)
    // XML 1.0 forbids most control characters.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

function xmltvTime(d: Date) {
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
}

/** True once any of the source's feeds has stored programmes. Before that, players use the provider's guide. */
export async function hasStoredGuide(sourceId: string) {
  const feeds = await feedsForSource(sourceId);
  if (!feeds.length) return false;
  const any = await db.program.findFirst({ where: { epgSourceId: { in: feeds.map((f) => f.id) } }, select: { id: true } });
  return !!any;
}

const ID_CHUNK = 200;

/** Streams XMLTV for a source's visible (or one player's listed), matched channels. */
export async function xmltvResponse(
  sourceId: string,
  init: ResponseInit,
  preferFreeLogos = false,
  scope: Prisma.ChannelWhereInput = visibleChannelWhere(sourceId),
  /** TV Tender Player asks for titles tidied (episode lines, Live / New marks); see tidy.ts. */
  tidy = false,
) {
  const channels = await db.channel.findMany({
    where: { ...scope, epgMatch: { not: null } },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: {
      epgMatch: true,
      epgMatchFeedId: true,
      name: true,
      displayName: true,
      logo: true,
      libraryLogo: true,
      orgLogo: true,
      guideLogo: true,
      teamLogo: true,
      logoOverride: true,
    },
  });
  // One <channel> per guide id; the first channel that uses an id decides its feed.
  const byId = new Map<string, { feedId: string; name: string; logo: string | null }>();
  for (const c of channels) {
    if (!c.epgMatch || !c.epgMatchFeedId || byId.has(c.epgMatch)) continue;
    byId.set(c.epgMatch, { feedId: c.epgMatchFeedId, name: c.displayName ?? c.name, logo: playerLogo(c, preferFreeLogos) });
  }
  const byFeed = new Map<string, string[]>();
  for (const [id, v] of byId) {
    const list = byFeed.get(v.feedId) ?? [];
    list.push(id);
    byFeed.set(v.feedId, list);
  }
  const chunks: { feedId: string; ids: string[] }[] = [];
  for (const [feedId, ids] of byFeed)
    for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push({ feedId, ids: ids.slice(i, i + ID_CHUNK) });

  // Event / PPV and 24/7 channels: a guide built from the channel name, after the stored programmes.
  const events = await db.channel.findMany({
    where: { ...scope, epgMatch: null, epgMatchHow: { in: BUILT } },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: {
      hubId: true,
      name: true,
      displayName: true,
      logo: true,
      libraryLogo: true,
      orgLogo: true,
      guideLogo: true,
      teamLogo: true,
      logoOverride: true,
      epgMatchHow: true,
      category: { select: { name: true } },
    },
  });
  const now = new Date();
  const fix = events.some((c) => c.epgMatchHow === "event") ? await eventGuideFix(now) : undefined;
  let eventStep = 0;

  const enc = new TextEncoder();
  let step = -1;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (step === -1) {
        let head = '<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="tv-tender">\n';
        for (const [id, v] of byId) {
          head += `<channel id="${esc(id)}"><display-name>${esc(v.name)}</display-name>`;
          if (v.logo) head += `<icon src="${esc(v.logo)}"/>`;
          head += "</channel>\n";
        }
        for (const c of events) {
          const logo = playerLogo(c, preferFreeLogos);
          const id = c.epgMatchHow === "named" ? namedGuideId(c.hubId) : eventGuideId(c.hubId);
          head += `<channel id="${esc(id)}"><display-name>${esc(playerChannelName({ ...c, epgMatch: null }, now))}</display-name>`;
          if (logo) head += `<icon src="${esc(logo)}"/>`;
          head += "</channel>\n";
        }
        controller.enqueue(enc.encode(head));
        step = 0;
        return;
      }
      if (step >= chunks.length && eventStep < events.length) {
        let out = "";
        for (const c of events.slice(eventStep, eventStep + ID_CHUNK)) {
          const built = builtGuide(c, now, fix);
          const id = esc(built.id);
          for (const p of built.rows) {
            out += `<programme start="${xmltvTime(p.start)}" stop="${xmltvTime(p.stop)}" channel="${id}">`;
            out += `<title>${esc(p.title)}</title>`;
            if (p.description) out += `<desc>${esc(p.description)}</desc>`;
            out += "</programme>\n";
          }
        }
        eventStep += ID_CHUNK;
        controller.enqueue(enc.encode(out));
        return;
      }
      if (step >= chunks.length) {
        controller.enqueue(enc.encode("</tv>\n"));
        controller.close();
        return;
      }
      const { feedId, ids } = chunks[step++];
      const rows = await db.program.findMany({
        where: { epgSourceId: feedId, epgChannelId: { in: ids } },
        orderBy: [{ epgChannelId: "asc" }, { start: "asc" }],
        select: { epgChannelId: true, start: true, stop: true, title: true, description: true, subTitle: true, category: true, flags: true },
      });
      let out = "";
      for (const p of rows) {
        out += `<programme start="${xmltvTime(p.start)}" stop="${xmltvTime(p.stop)}" channel="${esc(p.epgChannelId)}">`;
        out += programmeBody(tidy ? { ...p, ...tidyProgramme(p) } : p);
        out += "</programme>\n";
      }
      if (out) controller.enqueue(enc.encode(out));
    },
  });
  // application/xml is compressed by Next's built-in gzip; the stored guide is a few MB uncompressed.
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/xml; charset=utf-8");
  return new Response(body, { ...init, headers });
}

/**
 * A stored programme's elements in XMLTV order: title, episode title, description, genres, then
 * new / rerun / live (players such as TV Tender Player show these on a programme's details).
 */
function programmeBody(p: { title: string; description: string | null; subTitle: string | null; category: string | null; flags: number }): string {
  let out = `<title>${esc(p.title)}</title>`;
  if (p.subTitle) out += `<sub-title>${esc(p.subTitle)}</sub-title>`;
  if (p.description) out += `<desc>${esc(p.description)}</desc>`;
  for (const c of p.category?.split(" | ") ?? []) if (c) out += `<category>${esc(c)}</category>`;
  if (p.flags & PREVIOUSLY_SHOWN) out += "<previously-shown/>";
  if (p.flags & PREMIERE) out += "<new/>";
  if (p.flags & LIVE) out += "<live/>";
  return out;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const xtreamTime = (d: Date) => d.toISOString().replace("T", " ").slice(0, 19);

/**
 * Xtream get_short_epg / get_simple_data_table from stored programmes, or null when this channel
 * has none (the caller then falls back to the provider).
 */
export async function shortEpg(
  channel: {
    epgMatch: string | null;
    epgMatchFeedId: string | null;
    epgMatchHow: string | null;
    streamId: number;
    hubId: number;
    name: string;
    category: { name: string } | null;
  },
  all: boolean,
  limit: number,
) {
  const now = new Date();
  if (!channel.epgMatch && channel.epgMatchHow && BUILT.includes(channel.epgMatchHow)) {
    const fix = channel.epgMatchHow === "event" ? await eventGuideFix(now) : undefined;
    const built = builtGuide(channel, now, fix);
    const id = built.id;
    const rows = built.rows.filter((p) => all || p.stop > now);
    return {
      epg_listings: rows.slice(0, all ? rows.length : limit).map((p, i) => ({
        id: `${id}-${i}`,
        epg_id: `${id}-${i}`,
        title: b64(p.title),
        lang: "",
        start: xtreamTime(p.start),
        end: xtreamTime(p.stop),
        description: b64(p.description ?? ""),
        channel_id: id,
        start_timestamp: String(Math.floor(p.start.getTime() / 1000)),
        stop_timestamp: String(Math.floor(p.stop.getTime() / 1000)),
        now_playing: p.start <= now && p.stop > now ? 1 : 0,
        has_archive: 0,
      })),
    };
  }
  if (!channel.epgMatch || !channel.epgMatchFeedId) return null;
  const rows = await db.program.findMany({
    where: {
      epgSourceId: channel.epgMatchFeedId,
      epgChannelId: channel.epgMatch,
      ...(all ? {} : { stop: { gt: now } }),
    },
    orderBy: { start: "asc" },
    take: all ? 2000 : limit,
  });
  if (!rows.length) return null;
  return {
    epg_listings: rows.map((p) => ({
      id: String(p.id),
      epg_id: String(p.id),
      title: b64(p.title),
      lang: "",
      start: xtreamTime(p.start),
      end: xtreamTime(p.stop),
      description: b64(p.description ?? ""),
      channel_id: channel.epgMatch,
      start_timestamp: String(Math.floor(p.start.getTime() / 1000)),
      stop_timestamp: String(Math.floor(p.stop.getTime() / 1000)),
      now_playing: p.start <= now && p.stop > now ? 1 : 0,
      has_archive: 0,
    })),
  };
}

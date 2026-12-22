// Xtream Codes compatible API, filtered to what the admin made visible for this login's source.
import { db } from "@/lib/db";
import { guideId, playerChannelName, shortEpg } from "@/lib/epg/serve";
import { playerLogo } from "@/lib/logos";
import { recordDownload } from "@/lib/activity";
import { addCategory, categoriesById, type CategoryRef } from "@/lib/with-category";
import { after, LIST_SELECT, listedChannels, listedGroups, type OutputChannel } from "@/lib/channel-list";
import { authenticatePlayer, loginProblemResponse, noStore, playerChannelWhere, publicUrl, visibleChannelWhere, type PlayerContext } from "@/lib/player";
import { savePlaybackReport } from "@/lib/playback";
import { evaluateAlerts } from "@/lib/alerts";
import { providerApiJson } from "@/lib/xtream";
import { channelForTvId, tvIdOverrides } from "@/lib/tv-ids";
import { streamsInUse } from "@/lib/streams";
import { sportsJson, sportsTeamsJson } from "@/lib/sports-player";
import { vodCategoryJson, vodInfoJson, vodListResponse } from "@/lib/vod";

export const dynamic = "force-dynamic";

const PAGE = 2000;

async function readParams(req: Request): Promise<URLSearchParams> {
  const params = new URL(req.url).searchParams;
  if (req.method === "POST") {
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
      const form = await req.formData().catch(() => null);
      form?.forEach((v, k) => {
        if (typeof v === "string" && !params.has(k)) params.set(k, v);
      });
    }
  }
  return params;
}

function json(data: unknown) {
  return Response.json(data, noStore());
}

function accountInfo(req: Request, ctx: PlayerContext, password: string) {
  const base = new URL(publicUrl(req));
  const https = base.protocol === "https:";
  const port = base.port || (https ? "443" : "80");
  const now = new Date();
  return {
    user_info: {
      username: ctx.login.username,
      password,
      message: "",
      auth: 1,
      status: "Active",
      exp_date: ctx.source.expiresAt ? String(Math.floor(ctx.source.expiresAt.getTime() / 1000)) : null,
      is_trial: "0",
      active_cons: String(streamsInUse(ctx.source) ?? 0), // the provider's count, when checked in the last 15 min
      created_at: String(Math.floor(ctx.login.createdAt.getTime() / 1000)),
      max_connections: String(ctx.source.maxConnections ?? 1),
      allowed_output_formats: ["m3u8", "ts"],
    },
    server_info: {
      url: base.hostname,
      port,
      https_port: https ? port : "443",
      server_protocol: https ? "https" : "http",
      rtmp_port: "0",
      timezone: "UTC",
      timestamp_now: Math.floor(now.getTime() / 1000),
      time_now: now.toISOString().replace("T", " ").slice(0, 19),
      process: true,
    },
  };
}

async function liveCategories(ctx: PlayerContext) {
  if (ctx.login.customList) {
    return listedGroups(await listedChannels(ctx.login.id, ctx.source.id)).map((g) => ({ category_id: g.id, category_name: g.name, parent_id: 0 }));
  }
  const cats = await db.category.findMany({
    where: { sourceId: ctx.source.id, hidden: false, channels: { some: { hidden: false } } },
    orderBy: { sortOrder: "asc" },
    select: { extId: true, name: true },
  });
  return cats.map((c) => ({ category_id: c.extId, category_name: c.name, parent_id: 0 }));
}

function streamJson(ctx: PlayerContext, c: OutputChannel, num: number, cat: string, now: Date, ids: Map<string, number>) {
  return JSON.stringify({
    num,
    name: playerChannelName(c, now),
    stream_type: "live",
    stream_id: ids.get(c.id) ?? c.hubId, // this TV's id for the channel (see tv-ids.ts)
    stream_icon: playerLogo(c, ctx.source.preferFreeLogos) ?? "",
    epg_channel_id: guideId(c),
    added: "0",
    is_adult: 0,
    category_id: cat,
    category_ids: cat && /^\d+$/.test(cat) ? [Number(cat)] : [],
    custom_sid: "",
    tv_archive: c.tvArchive ? 1 : 0,
    direct_source: "",
    tv_archive_duration: c.tvArchiveDays ?? 0,
  });
}

/** A player's own list: at most a few hundred channels, numbered by their place in the list. */
async function listedStreams(ctx: PlayerContext, categoryId: string | null) {
  const now = new Date();
  const list = (await listedChannels(ctx.login.id, ctx.source.id)).filter((l) => !categoryId || l.groupId === categoryId);
  const ids = await tvIdOverrides(ctx.login.id, ctx.source.id);
  const body = `[${list.map((l) => streamJson(ctx, l.channel, l.number, l.groupId, now, ids)).join(",")}]`;
  return new Response(body, noStore({ headers: { "Content-Type": "application/json; charset=utf-8" } }));
}

/** Streams the (possibly 50k+) channel list as a JSON array, 2000 rows per query. */
function liveStreams(ctx: PlayerContext, categoryExtId: string | null) {
  if (ctx.login.customList) return listedStreams(ctx, categoryExtId);
  const where = {
    ...visibleChannelWhere(ctx.source.id),
    ...(categoryExtId ? { category: { is: { extId: categoryExtId, hidden: false } } } : {}),
  };
  const enc = new TextEncoder();
  let last: { id: string; sortOrder: number } | undefined;
  let categories: Map<string, CategoryRef> | undefined;
  let index = 0;
  let first = true;
  let done = false;

  let ids: Map<string, number> | undefined;
  const now = new Date(); // event names are read relative to one moment per list
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) return;
      ids ??= await tvIdOverrides(ctx.login.id, ctx.source.id);
      categories ??= await categoriesById(ctx.source.id);
      if (first) controller.enqueue(enc.encode("["));
      const rows = addCategory(
        await db.channel.findMany({ where: after(where, last), orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: PAGE, select: LIST_SELECT }),
        categories,
      );
      const parts: string[] = [];
      for (const c of rows) {
        index++;
        parts.push(streamJson(ctx, c, c.number ?? index, c.category?.extId ?? "", now, ids));
      }
      if (parts.length) controller.enqueue(enc.encode((first ? "" : ",") + parts.join(",")));
      first = false;
      if (rows.length < PAGE) {
        controller.enqueue(enc.encode("]"));
        controller.close();
        done = true;
      } else {
        last = rows[rows.length - 1];
      }
    },
  });
  return new Response(body, noStore({ headers: { "Content-Type": "application/json; charset=utf-8" } }));
}

/**
 * Short EPG for one visible channel: from the stored guide when the channel is matched,
 * otherwise passed through to the provider.
 */
async function channelEpg(ctx: PlayerContext, params: URLSearchParams) {
  // Players send this TV's id for the channel; the provider is asked with its own id.
  const tvId = Number(params.get("stream_id"));
  if (!Number.isSafeInteger(tvId)) return json({ epg_listings: [] });
  const visible = await channelForTvId(ctx.login.id, tvId, playerChannelWhere(ctx), {
    id: true,
    streamId: true,
    hubId: true,
    name: true,
    epgMatch: true,
    epgMatchFeedId: true,
    epgMatchHow: true,
    category: { select: { name: true } },
  });
  if (!visible) return json({ epg_listings: [] });
  const limit = params.get("limit");
  const stored = await shortEpg(
    visible,
    params.get("action") === "get_simple_data_table",
    limit && /^\d+$/.test(limit) ? Math.min(Number(limit), 200) : 4,
  );
  if (stored) return json(stored);
  if (ctx.source.type === "M3U") return json({ epg_listings: [] }); // no provider API behind a playlist
  const forward: Record<string, string> = { action: params.get("action")!, stream_id: String(visible.streamId) };
  if (limit && /^\d+$/.test(limit)) forward.limit = limit;
  try {
    const { result } = await providerApiJson(ctx.source, forward);
    return json(result);
  } catch {
    return json({ epg_listings: [] });
  }
}

async function handle(req: Request) {
  const params = await readParams(req);
  const password = params.get("password");
  const ctx = await authenticatePlayer(req, params.get("username"), password);
  if (typeof ctx === "string") {
    // The Xtream API answers a refused login with 200 and auth 0; "try again later" keeps its own status.
    const { status, headers } = loginProblemResponse(ctx);
    headers.delete("content-type");
    return Response.json({ user_info: { auth: 0 } }, { status: ctx === "refused" ? 200 : status, headers });
  }

  switch (params.get("action")) {
    case null:
    case "":
      return json(accountInfo(req, ctx, password!));
    case "get_live_categories":
      return json(await liveCategories(ctx));
    case "get_live_streams":
      recordDownload(req, ctx.login.id, "LIST");
      return liveStreams(ctx, params.get("category_id"));
    case "get_short_epg":
    case "get_simple_data_table":
      return channelEpg(ctx, params);
    // Films & series: empty unless the playlist and this TV both have them on (see lib/vod.ts).
    case "get_vod_categories":
      return json(await vodCategoryJson(ctx, "FILM"));
    case "get_series_categories":
      return json(await vodCategoryJson(ctx, "SERIES"));
    case "get_vod_streams":
      return vodListResponse(ctx, "FILM", "get_vod_streams", params.get("category_id"));
    case "get_series":
      return vodListResponse(ctx, "SERIES", "get_series", params.get("category_id"));
    case "get_vod_info":
      return json(await vodInfoJson(ctx, "FILM", params.get("vod_id") ?? ""));
    case "get_series_info":
      return json(await vodInfoJson(ctx, "SERIES", params.get("series_id") ?? ""));
    // TV Tender Player's Sports screen (not part of the Xtream API).
    case "get_sports":
      return json(await sportsJson(ctx, params));
    case "get_sports_teams":
      return json(await sportsTeamsJson());
    // TV Tender Player saying a channel won't play, or plays again (not part of the Xtream API).
    case "report":
      if (await savePlaybackReport(ctx, params)) void evaluateAlerts().catch((err) => console.error("[alerts]", err instanceof Error ? err.message : err));
      return json({ ok: true });
    default:
      // Unknown actions get an empty list, which keeps players happy.
      return json([]);
  }
}

export const GET = handle;
export const POST = handle;

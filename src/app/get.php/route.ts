// M3U playlist for players that don't speak the Xtream API. Stream URLs point at this server's
// /live/... redirect, so a provider domain change never requires re-downloading the playlist.
import { addCategory, categoriesById, type CategoryRef } from "@/lib/with-category";
import { after, LIST_SELECT, listedChannels, type OutputChannel } from "@/lib/channel-list";
import { db } from "@/lib/db";
import { guideId, playerChannelName } from "@/lib/epg/serve";
import { playerLogo } from "@/lib/logos";
import { recordDownload } from "@/lib/activity";
import { authenticatePlayer, loginProblemResponse, noStore, publicUrl, visibleChannelWhere } from "@/lib/player";
import { tvIdOverrides } from "@/lib/tv-ids";

export const dynamic = "force-dynamic";

const PAGE = 2000;
const attr = (v: string) => v.replace(/["\r\n]/g, "'");

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const username = params.get("username");
  const password = params.get("password");
  const ctx = await authenticatePlayer(req, username, password);
  if (typeof ctx === "string") return loginProblemResponse(ctx);
  if (req.method === "GET") recordDownload(req, ctx.login.id, "LIST");

  const output = params.get("output");
  const ext = output === "m3u8" || output === "hls" ? "m3u8" : "ts";
  const base = publicUrl(req);
  const u = encodeURIComponent(username!);
  const p = encodeURIComponent(password!);
  const now = new Date(); // event names are read relative to one moment per list
  const ids = await tvIdOverrides(ctx.login.id, ctx.source.id); // this TV's ids (see tv-ids.ts)
  const head = `#EXTM3U url-tvg="${base}/xmltv.php?username=${u}&password=${p}"\n`;
  const entry = (c: OutputChannel, number: number | null, group: string) => {
    const name = playerChannelName(c, now);
    const tags = [
      `tvg-id="${attr(guideId(c) ?? "")}"`,
      `tvg-name="${attr(name)}"`,
      `tvg-logo="${attr(playerLogo(c, ctx.source.preferFreeLogos) ?? "")}"`,
      number ? `tvg-chno="${number}"` : "",
      `group-title="${attr(group)}"`,
      c.tvArchive ? `catchup="xc" catchup-days="${c.tvArchiveDays ?? 1}"` : "",
    ].filter(Boolean);
    return `#EXTINF:-1 ${tags.join(" ")},${name.replace(/[\r\n]/g, " ")}\n${base}/live/${u}/${p}/${ids.get(c.id) ?? c.hubId}.${ext}\n`;
  };
  const headers = noStore({
    headers: {
      "Content-Type": "audio/x-mpegurl; charset=utf-8",
      "Content-Disposition": 'inline; filename="playlist.m3u"',
    },
  });

  // A player's own list: a few hundred channels at most, in its order and numbering.
  if (ctx.login.customList) {
    const list = await listedChannels(ctx.login.id, ctx.source.id);
    return new Response(head + list.map((l) => entry(l.channel, l.number, l.group)).join(""), headers);
  }

  const where = visibleChannelWhere(ctx.source.id);
  const enc = new TextEncoder();
  let last: { id: string; sortOrder: number } | undefined;
  let categories: Map<string, CategoryRef> | undefined;
  let started = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(enc.encode(head));
      }
      categories ??= await categoriesById(ctx.source.id);
      const rows = addCategory(
        await db.channel.findMany({ where: after(where, last), orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: PAGE, select: LIST_SELECT }),
        categories,
      );
      let chunk = "";
      for (const c of rows) chunk += entry(c, c.number, c.category?.name ?? "Other");
      if (chunk) controller.enqueue(enc.encode(chunk));
      if (rows.length < PAGE) controller.close();
      else last = rows[rows.length - 1];
    },
  });

  return new Response(body, headers);
}

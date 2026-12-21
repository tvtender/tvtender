// Guide for players. Once the guide refresh has stored programmes, this serves one XMLTV document
// built for this login: only its visible channels, using the matched guide ids that
// player_api.php / get.php hand out. Until then it redirects to the provider's own xmltv.php.
import { decryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { hasStoredGuide, xmltvResponse } from "@/lib/epg/serve";
import { recordDownload } from "@/lib/activity";
import { authenticatePlayer, loginProblemResponse, noStore, playerChannelWhere } from "@/lib/player";
import { bestBaseUrl } from "@/lib/xtream";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const ctx = await authenticatePlayer(req, params.get("username"), params.get("password"));
  if (typeof ctx === "string") return loginProblemResponse(ctx);
  recordDownload(req, ctx.login.id, "GUIDE");

  if (await hasStoredGuide(ctx.source.id)) return xmltvResponse(ctx.source.id, noStore(), ctx.source.preferFreeLogos, playerChannelWhere(ctx), params.get("tidy") === "1");

  if (ctx.source.type === "M3U") {
    // Not refreshed yet: send players to the playlist's own guide link if it had one.
    const feed = await db.epgSource.findFirst({
      where: { sourceId: ctx.source.id, enabled: true, url: { not: null } },
      orderBy: { priority: "asc" },
    });
    if (feed?.url) return Response.redirect(feed.url, 302);
    const empty = '<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="tv-tender"></tv>\n';
    return new Response(empty, noStore({ headers: { "Content-Type": "application/xml; charset=utf-8" } }));
  }

  const base = bestBaseUrl(ctx.source);
  if (!base) return new Response("No server URL configured", noStore({ status: 503 }));
  const q = new URLSearchParams({ username: ctx.source.username, password: decryptSecret(ctx.source.passwordEnc) });
  return Response.redirect(`${base}/xmltv.php?${q}`, 302);
}

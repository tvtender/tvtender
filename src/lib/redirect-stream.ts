import { decryptSecret } from "./crypto";
import { recordPlay } from "./activity";
import { checkStreamsAfterPlay } from "./streams";
import { authenticatePlayer, noStore, playerChannelWhere, providerStreamUrl } from "./player";
import { channelForTvId } from "./tv-ids";
import { vodPlayLabel } from "./vod";

/**
 * Shared by /live/... and /timeshift/...: checks the player login and that the channel is
 * visible, then redirects to the provider. Only the redirect passes through this server.
 */
export async function redirectToProvider(
  req: Request,
  kind: "live" | "timeshift",
  username: string,
  password: string,
  file: string,
  middle: string[] = [],
) {
  // Next.js has already URL-decoded the dynamic segments.
  const ctx = await authenticatePlayer(req, username, password);
  if (!ctx) return new Response("Invalid login", noStore({ status: 401 }));

  const m = /^(\d+)(?:\.(ts|m3u8))?$/.exec(file);
  if (!m) return new Response("Not found", noStore({ status: 404 }));
  const tvId = Number(m[1]); // this TV's id for the channel; the provider gets its own stream id
  const ext = m[2] ?? "ts";

  const visible = await channelForTvId(ctx.login.id, tvId, playerChannelWhere(ctx), {
    id: true,
    streamId: true,
    streamUrlEnc: true,
    name: true,
    displayName: true,
  });
  if (!visible) return new Response("Not found", noStore({ status: 404 }));

  // M3U sources: each channel has its own URL from the playlist. No catch-up API there.
  let target: string | null;
  if (ctx.source.type === "M3U") {
    if (kind !== "live" || !visible.streamUrlEnc) return new Response("Not found", noStore({ status: 404 }));
    target = decryptSecret(visible.streamUrlEnc);
  } else {
    target = providerStreamUrl(ctx, kind, [...middle, `${visible.streamId}.${ext}`].join("/"));
  }
  if (!target) return new Response("No server URL configured", noStore({ status: 503 }));
  const started = recordPlay(req, ctx.login.id, `${visible.displayName ?? visible.name}${kind === "timeshift" ? " (catch-up)" : ""}`);
  // Streams in use, if turned on (Settings → Alerts): asked of the provider shortly after the start.
  if (started && ctx.source.type === "XTREAM") checkStreamsAfterPlay(ctx.source.id, ctx.login.id);
  return new Response(null, noStore({ status: 302, headers: { Location: target } }));
}

/**
 * /movie/… and /series/…: a redirect to the provider, like live channels. Answers 404 unless films & series
 * are on for this TV and the title's category is shown, so a hidden category can't be played by guessing ids.
 */
export async function redirectToVod(req: Request, kind: "movie" | "series", username: string, password: string, file: string) {
  const ctx = await authenticatePlayer(req, username, password);
  if (!ctx) return new Response("Invalid login", noStore({ status: 401 }));

  const m = /^(\d+)(?:\.([a-z0-9]{1,8}))?$/i.exec(file);
  if (!m) return new Response("Not found", noStore({ status: 404 }));
  const label = await vodPlayLabel(ctx, kind === "movie" ? "FILM" : "SERIES", m[1]);
  if (!label) return new Response("Not found", noStore({ status: 404 }));
  // The player normally sends the container it asked for; mp4 is a safe guess when it doesn't.
  const target = providerStreamUrl(ctx, kind, `${m[1]}.${m[2] ?? "mp4"}`);
  if (!target) return new Response("No server URL configured", noStore({ status: 503 }));
  const started = recordPlay(req, ctx.login.id, label);
  // Films and episodes count toward the streams in use, like channels do.
  if (started && ctx.source.type === "XTREAM") checkStreamsAfterPlay(ctx.source.id, ctx.login.id);
  return new Response(null, noStore({ status: 302, headers: { Location: target } }));
}

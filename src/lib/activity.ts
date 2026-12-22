// Player activity for the admin dashboard: when each TV login was last seen, from where, with which
// app, which channel it last started, and when it last fetched the channel list and guide.
// Everything is written fire-and-forget after the response is decided, so players never wait on it.
// The server only sees redirects: it knows a channel was started, not how long it was watched.
import type { PlayerEventKind } from "@prisma/client";
import { clientIpFrom } from "./client-ip";
import { db } from "./db";

const SEEN_EVERY_MS = 60_000; // lastUsedAt/IP write throttle per login
const PLAY_DEDUPE_MS = 60_000; // players retry a start several times in a few seconds
const KEEP_DAYS = 30;
const KEEP_PER_LOGIN = 200;

export const ONLINE_MS = 5 * 60_000;

type Login = { id: string; lastUsedAt: Date | null };

const lastSeen = new Map<string, number>();
const lastPlay = new Map<string, { channel: string; at: number }>();
const lastDownload = new Map<string, number>();

function country(req: Request): string | null {
  const c = req.headers.get("cf-ipcountry")?.trim().toUpperCase();
  return c && /^[A-Z]{2}$/.test(c) && c !== "XX" ? c : null;
}

const ua = (req: Request) => req.headers.get("user-agent")?.slice(0, 200) || null;

/** Any authenticated player request: keeps "last seen", IP and country fresh (at most once a minute). */
export function touchLogin(req: Request, login: Login, isStream: boolean) {
  const now = Date.now();
  const prev = lastSeen.get(login.id) ?? login.lastUsedAt?.getTime() ?? 0;
  if (now - prev < SEEN_EVERY_MS) return;
  lastSeen.set(login.id, now);
  void db.playerLogin
    .update({
      where: { id: login.id },
      data: {
        lastUsedAt: new Date(now),
        lastIp: clientIpFrom(req.headers).slice(0, 64),
        lastCountry: country(req),
        // Stream requests often come from the device's video player, not the app: kept apart.
        ...(isStream ? { lastPlayerUa: ua(req) } : { lastUserAgent: ua(req) }),
      },
    })
    .catch(() => {});
}

/**
 * A channel was started (live or catch-up). Repeated starts of the same channel within a minute count
 * once. Returns false for such a repeat.
 */
export function recordPlay(req: Request, loginId: string, channel: string): boolean {
  const now = Date.now();
  const prev = lastPlay.get(loginId);
  if (prev && prev.channel === channel && now - prev.at < PLAY_DEDUPE_MS) return false;
  lastPlay.set(loginId, { channel, at: now });
  const at = new Date(now);
  void Promise.all([
    db.playerLogin.update({ where: { id: loginId }, data: { lastPlayAt: at, lastChannel: channel.slice(0, 200), lastPlayerUa: ua(req) } }),
    db.playerEvent.create({ data: { loginId, at, kind: "PLAY", channel: channel.slice(0, 200), country: country(req) } }),
  ]).catch(() => {});
  return true;
}

/** The app downloaded its channel list (get.php or get_live_streams) or the guide (xmltv.php). */
export function recordDownload(req: Request, loginId: string, kind: Exclude<PlayerEventKind, "PLAY">) {
  // Some apps fetch the list one category at a time: one event per minute is enough.
  const key = `${loginId}:${kind}`;
  const now = Date.now();
  if (now - (lastDownload.get(key) ?? 0) < PLAY_DEDUPE_MS) return;
  lastDownload.set(key, now);
  const at = new Date(now);
  void Promise.all([
    db.playerLogin.update({
      where: { id: loginId },
      data: { ...(kind === "LIST" ? { lastListAt: at } : { lastGuideAt: at }), lastUserAgent: ua(req) },
    }),
    db.playerEvent.create({ data: { loginId, at, kind, country: country(req) } }),
  ]).catch(() => {});
}

/** Scheduler: drop events older than 30 days and beyond the newest 200 per login. */
export async function pruneActivity() {
  await db.playbackProblem.deleteMany({ where: { lastAt: { lt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } } });
  await db.playerEvent.deleteMany({ where: { at: { lt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } } });
  await db.$executeRaw`
    DELETE FROM "PlayerEvent" e USING (
      SELECT id FROM (
        SELECT id, row_number() OVER (PARTITION BY "loginId" ORDER BY at DESC) AS n FROM "PlayerEvent"
      ) ranked WHERE n > ${KEEP_PER_LOGIN}
    ) old WHERE e.id = old.id`;
}

/** Friendly app name from a User-Agent. */
export function appName(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const u = userAgent;
  const known: [RegExp, string][] = [
    [/^TVTender-TV\//, "TV Tender Player"],
    [/tivimate/i, "TiviMate"],
    [/smarters/i, "IPTV Smarters"],
    [/televizo/i, "Televizo"],
    [/sparkle/i, "Sparkle TV"],
    [/ott ?navigator/i, "OTT Navigator"],
    [/purple/i, "Purple Player"],
    [/kodi/i, "Kodi"],
    [/vlc|libvlc/i, "VLC"],
    [/libmpv|mpv/i, "mpv-based player"],
    [/^IPTV Player/i, "IPTV Player"],
    [/exoplayer/i, "Android ExoPlayer"],
    [/^Dalvik\//i, "Android video player"],
    [/^okhttp\//i, "Android app (okhttp)"],
    [/^Lavf\//i, "FFmpeg-based player"],
    [/AppleCoreMedia|AVPlayer/i, "Apple player"],
    [/Mozilla\//i, "Web browser"],
  ];
  for (const [re, name] of known) if (re.test(u)) return name;
  return u.split(/[\s/;(]/)[0].slice(0, 40) || null;
}

/** Device hint from a User-Agent, e.g. "Android 14; Chromecast". Callers try the video player's UA first:
 *  some apps send a made-up one for the channel list (iMPlayer always says "Android 12; Pixel 5"), while
 *  their player reports the real Android version, sometimes as "(Linux;Android 17)" with no space. */
export function deviceHint(userAgent: string | null | undefined): string | null {
  const m = /\((?:Linux; ?(?:U; )?)?(Android [\d.]+)[^;)]*(?:; ([^;)]+?)(?: Build\/[^;)]*)?)?\)/.exec(userAgent ?? "");
  if (!m) return null;
  return [m[1], m[2]].filter(Boolean).join(" · ");
}

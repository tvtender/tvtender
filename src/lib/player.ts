// Xtream-compatible output for external players (TiviMate, IPTV Smarters, …).
// Players log in with credentials this server issues (PlayerLogin). They get the admin-curated
// channel list from here, and every play request is answered with a redirect to the provider,
// so video always flows provider -> viewer.
import { randomInt, timingSafeEqual } from "node:crypto";
import { touchLogin } from "./activity";
import { clientIpFrom } from "./client-ip";
import type { Prisma } from "@prisma/client";
import { decryptSecret } from "./crypto";
import { db } from "./db";
import { isLimited, rateLimit } from "./ratelimit";
import { bestBaseUrl } from "./xtream";

const FAIL_LIMIT = 20; // failed logins per IP per 15 minutes
const FAIL_WINDOW_MS = 15 * 60_000;

export function clientIp(req: Request): string {
  return clientIpFrom(req.headers);
}

/**
 * Optional plain-http address for TV apps, e.g. http://tvp.example.com. Streams are redirects to the
 * provider, and most providers are http only; Android's stock player (ExoPlayer) won't follow an
 * https-to-http redirect, so those apps need to reach the hub over http too.
 */
export function playerHttpUrl(): string | null {
  const v = process.env.PLAYER_HTTP_URL?.trim().replace(/\/+$/, "");
  return v && /^http:\/\/[^/\s]+$/i.test(v) ? v : null;
}

/** Public base URL players should use, e.g. https://tv.example.com (or the http one, if they came in on it). */
export function publicUrl(req: Request): string {
  const http = playerHttpUrl();
  if (http) {
    const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").toLowerCase();
    if (host === new URL(http).host) return http;
  }
  const env = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  if (env) return env;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost";
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  return `${proto}://${host}`;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type PlayerContext = NonNullable<Awaited<ReturnType<typeof authenticatePlayer>>>;

/** Validates player credentials. Returns null for any failure (bad login, revoked, disabled, rate-limited). */
export async function authenticatePlayer(req: Request, username: string | null, password: string | null) {
  const ip = clientIp(req);
  if (isLimited(`player-fail:${ip}`, FAIL_LIMIT)) return null;
  const fail = () => {
    rateLimit(`player-fail:${ip}`, FAIL_LIMIT, FAIL_WINDOW_MS);
    return null;
  };
  if (!username || !password) return fail();

  const login = await db.playerLogin.findUnique({
    where: { username },
    include: {
      user: { select: { disabled: true } },
      source: { include: { urls: true } },
    },
  });
  if (!login || login.revokedAt || login.user.disabled || !login.source.enabled) return fail();
  if (!safeEqual(decryptSecret(login.passwordEnc), password)) return fail();

  touchLogin(req, login, /^\/(live|timeshift)\//.test(new URL(req.url).pathname));
  return { login, source: login.source };
}

/**
 * Provider stream URL for a channel, film or episode. Only used as a redirect target, never fetched.
 * The kind is also the provider's path prefix (/live/, /timeshift/, /movie/, /series/).
 */
export function providerStreamUrl(ctx: PlayerContext, kind: "live" | "timeshift" | "movie" | "series", tail: string): string | null {
  const base = bestBaseUrl(ctx.source);
  if (!base) return null;
  const user = encodeURIComponent(ctx.source.username);
  const pass = encodeURIComponent(decryptSecret(ctx.source.passwordEnc));
  return `${base}/${kind}/${user}/${pass}/${tail}`;
}

// Easy to type with a TV remote: lowercase letters and digits without look-alikes (0/o, 1/l/i).
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
function randomString(len: number) {
  let s = "";
  for (let i = 0; i < len; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

export async function generatePlayerUsername(hint: string): Promise<string> {
  const slug =
    hint
      .toLowerCase()
      .split("@")[0]
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 12) || "user";
  for (let i = 0; i < 10; i++) {
    const candidate = `${slug}${randomString(4)}`;
    if (!(await db.playerLogin.findUnique({ where: { username: candidate } }))) return candidate;
  }
  throw new Error("Could not generate a unique username");
}

export function generatePlayerPassword(): string {
  return randomString(10);
}

/** Visible-channel filter shared by every output endpoint. */
export function visibleChannelWhere(sourceId: string): Prisma.ChannelWhereInput {
  return {
    sourceId,
    hidden: false,
    OR: [{ categoryId: null }, { category: { is: { hidden: false } } }],
  };
}

export function noStore(init: ResponseInit = {}): ResponseInit {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return { ...init, headers };
}

/**
 * The channels one player may see and play: its own list when it has one (any of the playlist's
 * channels, hidden or not), else the playlist's visible channels.
 */
export function playerChannelWhere(ctx: { login: { id: string; customList: boolean }; source: { id: string } }): Prisma.ChannelWhereInput {
  return ctx.login.customList
    ? { sourceId: ctx.source.id, playerChannels: { some: { loginId: ctx.login.id } } }
    : visibleChannelWhere(ctx.source.id);
}

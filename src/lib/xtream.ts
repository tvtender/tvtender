import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import StreamArray from "stream-json/streamers/StreamArray";
import { decryptSecret } from "./crypto";
import { db } from "./db";
import { addressSecrets, redactLogin } from "./redact";
import { safeJsonOptions } from "./safe-json";

// Xtream Codes "player_api.php" client. Video is never fetched here: only account info,
// categories and channel lists. A source has several base URLs because providers rotate
// domains, and every call tries them in turn.

// Some providers 404 browser-like agents from non-browsers; Android IPTV apps send okhttp.
export const USER_AGENT = process.env.XTREAM_USER_AGENT || "okhttp/4.12.0";
const API_TIMEOUT_MS = 20_000;
const LIST_TIMEOUT_MS = 5 * 60_000;
const IDLE_TIMEOUT_MS = 60_000;

export class XtreamError extends Error {}

export type SourceWithUrls = {
  id: string;
  username: string;
  passwordEnc: string;
  urls: { id: string; url: string; priority: number; lastOkAt: Date | null }[];
};

export type AccountInfo = {
  status: string;
  expiresAt: Date | null;
  maxConnections: number | null;
  activeConnections: number | null;
  formats: string[];
  timezone: string | null;
  trial?: boolean;
};

export type XtreamCategory = { category_id: string | number; category_name: string };

export type XtreamLiveStream = {
  num?: number | string;
  name?: string;
  stream_id: number | string;
  stream_icon?: string | null;
  epg_channel_id?: string | null;
  category_id?: string | number | null;
  category_ids?: (string | number)[] | null;
  tv_archive?: number | string | null;
  tv_archive_duration?: number | string | null;
};

/**
 * Turns whatever was pasted into a base URL: strips paths like /get.php or /player_api.php,
 * query strings and trailing slashes. Also pulls credentials out of a pasted M3U link.
 */
export function parseServerInput(input: string): { url: string; username?: string; password?: string } | null {
  let raw = input.trim();
  if (!raw) return null;
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const username = u.searchParams.get("username") ?? undefined;
  const password = u.searchParams.get("password") ?? undefined;
  return { url: `${u.protocol}//${u.host}`, username, password };
}

function apiUrl(base: string, username: string, password: string, params: Record<string, string> = {}): string {
  const q = new URLSearchParams({ username, password, ...params });
  return `${base}/player_api.php?${q}`;
}

/** URLs that worked most recently first, then by priority. */
function orderedUrls(source: SourceWithUrls) {
  return [...source.urls].sort((a, b) => {
    const ok = (b.lastOkAt?.getTime() ?? 0) - (a.lastOkAt?.getTime() ?? 0);
    return ok !== 0 ? ok : a.priority - b.priority;
  });
}

function describe(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "ENOTFOUND") return "domain does not resolve (dead mirror?)";
    if (cause?.code === "ECONNREFUSED") return "connection refused";
    if (err.name === "TimeoutError" || cause?.code === "UND_ERR_CONNECT_TIMEOUT") return "timed out";
    return cause?.message ?? err.message;
  }
  return String(err);
}

/** What a provider error must not show: the login and every server address of the source. */
function loginSecrets(source: SourceWithUrls, password: string) {
  return [source.username, password, ...addressSecrets(source.urls.map((u) => u.url))];
}

/** Why a provider call failed, in words that are safe to log or store: the login and server addresses are hidden. */
export function safeProviderError(err: unknown, source: SourceWithUrls): string {
  return redactLogin(describe(err), loginSecrets(source, decryptSecret(source.passwordEnc)));
}

/**
 * Runs `fn` against each base URL until one succeeds, recording per-URL health.
 * Credential errors are not retried on other mirrors: they share one account.
 */
type FailoverOptions = {
  /** Off for VOD calls: a failing list must not mark the mirror as down for live TV. */
  recordHealth?: boolean;
};

async function withFailover<T>(
  source: SourceWithUrls,
  fn: (base: string, user: string, pass: string) => Promise<T>,
  { recordHealth = true }: FailoverOptions = {},
) {
  if (source.urls.length === 0) throw new XtreamError("No server URLs configured");
  const password = decryptSecret(source.passwordEnc);
  const secrets = loginSecrets(source, password);
  const errors: string[] = [];

  for (const u of orderedUrls(source)) {
    try {
      const result = await fn(u.url, source.username, password);
      if (recordHealth) await db.sourceUrl.update({ where: { id: u.id }, data: { lastOkAt: new Date(), lastError: null } });
      return { result, baseUrl: u.url };
    } catch (err) {
      // The address is left out: the failure is stored on the mirror's row and shown there.
      const msg = redactLogin(describe(err), secrets);
      errors.push(msg);
      if (recordHealth) await db.sourceUrl.update({ where: { id: u.id }, data: { lastError: msg.slice(0, 300) } });
      if (err instanceof XtreamError) throw err;
    }
  }
  throw new XtreamError(`All server URLs failed. ${errors.join("; ")}`);
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("response was not JSON (not an Xtream server?)");
  }
}

function toDate(unix: unknown): Date | null {
  const n = Number(unix);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : null;
}

function toInt(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** One account check against one server address. Throws XtreamError for a rejected login. */
export async function probeAccount(base: string, user: string, pass: string): Promise<AccountInfo> {
  const data = (await getJson(apiUrl(base, user, pass))) as {
    user_info?: Record<string, unknown>;
    server_info?: Record<string, unknown>;
  };
  const ui = data?.user_info;
  if (!ui) throw new Error("unexpected response (no user_info)");
  if (Number(ui.auth) !== 1) throw new XtreamError("Login rejected by provider (wrong username or password)");
  return {
    status: String(ui.status ?? "unknown"),
    expiresAt: toDate(ui.exp_date),
    maxConnections: toInt(ui.max_connections),
    activeConnections: toInt(ui.active_cons),
    formats: Array.isArray(ui.allowed_output_formats) ? ui.allowed_output_formats.map(String) : [],
    timezone: data.server_info?.timezone ? String(data.server_info.timezone) : null,
    trial: String(ui.is_trial ?? "0") === "1",
  };
}

/** Live categories for one server address (a small call), without recording mirror health. */
export async function probeLiveCategories(base: string, user: string, pass: string): Promise<number> {
  const data = await getJson(apiUrl(base, user, pass, { action: "get_live_categories" }));
  return Array.isArray(data) ? data.length : 0;
}

export { describe as describeFetchError };

export async function getAccountInfo(source: SourceWithUrls) {
  return withFailover(source, (base, user, pass) => probeAccount(base, user, pass));
}

/** Base URL to send players to: the most recently working mirror (no network call). */
export function bestBaseUrl(source: SourceWithUrls): string | null {
  return orderedUrls(source)[0]?.url ?? null;
}

/** Passes a small player_api.php request (e.g. get_short_epg) through to the provider. */
export async function providerApiJson(source: SourceWithUrls, params: Record<string, string>, options: FailoverOptions = {}) {
  return withFailover(source, async (base, user, pass) => getJson(apiUrl(base, user, pass, params)), options);
}

/** A category list from player_api.php: get_live_categories, get_vod_categories or get_series_categories. */
export async function getCategories(source: SourceWithUrls, action: string, options: FailoverOptions = {}) {
  return withFailover(
    source,
    async (base, user, pass) => {
      const data = await getJson(apiUrl(base, user, pass, { action }));
      if (!Array.isArray(data)) throw new Error("unexpected categories response");
      return data as XtreamCategory[];
    },
    options,
  );
}

export function getLiveCategories(source: SourceWithUrls) {
  return getCategories(source, "get_live_categories");
}

/**
 * Downloads a player_api.php list (get_live_streams, get_vod_streams, …) to `path` in full, trying the
 * mirrors in order. The download runs to completion first because pausing a live fetch for other work
 * trips an undici bug when the provider closes the connection meanwhile (the body then never ends).
 * A stalled download fails after a minute of silence rather than the full list timeout.
 */
export async function downloadProviderList(source: SourceWithUrls, params: Record<string, string>, path: string, options: FailoverOptions = {}) {
  await withFailover(source, async (base, user, pass) => {
    const res = await fetch(apiUrl(base, user, pass, params), {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const body = Readable.fromWeb(res.body as unknown as WebReadableStream);
    let idle: NodeJS.Timeout | undefined;
    const kick = () => {
      clearTimeout(idle);
      idle = setTimeout(() => body.destroy(Object.assign(new Error("stalled"), { name: "TimeoutError" })), IDLE_TIMEOUT_MS);
    };
    kick();
    body.on("data", kick);
    try {
      await pipeline(body, createWriteStream(path));
    } finally {
      clearTimeout(idle);
    }
    if ((await stat(path)).size === 0) throw new Error("provider returned an empty list");
  }, options);
}

/**
 * The items of a downloaded JSON array, one at a time, so a list of 100k+ items is never held in memory.
 * Closing the generator (break, return, error) stops the parser and the file read.
 */
export async function* listItems<T>(path: string): AsyncGenerator<T> {
  const parser = StreamArray.withParser(safeJsonOptions);
  const input = createReadStream(path);
  input.on("error", (err) => parser.destroy(err));
  input.pipe(parser);
  try {
    for await (const { value } of parser as AsyncIterable<{ key: number; value: T }>) yield value;
  } finally {
    input.destroy();
    parser.destroy();
  }
}

/**
 * Downloads get_live_streams (~57k channels / 21 MB for a big provider) and hands `use` a reader for it, which
 * calls its callback per channel. It can be read more than once (the sync counts before it writes).
 */
export async function withLiveStreams<T>(
  source: SourceWithUrls,
  use: (read: (onItem: (item: XtreamLiveStream) => Promise<void> | void) => Promise<void>) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "channels-"));
  const path = join(dir, "live.json");
  try {
    await downloadProviderList(source, { action: "get_live_streams" }, path);
    return await use(async (onItem) => {
      let count = 0;
      try {
        for await (const item of listItems<XtreamLiveStream>(path)) {
          await onItem(item);
          count++;
        }
      } catch (err) {
        const detail = redactLogin(describe(err), loginSecrets(source, decryptSecret(source.passwordEnc)));
        throw new XtreamError(count > 0 ? `Channel list was cut off after ${count} items: ${detail}` : `Channel list is not valid JSON: ${detail}`);
      }
      if (count === 0) throw new XtreamError("provider returned an empty channel list");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Downloads the provider's own XMLTV guide (xmltv.php) to `path`, trying mirrors in order. */
export async function downloadProviderXmltv(
  source: SourceWithUrls,
  path: string,
  download: (url: string, path: string, userAgent: string) => Promise<number>,
) {
  return withFailover(source, (base, user, pass) => {
    const q = new URLSearchParams({ username: user, password: pass });
    return download(`${base}/xmltv.php?${q}`, path, USER_AGENT);
  });
}

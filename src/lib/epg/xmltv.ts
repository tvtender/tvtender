// XMLTV download and streaming parse. Feeds can be 80+ MB, so they are saved to a temp file once
// and read twice (channels, then only the programmes we need) without holding them in memory.
import { createReadStream, createWriteStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { SaxesParser } from "saxes";
import { BlockedAddressError, isPublicAddress, publicOnlyLookup } from "../public-address";

const MAX_BYTES = 600 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
export const FEED_USER_AGENT = "Mozilla/5.0 (compatible; tv-tender)";

export async function downloadTo(url: string, path: string, userAgent = FEED_USER_AGENT, timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<number> {
  const res = await fetch(url, {
    headers: { "User-Agent": userAgent, Accept: "application/xml, application/gzip, */*" },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
    cache: "no-store",
  });
  return saveBody(res, path);
}

/**
 * downloadTo for a link that came from a playlist (url-tvg): it may only reach internet addresses.
 * The address is checked as it is connected to, and again on every redirect.
 */
export async function downloadPublicTo(url: string, path: string, userAgent = FEED_USER_AGENT, timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<number> {
  const signal = AbortSignal.timeout(timeoutMs);
  let current = new URL(url);
  for (let hop = 0; ; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") throw new Error("not an http(s) link");
    const host = current.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublicAddress(host)) throw new BlockedAddressError(host);
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = (current.protocol === "https:" ? httpsGet : httpGet)(
        current,
        { headers: { "User-Agent": userAgent, Accept: "application/xml, application/gzip, */*", "Accept-Encoding": "gzip" }, lookup: publicOnlyLookup, signal },
        resolve,
      );
      req.on("error", reject);
    });
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      if (hop >= 5) throw new Error("too many redirects");
      current = new URL(res.headers.location, current);
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new Error(`HTTP ${status}`);
    }
    return saveStream(res, Number(res.headers["content-length"]), path);
  }
}

async function saveBody(res: Response, path: string): Promise<number> {
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  return saveStream(Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), Number(res.headers.get("content-length")), path);
}

async function saveStream(body: Readable, declared: number, path: string): Promise<number> {
  if (declared > MAX_BYTES) {
    body.destroy();
    throw new Error("feed is too large");
  }
  let bytes = 0;
  body.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) body.destroy(new Error("feed is too large"));
  });
  await pipeline(body, createWriteStream(path));
  return bytes;
}

async function isGzip(path: string) {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(2);
    await fh.read(buf, 0, 2, 0);
    return buf[0] === 0x1f && buf[1] === 0x8b;
  } finally {
    await fh.close();
  }
}

/** Streams the (possibly gzipped) file through a SAX parser. `afterChunk` may await (batch writes). */
type Handlers = {
  open: (name: string, attrs: Record<string, string>) => void;
  text: (t: string) => void;
  close: (name: string) => void;
};

async function parseFile(path: string, h: Handlers, afterChunk?: () => Promise<void>) {
  if ((await stat(path)).size === 0) throw new Error("feed is empty");
  const gz = await isGzip(path);
  const raw = createReadStream(path);
  const input = gz ? raw.pipe(createGunzip()) : raw;
  const parser = new SaxesParser();
  let errors = 0;
  let firstError = "";
  parser.on("error", (e) => {
    // XMLTV in the wild has stray HTML entities and bad characters. Keep going.
    if (!errors++) firstError = e.message;
  });
  let sawRoot = false;
  // saxes keeps one handler per event, so all three are registered here.
  parser.on("opentag", (t) => {
    if (t.name === "tv") sawRoot = true;
    h.open(t.name, t.attributes as Record<string, string>);
  });
  parser.on("text", h.text);
  parser.on("closetag", (t) => h.close(t.name));
  const decoder = new TextDecoder("utf-8");
  for await (const chunk of input) {
    parser.write(decoder.decode(chunk as Buffer, { stream: true }));
    if (afterChunk) await afterChunk();
  }
  parser.write(decoder.decode());
  parser.close();
  if (!sawRoot) throw new Error(`not an XMLTV file${firstError ? ` (${firstError.slice(0, 120)})` : ""}`);
}

export type XmltvChannel = { id: string; name: string; icon: string | null };

/**
 * The feed's channels that have programmes ending after now. Many feeds (notably providers'
 * xmltv.php) list thousands of channels with no data; matching to those would hide real guides.
 */
export async function readChannels(path: string): Promise<{ channels: XmltvChannel[]; until: Date | null }> {
  const out: XmltvChannel[] = [];
  const live = new Set<string>();
  const now = Date.now();
  let until = 0;
  let cur: XmltvChannel | null = null;
  let inName = false;
  let text = "";
  await parseFile(path, {
    open: (name, attrs) => {
      if (name === "programme") {
        const ch = String(attrs.channel ?? "");
        const stop = parseXmltvTime(String(attrs.stop ?? ""))?.getTime() ?? 0;
        if (stop > until && !PLACEHOLDER_ID.test(ch)) until = stop;
        if (ch && !live.has(ch) && stop > now) live.add(own(ch));
      } else if (name === "channel") {
        const id = String(attrs.id ?? "").trim();
        cur = id ? { id: own(id.slice(0, 300)), name: "", icon: null } : null;
      } else if (cur && name === "display-name" && !cur.name) {
        inName = true;
        text = "";
      } else if (cur && name === "icon" && !cur.icon) {
        const src = String(attrs.src ?? "");
        if (/^https?:\/\//.test(src)) cur.icon = own(src.slice(0, 1000));
      }
    },
    text: (t) => {
      if (inName) text += t;
    },
    close: (name) => {
      if (name === "display-name" && inName) {
        inName = false;
        if (cur) cur.name = own(text.trim().slice(0, 300));
      } else if (name === "channel" && cur) {
        if (!cur.name) cur.name = cur.id;
        out.push(cur);
        cur = null;
      }
    },
  });
  // Placeholder channels ("dummy-123", as some providers' guides have) only repeat a title all day.
  return { channels: out.filter((c) => live.has(c.id) && !PLACEHOLDER_ID.test(c.id)), until: until ? new Date(until) : null };
}

const PLACEHOLDER_ID = /^dummy[-_.]/i;

/** Programme flags: the feed says it's a rerun, a first airing, or live. */
export const PREVIOUSLY_SHOWN = 1;
export const PREMIERE = 2; // <premiere/> or <new/>
export const LIVE = 4;

export type XmltvProgramme = {
  channel: string;
  start: Date;
  stop: Date;
  title: string;
  description: string | null;
  subTitle: string | null;
  /** The feed's categories, joined with " | " ("Sports | Hockey"). */
  category: string | null;
  flags: number;
};

/** "20261126060000 +0000" → Date. */
export function parseXmltvTime(s: string | undefined): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-])?(\d{2})?(\d{2})?/.exec(s?.trim() ?? "");
  if (!m) return null;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const offset = m[7] ? (m[7] === "-" ? -1 : 1) * (+(m[8] ?? 0) * 60 + +(m[9] ?? 0)) : 0;
  const t = utc - offset * 60_000;
  return Number.isFinite(t) ? new Date(t) : null;
}

/**
 * Programmes for `wanted` channel ids (exact xmltv ids) that overlap [from, to).
 * `onBatch` is awaited between chunks so the database write keeps pace with the parse.
 */
export async function readProgrammes(
  path: string,
  wanted: Set<string>,
  from: Date,
  to: Date,
  onBatch: (rows: XmltvProgramme[]) => Promise<void>,
  batchSize = 2000,
): Promise<number> {
  let rows: XmltvProgramme[] = [];
  let total = 0;
  let cur: XmltvProgramme | null = null;
  let field: "title" | "desc" | "sub-title" | "category" | "date" | null = null;
  let cats: string[] = [];
  let text = "";

  await parseFile(
    path,
    {
      open: (name, attrs) => {
        if (name === "programme") {
          const channel = String(attrs.channel ?? "");
          if (!wanted.has(channel)) return;
          const start = parseXmltvTime(String(attrs.start ?? ""));
          const stop = parseXmltvTime(String(attrs.stop ?? ""));
          if (!start || !stop || stop <= from || start >= to || stop <= start) return;
          cur = { channel: own(channel), start, stop, title: "", description: null, subTitle: null, category: null, flags: 0 };
          cats = [];
        } else if (cur && (name === "title" || name === "desc" || name === "sub-title" || name === "category" || name === "date")) {
          const f = name;
          if ((f === "title" && cur.title) || (f === "desc" && cur.description) || (f === "sub-title" && cur.subTitle)) return;
          field = f;
          text = "";
        } else if (cur && name === "previously-shown") cur.flags |= PREVIOUSLY_SHOWN;
        else if (cur && (name === "premiere" || name === "new")) cur.flags |= PREMIERE;
        else if (cur && name === "live") cur.flags |= LIVE;
      },
      text: (t) => {
        if (field) text += t;
      },
      close: (name) => {
        if (field && name === field) {
          if (cur) {
            const v = text.trim().replace(/\s+/g, " ");
            if (field === "title") cur.title = own(v.slice(0, 300));
            else if (field === "desc") cur.description = v ? own(v.slice(0, 600)) : null;
            else if (field === "sub-title") cur.subTitle = v ? own(v.slice(0, 300)) : null;
            // Made in an earlier year than it airs: a rerun, even when the feed doesn't say so.
            else if (field === "date") {
              const y = /^(\d{4})/.exec(v);
              if (y && +y[1] < cur.start.getUTCFullYear()) cur.flags |= PREVIOUSLY_SHOWN;
            } else if (v && cats.length < 6 && !cats.includes(v)) cats.push(v.slice(0, 40));
          }
          field = null;
        } else if (name === "programme" && cur) {
          if (cats.length) cur.category = own(cats.join(" | "));
          if (cur.title) rows.push(cur);
          cur = null;
        }
      },
    },
    async () => {
      if (rows.length >= batchSize) {
        const b = rows;
        rows = [];
        total += b.length;
        await onBatch(b);
      }
    },
  );
  if (rows.length) {
    total += rows.length;
    await onBatch(rows);
  }
  return total;
}

/**
 * A fresh copy of a string from the parser. Attribute values and text are slices of the decoded
 * chunk they came from, so keeping one (in a Set, a row) keeps the whole chunk alive: on a 200 MB
 * feed that is ~170 MB of dead text. Copying keeps only the characters.
 */
function own(s: string): string {
  return Buffer.from(s, "utf8").toString("utf8");
}

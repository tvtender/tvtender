// The public demo's front door. It stands between visitors and an ordinary, unchanged TV Tender: it signs every visitor
// in as the demo's admin (the sign-in never leaves this process), lets through only the pages and changes in rules.mjs,
// and puts everything back within the hour. See README.md.
import { createHmac, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { logoSvg, startProvider } from "./provider.mjs";
import { checkAction, HEAVY, makeRules, READ_ONLY } from "./rules.mjs";
import { copyBuild, keepAlive, restore, seed, takeCopy } from "./seed.mjs";

const need = (k) => process.env[k] || (console.error(`[demo] ${k} is not set`), process.exit(1));
const SITE = new URL(need("PUBLIC_URL")).origin;
const APP = new URL(process.env.APP_URL || "http://app:3000");
const APP_DIR = process.env.APP_DIR || "/app";
const PORT = Number(process.env.DEMO_PORT) || 3200;
const PROVIDER_PORT = Number(process.env.PROVIDER_PORT) || 2095;
const SECRET = need("APP_SECRET");
/** The header the proxy in front puts the visitor's address in. Without one, everybody shares one allowance. */
const IP_HEADER = (process.env.IP_HEADER || "x-real-ip").toLowerCase();
const MAX_AGE = (Number(process.env.RESET_MINUTES) || 60) * 60e3; // everything goes back this long after the last reset,
const IDLE = 10 * 60e3; //    or this long after the last change
const MAX_BODY = 256 * 1024;

const log = (...a) => console.log("[demo]", ...a);
const { PrismaClient } = createRequire(join(APP_DIR, "package.json"))("@prisma/client");
const db = new PrismaClient();
const build = readFileSync(join(APP_DIR, ".next/BUILD_ID"), "utf8").trim();
const actions = JSON.parse(readFileSync(join(APP_DIR, ".next/server/server-reference-manifest.json"), "utf8")).node;
const nameOf = new Map(Object.entries(actions).map(([id, a]) => [id, a.exportedName]));
const idOf = (name) => {
  const ids = [...nameOf].filter(([, n]) => n === name).map(([id]) => id);
  if (ids.length !== 1) throw new Error(`the app has ${ids.length} actions called ${name}`);
  return ids[0];
};

const token = createHmac("sha256", SECRET).update("demo session").digest("base64url");
const tokenHash = createHash("sha256").update(token).digest("hex");
const COOKIE = `iptv_session=${token}`;
const bar = readFileSync(new URL("./bar.js", import.meta.url));
const barTag = `<script src="/_demo/bar.js?v=${createHash("sha256").update(bar).digest("hex").slice(0, 10)}" async></script>`;

const agent = new http.Agent({ keepAlive: true, maxSockets: 40 });
/** Sends one request to the app, signed in, with nothing of the visitor's own except what is passed here. */
function toApp(method, path, headers, body) {
  return new Promise((ok, fail) => {
    const req = http.request(
      { agent, host: APP.hostname, port: APP.port || 80, method, path, headers: { ...headers, host: new URL(SITE).host, "x-forwarded-proto": new URL(SITE).protocol.slice(0, -1), "x-real-ip": "192.0.2.1", "user-agent": "TV Tender demo", cookie: COOKIE, ...(body && { "content-length": body.length }) } },
      ok,
    );
    req.setTimeout(60_000, () => req.destroy(new Error("the app took too long")));
    req.on("error", fail);
    req.end(body);
  });
}

/** Runs an action of the app the way its own pages do (used to fill the demo). */
async function act(name, fields) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(`_1_${k}`, v);
  form.append("0", '["$K1"]');
  const r = new Response(form);
  const res = await toApp("POST", "/admin", { "next-action": idOf(name), origin: SITE, accept: "text/x-component", "content-type": r.headers.get("content-type") }, Buffer.from(await r.arrayBuffer()));
  res.resume();
  if (res.statusCode >= 400) throw new Error(`${name} answered ${res.statusCode}`);
}

// ---------- Getting ready, and putting everything back ----------

let rules;
let ready = false;
let resetAt = 0;
let changedAt = 0;
/** Requests wait for a reset that is under way, so nobody sees half of it. */
let resetting = null;
let working = 0;

async function learnNames() {
  const cats = await db.$queryRawUnsafe(`SELECT DISTINCT name FROM demo_copy."Category"`);
  const guides = await db.$queryRawUnsafe(`SELECT "epgSourceId" || '|' || "xmltvId" AS v FROM demo_copy."EpgChannel"`);
  const categories = new Set(cats.map((c) => c.name));
  rules = makeRules({ categories, groups: new Set([...categories].map((n) => (n.includes("|") ? n.split("|")[0].trim() : "Other"))), guides: new Set(guides.map((g) => g.v)) });
}

function reset(why) {
  resetting ??= (async () => {
    for (let i = 0; working > 0 && i < 100; i++) await new Promise((r) => setTimeout(r, 100));
    const t = Date.now();
    await restore(db);
    resetAt = Date.now();
    changedAt = 0;
    log(`reset (${why}) in ${resetAt - t} ms`);
  })()
    .catch((e) => log("reset failed:", e.message))
    .finally(() => (resetting = null));
  return resetting;
}

async function prepare() {
  await startProvider(PROVIDER_PORT, SITE);
  for (const name of Object.keys({ ...makeRules({ categories: new Set(), groups: new Set(), guides: new Set() }).forms })) idOf(name); // a renamed action shows now, not later
  for (let i = 0; ; i++) {
    const up = await toApp("GET", "/api/health", {}).then((r) => (r.resume(), r.statusCode === 200), () => false);
    if (up) break;
    if (i > 180) throw new Error("the app didn't start");
    await new Promise((r) => setTimeout(r, 1000));
  }
  if ((await copyBuild(db)) !== build) {
    log("filling the demo (a minute or two)");
    await seed({ db, secret: SECRET, tokenHash, act, log });
    await takeCopy(db, build);
  }
  await learnNames();
  await reset("start");
  ready = true;
  setInterval(() => {
    const now = Date.now();
    if (now - resetAt > MAX_AGE) return void reset("every hour");
    if (changedAt && now - changedAt > IDLE) return void reset("nobody changed anything for a while");
    if (!resetting) keepAlive(db).catch((e) => log("keep alive:", e.message));
  }, 60e3);
  log(`ready on :${PORT} for ${SITE}`);
}

// ---------- Visitors ----------

const used = new Map();
setInterval(() => used.clear(), 60e3);
/** Per visitor and minute. */
function allowed(ip, kind, max) {
  const k = `${kind} ${ip}`;
  const n = (used.get(k) ?? 0) + 1;
  used.set(k, n);
  return n <= max;
}
const lastRun = new Map();

const PAGES = [/^\/admin(\/[\w-]+)*\/?$/, /^\/tv\/[\w-]{20,40}$/];
const FILES = [/^\/_next\/(static|image)\b/, /^\/(icon\.svg|favicon\.ico)$/];
const PASS_ON = ["accept", "accept-language", "rsc", "next-url", "next-router-prefetch", "next-router-state-tree", "next-router-segment-prefetch", "if-none-match", "range"];
const DROP = new Set(["set-cookie", "connection", "keep-alive", "transfer-encoding", "x-action-revalidated-by"]);

function answer(res, status, headers, body = "") {
  res.writeHead(status, { "x-robots-tag": "noindex", "cache-control": "no-store", ...headers });
  res.end(body);
}

/** Refuses a change: the page reloads as it was, and bar.js shows the note. */
function refuse(req, res, note) {
  let to = "/admin";
  try {
    const from = new URL(req.headers.referer ?? "");
    if (from.origin === SITE && PAGES.some((p) => p.test(from.pathname))) to = from.pathname;
  } catch {}
  // A page's script reads x-action-redirect itself; with a Location too, the browser would follow that first and hide it.
  const where = req.headers["next-action"] ? { "x-action-redirect": `${to};replace` } : { location: to };
  answer(res, 303, { ...where, "x-demo-note": encodeURIComponent(note), "content-type": "text/plain" });
}

function readBody(req) {
  return new Promise((ok, fail) => {
    const parts = [];
    let size = 0;
    req.on("data", (d) => ((size += d.length) > MAX_BODY ? (fail(new Error("too big")), req.destroy()) : parts.push(d)));
    req.on("end", () => ok(Buffer.concat(parts)));
    req.on("error", fail);
  });
}

function passBack(from, res) {
  const headers = { "x-robots-tag": "noindex" };
  for (const [k, v] of Object.entries(from.headers)) if (!DROP.has(k)) headers[k] = v;
  if (!/^text\/html/.test(headers["content-type"] ?? "")) {
    res.writeHead(from.statusCode, headers);
    return from.pipe(res);
  }
  delete headers["content-length"];
  delete headers.etag;
  headers["cache-control"] = "no-store";
  res.writeHead(from.statusCode, headers);
  // The bar's script goes at the start of <head>, which arrives first.
  let start = "";
  let done = false;
  from.setEncoding("utf8");
  from.on("data", (d) => {
    if (done) return void res.write(d);
    start += d;
    const at = start.indexOf("<head>");
    if (at < 0 && start.length < 65536) return;
    done = true;
    res.write(at < 0 ? start : start.slice(0, at + 6) + barTag + start.slice(at + 6));
  });
  from.on("end", () => res.end(done ? "" : start));
  from.on("error", () => res.destroy());
}

async function handle(req, res) {
  const url = new URL(req.url, SITE);
  const path = url.pathname;
  const ip = String(req.headers[IP_HEADER] ?? "all").slice(0, 64);

  if (path === "/_demo/health") return answer(res, ready ? 200 : 503, { "content-type": "text/plain" }, ready ? "ok" : "starting");
  if (path === "/robots.txt") return answer(res, 200, { "content-type": "text/plain" }, "User-agent: *\nDisallow: /\n");
  if (path === "/_demo/bar.js") return answer(res, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=86400" }, bar);
  if (path.startsWith("/_demo/logo/")) {
    const svg = logoSvg(path.slice(12));
    return svg ? answer(res, 200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" }, svg) : answer(res, 404, {});
  }
  if (!ready) return answer(res, 503, { "content-type": "text/html; charset=utf-8", "retry-after": "20" }, `<!doctype html><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="10"><title>TV Tender demo</title><body style="font:16px/1.5 system-ui;background:#111113;color:#fafafa;padding:48px 24px"><p>The demo is starting. This page opens it in a moment.</p>`);

  const headers = Object.fromEntries(PASS_ON.filter((h) => req.headers[h]).map((h) => [h, req.headers[h]]));

  if (req.method === "GET" || req.method === "HEAD") {
    if (FILES.some((f) => f.test(path))) return passBack(await toApp(req.method, path + url.search, headers), res);
    // The app loads linked pages ahead: many small requests that nobody clicked for.
    const ahead = !!req.headers["next-router-prefetch"];
    if (!allowed(ip, ahead ? "ahead" : "page", ahead ? 1200 : 240)) return answer(res, 429, { "content-type": "text/plain" }, "Too many pages at once. Try again in a minute.");
    if (path === "/") return answer(res, 302, { location: "/admin" });
    if (!PAGES.some((p) => p.test(path))) return answer(res, 302, { location: "/admin?demo-off" });
    await resetting;
    return passBack(await toApp(req.method, path + url.search, headers), res);
  }

  const name = nameOf.get(req.headers["next-action"]);
  if (req.method !== "POST" || !name || !path.startsWith("/admin") || !PAGES.some((p) => p.test(path))) return req.resume(), refuse(req, res, "That's switched off in the demo.");
  if (req.headers.origin !== SITE) return req.resume(), answer(res, 403, {});
  if (!allowed(ip, "change", 60)) return req.resume(), refuse(req, res, "That's a lot of changes at once. Try again in a minute.");
  const body = await readBody(req);
  const ok = await checkAction(rules, name, req.headers["content-type"] ?? "", body);
  if (!ok) {
    log("refused", name);
    return refuse(req, res, "That's switched off in the demo. It works on your own TV Tender.");
  }
  if (HEAVY.has(name)) {
    if (Date.now() - (lastRun.get(name) ?? 0) < 4000) return refuse(req, res, "Someone else just did that. Try again in a few seconds.");
    lastRun.set(name, Date.now());
  }
  await resetting;
  working++;
  try {
    const out = await toApp("POST", path + url.search, { ...headers, origin: SITE, "next-action": req.headers["next-action"], "content-type": ok.type }, ok.body);
    if (!READ_ONLY.has(name)) changedAt = Date.now();
    passBack(out, res);
  } finally {
    working--;
  }
}

http
  .createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(req.method, "failed:", e.message);
      if (!res.headersSent) answer(res, 502, { "content-type": "text/plain" }, "The demo didn't answer. Try again in a moment.");
      else res.destroy();
    });
  })
  .listen(PORT);

prepare().catch((e) => {
  log("could not start:", e.stack);
  process.exit(1);
});
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));

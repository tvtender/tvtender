// Makes the click-through tour on the website (site/tour): saved copies of the demo's pages, so it needs no server.
//
//   node demo/local.mjs     the demo, in another window (freshly started: a run leaves changes behind)
//   node demo/tour.mjs      saves every page to site/tour
//   node demo/tour-test.mjs clicks through the result
//
// Pages are saved as a browser shows them, plus the pages some buttons lead to (Check now, Test connection, …).
// tour/tour.js runs the menus and marks what a saved page can't do. The channel list and the country picker are
// the app's own components, bundled by esbuild (npm install --no-save esbuild, or ESBUILD=path to its main.js).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const { chromium } = await import(pathToFileURL(here("../e2e/node_modules/playwright/index.mjs")).href);
const esbuild = createRequire(import.meta.url)(process.env.ESBUILD || "esbuild");
const { encode } = await import(pathToFileURL(here("../node_modules/uqr/dist/index.mjs")).href);
const DEMO = process.env.DEMO_URL || "http://localhost:3200";
const SITE = "https://tvtender.app/tour/";
const OUT = here("../site/tour/");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(`${OUT}logo`, { recursive: true });

const slug = (s) => s.toLowerCase().replace(/'s subscription| subscription| provider/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const browser = await chromium.launch({ channel: process.env.BROWSER || "msedge" });
const p = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "en-US", timezoneId: "America/New_York" })).newPage();
const go = (u) => p.goto(DEMO + u, { waitUntil: "networkidle" });

// ---------- Which page becomes which file ----------
const files = new Map([["/admin", "index"], ["/admin/users", "people"], ["/admin/sources", "playlists"], ["/admin/guides", "guide"], ["/admin/alerts", "alerts"],
  ["/admin/settings", "settings"], ["/admin/settings/network", "settings-network"], ["/admin/help", "help"], ["/admin/sports", "sports"],
  ["/admin/sources/scan", "check-links"], ["/admin/sources?add=1", "playlists-add"]]);
await go("/admin/sources");
const playlists = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('main a[href^="/admin/sources/"]')].map((a) => [a.getAttribute("href"), a.textContent.trim()]).filter(([h, t]) => /^\/admin\/sources\/c[a-z0-9]{20,}$/.test(h) && t && t !== "Open")));
for (const [u, name] of Object.entries(playlists)) {
  const f = `playlist-${slug(name)}`;
  files.set(u, f);
  for (const t of ["players", "categories", "vod", "guide", "logos", "settings"]) files.set(`${u}/${t}`, `${f}-${t}`);
  files.set(`${u}/guide/bulk`, `${f}-guide-bulk`);
  if (/Mom/.test(name)) files.set(`${u}/vod?kind=series`, `${f}-vod-series`);
  if (/New|Mom/.test(name)) for (const s of ["matched", "manual", "all"]) files.set(`${u}/guide?show=${s}`, `${f}-guide-${s}`);
}
await go("/admin/users");
const tvs = await p.evaluate(() => [...document.querySelectorAll(".player-row")].map((r) => [r.querySelector(".row-name")?.textContent, r.querySelector(".player-channels")?.getAttribute("href")]).filter((x) => x[1]));
for (const [name, u] of tvs) files.set(u, `channels-${slug(name)}`);

// Movies on for Mom, so that page has something to show.
await go(Object.keys(playlists).find((u) => /Mom/.test(playlists[u])));
await p.getByRole("button", { name: "Turn on", exact: true }).first().click();
await p.getByText("Choose movies and series").first().waitFor();

/** The file (and #place) for an address in the app; null when it isn't in the tour. */
const target = (href) => {
  const [path, hash] = href.split("#");
  const [bare, query = ""] = path.split("?");
  const f = files.get(path) ?? files.get(bare);
  // Another view of a page that is saved (a filter, page 2) would look as if nothing happened. These open the page itself.
  if (!f || (query && !files.has(path) && !/^(tv|feed|kind|ok|add|show=missing$)/.test(query))) return null;
  return `${f}.html${hash ? `#${hash}` : ""}`;
};

// ---------- Saving a page ----------
const logos = new Set();
const saved = new Map();
/** Reads a component's props from the running page. */
const props = (selector, key) => p.evaluate(([selector, key]) => {
  const el = document.querySelector(selector);
  if (!el) return null;
  let f = el[Object.keys(el).find((k) => k.startsWith("__reactFiber"))];
  while (f && !(typeof f.type === "function" && f.memoizedProps && key in f.memoizedProps)) f = f.return;
  return f ? JSON.parse(JSON.stringify(f.memoizedProps)) : null;
}, [selector, key]);

async function save(file, { url } = {}) {
  await p.waitForLoadState("networkidle");
  const channels = await props(".cl", "initialItems");
  const groups = await props(".group-grid", "groups");
  const { html, links } = await p.evaluate(({ url, channels, groups }) => {
    const d = document.documentElement.cloneNode(true);
    const $ = (s) => [...d.querySelectorAll(s)];
    // What people typed or picked is a property, not in the saved text.
    $("script, link, template, next-route-announcer, #demo-bar, #demo-note, .warn-text, meta, input[name^='$ACTION'], style").forEach((e) => e.remove());
    $("form").forEach((f) => ["action", "method", "enctype"].forEach((a) => f.removeAttribute(a)));
    $("img").filter((i) => /^https?:/.test(i.getAttribute("src")) && !i.getAttribute("src").includes("/_demo/")).forEach((i) => i.remove()); // team logos come from elsewhere
    $("[srcset]").forEach((e) => e.removeAttribute("srcset"));
    const wrap = (el, name, data) => {
      const box = document.createElement("div");
      box.dataset.island = name;
      const json = document.createElement("script");
      json.type = "application/json";
      json.textContent = JSON.stringify(data).replace(/</g, "\\u003c");
      el.replaceWith(box);
      box.after(json);
      box.append(el);
    };
    if (channels) wrap(d.querySelector(".cl"), "channels", channels);
    if (groups) wrap(d.querySelector(".group-grid").closest("form"), "groups", groups);
    const w = document.createTreeWalker(d, NodeFilter.SHOW_COMMENT), comments = [];
    while (w.nextNode()) comments.push(w.currentNode);
    comments.forEach((c) => c.remove());
    d.dataset.page = url;
    return { html: d.outerHTML, links: [...new Set($("a[href]").map((a) => a.getAttribute("href")))] };
  }, { url: url ?? new URL(p.url()).pathname, channels, groups });
  saved.set(file, { html, links });
  process.stdout.write(`${file} `);
}
/** Clicks, waits for the answer, saves what shows. The demo makes busy buttons wait between uses: then it tries again. */
const after = async (file, click, seen) => {
  for (let i = 0; ; i++) {
    await click();
    const ok = await Promise.race([seen().then(() => true), p.locator("#demo-note:not(:empty)").waitFor({ timeout: 90_000 }).then(() => false, () => new Promise(() => {}))]).catch((e) => { if (i > 5) throw e; return false; });
    if (ok) break;
    if (i > 5) throw new Error(`${file}: refused`);
    await p.waitForTimeout(12_000);
  }
  await p.waitForTimeout(400);
  await save(file);
};
const row = (tv) => p.locator(".player-row", { has: p.locator(".row-name", { hasText: new RegExp(`^${tv}$`) }) }).last();

// ---------- Every page ----------
for (const [u, f] of files) { await go(u); if (new URL(p.url()).pathname !== u.split("?")[0]) { files.delete(u); console.log(`\n(${u} isn't there)`); continue; } await save(f, { url: u }); }

// ---------- What the buttons lead to ----------
for (const [u, f] of [["/admin", "index"], ["/admin/alerts", "alerts"]]) {
  await go(u);
  await after(`${f}-checked`, () => p.getByRole("button", { name: /Check now/ }).click(), () => p.getByText("Checked just now").waitFor());
}
for (const u of Object.keys(playlists)) {
  const f = files.get(u);
  await go(u);
  await after(`${f}-tested`, () => p.getByRole("button", { name: "Test connection" }).click(), () => p.getByText("Connection OK").waitFor());
  await go(u);
  await after(`${f}-synced`, () => p.getByRole("button", { name: "Sync channels now" }).click(), () => p.waitForURL(/[?&](ok|n)=/, { timeout: 60_000 }));
}
const setups = {};
const APPS = ["tvtender", "tivimate", "smarters", "other"];
for (const [tv] of tvs) {
  await go("/admin/users");
  await after(`people-link-${slug(tv)}`, () => row(tv).getByRole("button", { name: "Create setup link" }).click(), () => p.locator(".setup-link input").first().waitFor());
  const made = p.url();
  const link = new URL(await p.locator(".setup-link input").first().inputValue()).pathname;
  setups[link] = `setup-${slug(tv)}`;
  files.set(link, setups[link]);
  for (const a of APPS) files.set(`${link}?app=${a}`, `${setups[link]}-${a}`);
  for (const [q, s] of [["", ""], ...APPS.map((a) => [`?app=${a}`, `-${a}`])]) { await go(link + q); await save(`${setups[link]}${s}`); }
  await p.goto(made, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: "Cancel link" }).first().click();
  await p.locator(".setup-link").first().waitFor({ state: "detached" });
}
await go("/admin/users");
await after("people-moved", () => row("Den").locator("select").first().selectOption({ label: "New provider" }), () => p.getByText(/Playlist changed/).waitFor());

// Channels to search in, for the channel lists: the same line-up on every playlist of this size.
const mom = Object.keys(playlists).find((u) => /Mom/.test(playlists[u]));
await go(tvs.find(([n]) => n === "Living room")[1]);
const momList = (await props(".cl", "initialItems")).initialItems.map((i) => i.name);
const pool = [];
const cats = await p.locator('select[aria-label="Playlist category"] option').evaluateAll((o) => o.map((x) => [x.value, x.textContent.replace(/ \(\d+\)$/, "")]).filter((x) => x[0]));
for (const [value, category] of cats) {
  await p.getByLabel("Playlist category").selectOption(value);
  await p.waitForTimeout(500);
  await p.locator('.cl-results[aria-busy="false"]').waitFor({ state: "attached" });
  for (const c of await p.locator(".cl-results li").evaluateAll((l) => l.map((x) => ({ name: x.querySelector(".cl-name").firstChild.textContent, logo: x.querySelector("img")?.getAttribute("src") ?? null })))) pool.push({ ...c, category });
}
// The look of a hidden category, to switch rows with.
await go(`${mom}/categories`);
await p.getByRole("button", { name: "Hide", exact: true }).first().click();
const visiblePill = await p.locator(".cat-rows .as-pill", { hasText: "Visible" }).first().evaluate((e) => e.outerHTML);
const hiddenPill = await p.locator(".cat-rows tr", { has: p.getByRole("button", { name: "Show", exact: true }) }).first().locator(".as-pill").evaluate((e) => e.outerHTML);
await p.getByRole("button", { name: "Show", exact: true }).first().click();

// ---------- Style, font and scripts ----------
await go("/admin");
let css = "";
for (const h of await p.locator('link[rel="stylesheet"]').evaluateAll((l) => l.map((x) => x.getAttribute("href")))) css += await (await fetch(DEMO + h)).text();
for (const [, u] of css.matchAll(/url\("?([^")]+\.woff2)"?\)/g)) {
  const name = u.split("/").pop();
  writeFileSync(OUT + name, Buffer.from(await (await fetch(new URL(u, `${DEMO}/_next/static/css/`))).arrayBuffer()));
  css = css.replaceAll(u, name);
}
writeFileSync(`${OUT}tour.css`, css + readFileSync(here("tour/tour.css"), "utf8"));
writeFileSync(`${OUT}tour.js`, readFileSync(here("tour/tour.js"), "utf8").replace("/*HIDDEN*/", JSON.stringify(hiddenPill).slice(1, -1)).replace("/*VISIBLE*/", JSON.stringify(visiblePill).slice(1, -1)));
const actions = here("tour/actions.ts"), link = here("tour/link.tsx");
await esbuild.build({
  entryPoints: [here("tour/islands.tsx")], outfile: `${OUT}islands.js`, bundle: true, minify: true, format: "iife", jsx: "automatic", target: "es2020", legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' }, tsconfig: here("../tsconfig.json"), nodePaths: [here("../node_modules")],
  plugins: [{ name: "tour", setup(b) {
    b.onResolve({ filter: /channels\/actions$/ }, () => ({ path: actions }));
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: link }));
    b.onResolve({ filter: /^tour:channels$/ }, () => ({ path: "channels", namespace: "tour" }));
    b.onLoad({ filter: /.*/, namespace: "tour" }, () => ({ contents: JSON.stringify({ channels: pool.map((c) => ({ ...c, logo: logo(c.logo) })), mom: momList }), loader: "json" }));
  } }],
});
function logo(src) {
  if (!src) return null;
  const name = src.split("/").pop();
  logos.add(name);
  return `logo/${name}`;
}

// ---------- Writing the files ----------
const attr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const today = new Date().toISOString().slice(0, 10);
for (const [file, { html, links }] of saved) {
  let h = html;
  for (const l of links) {
    if (!l.startsWith("/")) continue;
    const t = target(l);
    h = h.replaceAll(`href="${attr(l)}"`, t ? `href="${t === "index.html" ? "./" : t.replace(/^index\.html/, "./")}"` : 'href="#" data-off');
  }
  h = h.replace(/https?:\/\/localhost:\d+\/_demo\/logo\/([\w-]+\.svg)/g, (_, n) => logo(n));
  for (const [link, f] of Object.entries(setups)) if (h.includes(DEMO + link)) {
    h = h.replaceAll(DEMO + link, `${SITE}${f}.html`);
    // The square code opens the tour's own copy, so a phone can try it.
    const { data } = encode(`${SITE}${f}.html`, { ecc: "M", border: 2 });
    const d = data.flatMap((r, y) => r.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("");
    h = h.replace(/(<svg class="qr"[^>]*viewBox=")[^"]*("[^>]*>)[\s\S]*?<\/svg>/, (_, a, b) => `${a}0 0 ${data.length} ${data.length}${b}<rect width="${data.length}" height="${data.length}" fill="#fff"></rect><path d="${d}" fill="#111"></path></svg>`);
  }
  h = h.replaceAll(DEMO, "https://tv.example.com").replaceAll(new URL(DEMO).host, "tv.example.com");
  const islands = h.includes("data-island=");
  // form-action: whatever is typed into a form stays on the page, even when tour.js did not load.
  h = h.replace(/<head>[\s\S]*?<\/head>/, (head) => `<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="form-action 'none'; base-uri 'none'; object-src 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="theme-color" content="#101012">${head.match(/<title>[\s\S]*?<\/title>/)?.[0] ?? "<title>TV Tender</title>"}<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="tour.css"><script src="tour.js" defer></script>${islands ? '<script src="islands.js" defer></script>' : ""}</head>`);
  h = h.replace(/<html/, `<html data-saved="${today}"`);
  writeFileSync(`${OUT}${file}.html`, `<!doctype html>\n${h}\n`);
}
for (const n of logos) writeFileSync(`${OUT}logo/${n}`, Buffer.from(await (await fetch(`${DEMO}/_demo/logo/${n}`)).arrayBuffer()));
await browser.close();
console.log(`\n${saved.size} pages, ${logos.size} logos, ${pool.length} channels`);

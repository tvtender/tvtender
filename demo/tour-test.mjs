// Clicks through the saved tour (site/tour) under the website's own rules: node demo/tour-test.mjs [--serve]
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const SITE = here("../site"), TYPES = { html: "text/html; charset=utf-8", css: "text/css", js: "text/javascript", svg: "image/svg+xml", woff2: "font/woff2" };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' https://challenges.cloudflare.com https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'";
const server = createServer((req, res) => {
  let f = SITE + decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (existsSync(f) && statSync(f).isDirectory()) f += "/index.html";
  if (f.includes("..") || !existsSync(f)) return res.writeHead(404).end("not there");
  res.writeHead(200, { "content-type": TYPES[f.split(".").pop()] ?? "application/octet-stream", "content-security-policy": CSP, "x-content-type-options": "nosniff" }).end(readFileSync(f));
}).listen(3201, "127.0.0.1");
const URL_ = "http://127.0.0.1:3201/tour/";
if (process.argv.includes("--serve")) console.log(URL_);
else {
  const { chromium } = await import(pathToFileURL(here("../e2e/node_modules/playwright/index.mjs")).href);
  const SHOTS = process.env.SHOTS;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  let failed = 0;
  const step = async (what, f) => { try { if ((await f()) === false) throw new Error("no"); console.log(`ok   ${what}`); } catch (e) { failed++; console.log(`FAIL ${what} ${e.message.split("\n").slice(0, 3).join(" | ")}`); } };
  const browser = await chromium.launch({ channel: process.env.BROWSER || "msedge" });
  const cx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const p = await cx.newPage();
  const problems = [];
  p.on("pageerror", (e) => problems.push(`${p.url()} ${e.message}`));
  p.on("console", (m) => m.type() === "error" && problems.push(`${p.url()} ${m.text()}`));
  p.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  p.on("request", (r) => !r.url().startsWith("http://127.0.0.1:3201/") && !r.url().startsWith("data:") && problems.push(`outside: ${r.url()}`));
  const go = (f) => p.goto(URL_ + f, { waitUntil: "networkidle" });
  const shot = (n, o = {}) => SHOTS && p.screenshot({ path: `${SHOTS}/${n}.png`, ...o });
  const note = (t) => p.locator("#tour-note", { hasText: t }).waitFor({ timeout: 4000 });
  const tv = (n) => p.locator(".player-row", { has: p.locator(".row-name", { hasText: new RegExp(`^${n}$`) }) }).last();
  const at = (f) => p.waitForURL((u) => u.pathname === `/tour/${f}`, { timeout: 5000 });

  const pages = readdirSync(here("../site/tour")).filter((f) => f.endsWith(".html"));
  await step(`all ${pages.length} pages open, and every link leads somewhere`, async () => {
    const bad = [];
    for (const f of pages) {
      await go(f);
      for (const h of await p.evaluate(() => [...document.querySelectorAll("a[href]:not([download])")].map((a) => a.getAttribute("href")))) {
        if (/^https?:|^#|^\/#|^\.\/$|^\.\/#/.test(h)) continue;
        if (!pages.includes(h.split("#")[0])) bad.push(`${f} → ${h}`);
      }
      if (await p.evaluate(() => /undefined|localhost|\[object/.test(document.body.innerText))) bad.push(`${f} odd text`);
    }
    if (bad.length) throw new Error([...new Set(bad)].slice(0, 8).join(", "));
  });
  await step("home, alerts, check now", async () => { await go(""); await p.getByRole("heading", { name: "Home" }).waitFor(); await shot("home"); await p.getByRole("button", { name: /Check now/ }).click(); await at("index-checked.html"); await p.getByText("Checked just now").waitFor(); await p.locator(".sidebar a", { hasText: "Alerts" }).click(); await at("alerts.html"); await p.getByRole("button", { name: /Check now/ }).click(); await at("alerts-checked.html"); });
  await step("people: account, new player, show login, menu", async () => {
    await go("people.html"); await shot("people");
    await p.getByRole("button", { name: "Account" }).nth(1).click(); await p.getByRole("button", { name: "Allow website login" }).first().waitFor();
    await p.getByRole("button", { name: "+ New player" }).nth(1).click(); if (await p.getByRole("button", { name: "Allow website login" }).first().isVisible()) throw new Error("two panels open");
    await tv("Living room").getByRole("button", { name: /Show login/ }).click(); await tv("Living room").getByText("Recent activity").waitFor(); await shot("login");
    await tv("Den").locator("summary.icon-btn").click(); await p.getByRole("button", { name: /Idle alerts/ }).locator("visible=true").first().click(); await note("switched off in this tour"); await shot("off");
  });
  await step("people: add a person says it's off", async () => { await go("people.html"); await p.getByRole("button", { name: "+ Add a person" }).click(); await p.locator('input[name="name"]:visible').first().fill("Someone"); await p.locator('input[name="name"]:visible').first().press("Enter"); await note("switched off"); });
  await step("people: move Den to the new provider", async () => { await go("people.html"); await tv("Den").locator("select").first().selectOption({ label: "New provider" }); await at("people-moved.html"); await p.getByText(/Playlist changed/).waitFor(); await shot("moved"); });
  await step("setup link, and its page with each app", async () => {
    await go("people.html"); await tv("Bedroom").getByRole("button", { name: "Create setup link" }).click(); await at("people-link-bedroom.html"); await p.locator(".setup-link").waitFor(); await shot("link");
    if ((await p.locator(".setup-link input").first().inputValue()) !== "https://tvtender.app/tour/setup-bedroom.html") throw new Error("address");
    const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
    await m.goto(`${URL_}setup-bedroom.html`); if (SHOTS) await m.screenshot({ path: `${SHOTS}/setup.png` });
    for (const [a, t] of [["TV Tender Player", "Type this code"], ["TiviMate", "Password"], ["IPTV Smarters", "Password"]]) { await m.goto(`${URL_}setup-bedroom.html`); await m.getByText(a, { exact: true }).first().click(); await m.getByText(t).first().waitFor(); }
    await m.goto(`${URL_}setup-bedroom-tvtender.html`); if (SHOTS) await m.screenshot({ path: `${SHOTS}/setup-code.png` });
    await p.getByRole("button", { name: "Cancel link" }).click(); await at("people.html");
  });
  await step("own list: search, add, move to top, save, still there", async () => {
    await go("people.html"); await tv("Living room").locator(".player-channels").click(); await at("channels-living-room.html");
    await p.getByLabel("Search channels").fill("garden"); await p.getByRole("button", { name: "Add Garden Time", exact: true }).click();
    await p.getByRole("button", { name: "More moves for Garden Time" }).click(); await p.getByRole("menuitem", { name: "Move to top" }).click();
    await p.getByRole("button", { name: "Save", exact: true }).click(); await p.getByText(/^Saved\. Living room gets these 7/).waitFor(); if (await p.locator("#tour-note:not(:empty)").count()) throw new Error("a note that something is off"); await shot("own-list");
    await go("people.html"); await tv("Living room").getByText("Own list · 7").waitFor(); await go("channels-living-room.html"); await p.getByText("7 / 400").waitFor();
  });
  await step("own list: another TV copies Mom's", async () => { await go("channels-den.html"); await p.getByText("Its own channel list").click(); p.once("dialog", (d) => d.accept()); await p.locator("select", { hasText: "Mom" }).selectOption({ index: 1 }); await p.getByText(/Loaded 6 channels/).waitFor(); });
  await step("countries: only US", async () => {
    await go("playlist-new-categories.html"); await p.getByRole("button", { name: "Select none" }).click(); await p.getByText("US", { exact: true }).first().click(); await p.getByRole("button", { name: "Apply" }).click();
    await p.getByText("Updated 42 categories").waitFor(); if ((await p.getByRole("button", { name: "Hide", exact: true }).count()) !== 6) throw new Error("rows"); await shot("countries", { fullPage: true });
    await p.getByText("fine-tune").first().click(); if ((await p.locator(".cat-rows tbody tr:visible").count()) !== 6) throw new Error("fine-tune");
    await p.getByRole("button", { name: "Hide", exact: true }).first().click(); if ((await p.getByRole("button", { name: "Hide", exact: true }).count()) !== 5) throw new Error("hide"); await p.getByText("450 channels in 5 of 48 categories").waitFor();
  });
  await step("playlist: every tab, test, sync", async () => {
    await go("playlists.html"); await shot("playlists"); await p.getByRole("link", { name: "Mom's subscription" }).first().click(); await at("playlist-mom.html");
    for (const t of ["players", "categories", "vod", "guide", "logos", "settings"]) { await p.locator(`main a[href="playlist-mom-${t}.html"]`).first().click(); await at(`playlist-mom-${t}.html`); await shot(`tab-${t}`); }
    await p.getByRole("button", { name: "Test connection" }).click(); await at("playlist-mom-tested.html"); await p.getByText("Failing").first().waitFor(); await shot("tested"); await p.getByRole("button", { name: "Sync channels now" }).click(); await at("playlist-mom-synced.html"); await shot("synced");
  });
  await step("movies: show a category", async () => { await go("playlist-mom-vod.html"); await p.getByRole("button", { name: "Show", exact: true }).first().click(); await p.getByText("1 of 4 shown").waitFor(); await p.getByText("1/4").waitFor(); });
  await step("settings: one section at a time", async () => { await go("settings.html#alerts"); if ((await p.locator(".settings-body > section:visible").count()) !== 1 || !(await p.locator("#alerts").isVisible())) return false; await p.locator(".side-tabs a", { hasText: /Guide/ }).first().click(); await p.locator("#guide").waitFor(); if (await p.locator("#alerts").isVisible()) return false; await shot("settings"); });
  await step("how to: search", async () => { await go("help.html"); const all = await p.locator("details.task:visible").count(); await p.getByLabel("Search the tasks").fill("logo"); const some = await p.locator("details.task:visible").count(); await shot("help"); return some > 0 && some < all; });
  await step("every other button does something", async () => {
    const dead = [];
    for (const f of ["index", "people", "playlists", "guide", "alerts", "settings", "sports", "check-links", "playlists-add", "playlist-mom", "playlist-mom-players", "playlist-mom-vod", "playlist-mom-guide", "playlist-mom-logos", "playlist-mom-settings", "playlist-mom-guide-bulk"].map((x) => `${x}.html`)) {
      await go(f);
      const n = await p.locator("main button:visible").count();
      for (let i = 0; i < Math.min(n, 25); i++) {
        await go(f);
        const b = p.locator("main button:visible").nth(i);
        if (!(await b.count()) || (await b.isDisabled()) || (await b.innerText()) === "Hide all") continue; // all of them are hidden already
        const name = (await b.innerText()) || (await b.getAttribute("aria-label")), was = await p.evaluate(() => document.body.innerHTML.length + location.href);
        const invalid = await b.evaluate((e) => !!e.form && !e.form.checkValidity());
        await b.click(); await p.waitForTimeout(40);
        if (!invalid && was === (await p.evaluate(() => document.body.innerHTML.length + location.href).catch(() => "moved"))) dead.push(`${f}: ${name}`);
      }
    }
    if (dead.length) throw new Error([...new Set(dead)].slice(0, 12).join(", "));
  });
  await step("in two months the dates have moved along", async () => {
    const q = await cx.newPage(); await q.clock.install({ time: Date.now() + 60 * 864e5 }); await q.goto(`${URL_}alerts.html`); await q.locator("#tour-bar").waitFor(); const t = await q.locator("main").innerText();
    const m = t.match(/Expiry date (\d{4}-\d\d-\d\d)/); const d = (Date.parse(m[1]) - Date.now()) / 864e5 - 60; await q.close(); if (d < 4 || d > 7) throw new Error(t.slice(0, 300));
  });
  const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })).newPage();
  for (const f of ["index", "people", "playlists", "playlist-mom", "playlist-new-categories", "playlist-mom-guide", "channels-living-room", "alerts", "settings", "help", "people-link-bedroom"])
    await step(`phone: ${f} fits`, async () => { await m.goto(`${URL_}${f}.html`, { waitUntil: "networkidle" }); if (SHOTS) await m.screenshot({ path: `${SHOTS}/phone-${f}.png` }); return m.evaluate(() => document.documentElement.scrollWidth <= innerWidth); });
  await step("phone: the menu", async () => { await m.goto(URL_); await m.getByRole("button", { name: "Menu" }).click(); await m.locator(".sidebar a", { hasText: "People" }).click(); await m.waitForURL(/people\.html/); });
  await step("without tour.js, what's typed into a form still goes nowhere", async () => {
    const q = await (await browser.newContext()).newPage(); await q.route("**/*.js", (r) => r.abort());
    for (const f of ["playlist-mom-settings", "playlists-add", "people", "settings", "channels-living-room"]) {
      const at = `${URL_}${f}.html`; await q.goto(at);
      await q.evaluate(() => { for (const f of document.forms) { f.noValidate = true; f.querySelectorAll("input[type=text], input[type=password], input:not([type])").forEach((i) => (i.value = "typed123")); } });
      for (let i = 0, n = await q.evaluate(() => document.forms.length); i < n; i++) { await q.evaluate((i) => document.forms[i].requestSubmit(), i); await q.waitForTimeout(30); }
      await q.waitForTimeout(300);
      if (q.url() !== at) throw new Error(q.url());
    }
    await q.context().close();
  });
  await step("no errors, nothing fetched from elsewhere", async () => { if (problems.length) throw new Error([...new Set(problems)].slice(0, 8).join("\n     ")); });
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "All good.");
  process.exit(failed ? 1 : 0);
}

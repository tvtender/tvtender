// Checks a running demo (node demo/local.mjs, or DEMO_URL) the way a visitor and an attacker would use it.
import { mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(fileURLToPath(new URL("../e2e/node_modules/playwright/index.mjs", import.meta.url))).href);
const URL_ = process.env.DEMO_URL || "http://localhost:3200";
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let failed = 0;
const check = (what, ok, more = "") => (console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` ${more}`}`), ok || failed++);
const step = async (what, f) => { try { check(what, (await f()) !== false); } catch (e) { check(what, false, e.message.split("\n").slice(0, 3).join(" | ")); } };

const browser = await chromium.launch({ channel: process.env.BROWSER || "msedge" });
const cx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const p = await cx.newPage();
const problems = [];
p.on("pageerror", (e) => problems.push(`${p.url()} ${e.message}`));
p.on("console", (m) => m.type() === "error" && problems.push(`${p.url()} ${m.text()}`));
p.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
let sent = null; // the last change the browser sent, to copy its shape below
p.on("request", (r) => r.method() === "POST" && (sent = { url: r.url(), headers: r.headers(), body: r.postDataBuffer() }));
const go = (u) => p.goto(URL_ + u, { waitUntil: "networkidle" });
const shot = (n, o = {}) => SHOTS && p.screenshot({ path: `${SHOTS}/${n}.png`, ...o });
const note = (t) => p.locator("#demo-note", { hasText: t }).waitFor({ timeout: 6000 });

await step("the front page opens the admin home", async () => { await go("/"); await p.getByRole("heading", { name: "Home" }).waitFor(); await p.getByText("Demo with made-up people").waitFor(); await shot("home"); });
await step("no sign-in reaches the visitor", async () => (await cx.cookies()).length === 0);
await step("three alerts to look at", async () => { await go("/admin/alerts"); await p.getByText("can't play channels").waitFor(); await p.getByText("stopped working").waitFor(); await shot("alerts"); });
await step("check now", async () => { await p.getByRole("button", { name: /Check now/ }).click(); await p.getByText("Checked just now").waitFor(); });
await step("people: change Den's provider", async () => {
  await go("/admin/users"); await shot("people", { fullPage: true });
  await p.locator(".player-row", { hasText: "Den" }).locator("select").first().selectOption({ label: "New provider" });
  await p.getByText(/Playlist changed/).waitFor(); await shot("moved");
});
let setup;
await step("people: a setup link, and its page on a phone", async () => {
  await p.locator(".player-row", { hasText: "Bedroom" }).last().getByRole("button", { name: "Create setup link" }).click();
  setup = await p.locator(".setup-link input").first().inputValue();
  const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  await m.goto(setup); await m.getByText("TV Tender Player").first().click(); await m.getByText("Type this code").waitFor();
  if (SHOTS) await m.screenshot({ path: `${SHOTS}/setup-phone.png` });
});
let playlist, channels;
await step("own list: search, add, move, save", async () => {
  await go("/admin/users"); await p.locator(".player-row", { hasText: "Living room" }).locator(".player-channels").click(); await p.waitForURL(/channels$/); channels = new URL(p.url()).pathname;
  await p.getByLabel("Search channels").fill("garden"); await p.getByRole("button", { name: "Add Garden Time", exact: true }).click();
  await p.getByRole("button", { name: "More moves for Garden Time" }).click(); await p.getByRole("menuitem", { name: "Move to top" }).click();
  await p.getByRole("button", { name: "Save", exact: true }).first().click(); await p.getByText(/^Saved\./).waitFor(); await shot("own-list");
  await p.reload({ waitUntil: "networkidle" }); await p.getByText("7 / 400").waitFor(); await p.getByText("Garden Time").first().waitFor();
});
const save = sent;
await step("playlist: pick countries", async () => {
  await go("/admin/sources"); await p.getByRole("link", { name: "New provider" }).first().click(); await p.waitForURL(/sources\/\w+/); playlist = new URL(p.url()).pathname.split("/").slice(0, 4).join("/");
  await go(`${playlist}/categories`); await p.getByRole("button", { name: "Select none" }).click(); await p.getByText("US", { exact: true }).first().click();
  await p.getByRole("button", { name: "Apply" }).first().click(); await p.getByText("Updated 42 categories").waitFor(); await shot("countries");
});
await step("playlist: hide one category, new ones start hidden", async () => {
  await p.getByRole("button", { name: "Hide", exact: true }).first().click(); await p.getByText("5 of 48").first().waitFor();
  await p.locator("select").first().selectOption({ index: 1 }); await p.waitForTimeout(1200); if (await p.locator("#demo-note", { hasText: "off" }).count()) throw new Error("refused");
});
await step("playlist: test connection shows the backup working", async () => {
  await go("/admin/sources"); await p.getByRole("link", { name: "Mom's subscription" }).first().click(); await p.getByRole("button", { name: "Test connection" }).click();
  await p.getByText("Failing").first().waitFor(); await p.getByText("Connection OK").waitFor(); await shot("addresses", { fullPage: true });
});
await step("playlist: movies on", async () => { await p.getByRole("button", { name: "Turn on", exact: true }).first().click(); await p.getByText("Choose movies and series").first().waitFor(); });
await step("typing is refused: a new person", async () => {
  await go("/admin/users"); await p.getByText("Add a person").first().click(); await p.locator('input[name="name"]:visible').first().fill("Visitor was here"); await p.locator('input[name="name"]:visible').first().press("Enter");
  await note("switched off in the demo"); await shot("refused"); await go("/admin/users"); return (await p.getByText("Visitor was here").count()) === 0;
});
await step("sign out is refused, the site page leads back", async () => { await go("/admin"); await p.getByRole("button", { name: "Sign out" }).click(); await note("switched off"); await go("/live"); return new URL(p.url()).pathname === "/admin"; });
for (const u of ["/admin/guides", "/admin/sports", "/admin/settings", "/admin/help", "/admin/activity", "/admin/settings/network", "/admin/sources/scan", `${playlist}/players`, `${playlist}/settings`, `${playlist}/logos`, `${playlist}/guide`, `${playlist}/vod`])
  await step(`opens ${u.replace(/\/c[a-z0-9]{20,}/, "/…")}`, async () => { await go(u); await p.locator("#demo-bar").waitFor(); const e = await p.getByText(/Something went wrong|Application error/).count(); await shot(u.split("/").slice(-1)[0]); return !e; });
check("no errors in the pages", !problems.length, `\n     ${[...new Set(problems)].slice(0, 12).join("\n     ")}`);

// ---------- By hand ----------
const post = (body, headers = {}, url = URL_ + channels) => fetch(url, { method: "POST", redirect: "manual", headers: { "next-action": save.headers["next-action"], origin: URL_, referer: URL_ + "/admin", "content-type": "text/plain;charset=UTF-8", ...headers }, body });
const page = async (u) => (await fetch(URL_ + u)).text();
const login = channels.split("/")[3];
await step("a hand-written list keeps no typed text", async () => {
  const real = JSON.parse(save.body.toString())[2].find((i) => i.kind === "channel");
  const r = await post(JSON.stringify([login, true, [{ kind: "group", name: "RUDEWORD", key: "a" }, { ...real, name: "RUDEWORD" }, { kind: "channel", channelId: "c".repeat(25), name: "RUDEWORD", category: "RUDEWORD", key: "b" }]]));
  await r.text(); return r.status === 200 && !(await page(channels)).includes("RUDEWORD") && !(await page("/admin/activity")).includes("RUDEWORD");
});
const refused = async (r) => { await r.text(); return r.status === 303 && r.headers.has("x-demo-note"); };
await step("odd values are refused", async () => (await refused(await post(JSON.stringify([login, "$F1", []])))) && (await refused(await post("not json"))) && (await refused(await post(JSON.stringify(["x' OR 1=1", true, []])))));
await step("an unknown action is refused", async () => refused(await post("[]", { "next-action": "00".repeat(21) })));
await step("a plain form post is refused", async () => refused(await fetch(URL_ + "/admin", { method: "POST", redirect: "manual", body: new URLSearchParams({ a: "b" }) })));
await step("another site can't send changes", async () => (await post(save.body, { origin: "https://evil.example" })).status === 403);
await step("a huge request is cut off", async () => { const r = await post("x".repeat(400_000)).catch(() => null); return !r || r.status >= 400; });
await step("the TV addresses, sign-in and account pages are closed", async () => {
  for (const u of ["/player_api.php?username=momtv&password=k7rm42qp", "/get.php", "/xmltv.php", "/live/momtv/k7rm42qp/1.ts", "/login", "/setup", "/account", "/api/admin/alerts", "/api/admin/network", "/profiles", "/admin/../account", "/admin/%2e%2e/account", "//example.com", "/_next/../account", "/_next/static/../../account"]) {
    const r = await fetch(URL_ + u, { redirect: "manual" }); const t = await r.text();
    if (![302, 404].includes(r.status) || /momtv|k7rm42qp/.test(t)) throw new Error(`${u} ${r.status}`);
  }
});
await step("a made-up picture address isn't fetched", async () => { const r = await fetch(`${URL_}/_next/image?url=${encodeURIComponent("http://db:5432/")}&w=64&q=75`); return r.status >= 400; });
await step("a cookie of the visitor's own changes nothing", async () => (await fetch(URL_ + "/admin", { headers: { cookie: "iptv_session=x" } })).status === 200);

// ---------- Phone ----------
const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })).newPage();
for (const [n, u] of [["home", "/admin"], ["people", "/admin/users"], ["own-list", channels]])
  await step(`phone: ${n} fits`, async () => { await m.goto(URL_ + u, { waitUntil: "networkidle" }); if (SHOTS) await m.screenshot({ path: `${SHOTS}/phone-${n}.png` }); return m.evaluate(() => document.documentElement.scrollWidth <= innerWidth); });
await browser.close();
console.log(failed ? `${failed} FAILED` : "All good.");
process.exit(failed ? 1 : 0);

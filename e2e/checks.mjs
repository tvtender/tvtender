// The end-to-end checks: drives the app in a real browser like an admin would, plus the TV-app
// endpoints and a signed-in user's pages. Started by run.mjs, which sets up the app, database and
// fake provider. Each step records PASS/FAIL and carries on; page errors, console errors and
// 5xx/404 responses seen along the way are collected too.
import fs from "node:fs";
import { chromium } from "playwright";

/**
 * @param {{ base: string, provider: string, shotsDir: string, channel?: string }} opts
 *   base: the hub's URL; provider: the fake provider's URL; shotsDir: where screenshots go (ends with
 *   a path separator); channel: "chrome"/"msedge" to use an installed browser, or unset for Playwright's.
 */
export async function runChecks({ base: B, provider: PROV, shotsDir: SHOTS, channel, phone = false, appLog = () => "", setupCode, admin: firstAdmin, applier }) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const results = [];
  const problems = [];
  async function step(name, fn) {
    try {
      const note = await fn();
      results.push(["PASS", name, note ?? ""]);
    } catch (e) {
      results.push(["FAIL", name, String(e.message ?? e).split("\n")[0].slice(0, 220)]);
      // The admin page as it was when the step failed, for debugging.
      await overflow(page, `fail-${results.length}`).catch(() => {});
      await page.screenshot({ path: `${SHOTS}fail-${results.length}.png`, fullPage: true }).catch(() => {});
    }
  }
  const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
  // Server actions update the page after the URL changes: poll instead of reading once.
  async function until(fn, msg, ms = 10_000) {
    const end = Date.now() + ms;
    for (;;) {
      try { if (await fn()) return; } catch {}
      if (Date.now() > end) throw new Error(msg);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  function watch(page, who) {
    page.on("pageerror", (e) => problems.push(`${who} page error on ${page.url()}: ${e.message}`));
    // Hotlinked logos load from other sites; their failures aren't the app's.
    const ours = (url) => !url || url.startsWith(B);
    page.on("console", (m) => {
      if (m.type() === "error" && ours(m.location()?.url)) problems.push(`${who} console error on ${page.url()}: ${m.text().slice(0, 200)}`);
    });
    page.on("response", (r) => {
      if (!ours(r.url())) return;
      if (r.status() >= 500 || (r.status() === 404 && r.request().resourceType() !== "document")) problems.push(`${who} HTTP ${r.status()} ${r.url()}`);
    });
  }

  const browser = await chromium.launch({ channel, headless: true });
  // Phone mode: a 390px-wide touch screen, and every screenshot also checks for sideways scrolling.
  const ctxOpts = phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } };
  const admin = await browser.newContext(ctxOpts);
  const page = await admin.newPage();
  watch(page, "admin");
  const text = async () => (await page.locator("main").innerText()).replace(/\s+/g, " ");
  const notice = async () => (await page.locator('[role="status"]').first().innerText().catch(() => "")).trim();
  const overflow = async (p, n) => {
    if (!phone) return;
    const wide = await p.evaluate(() => {
      const w = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth <= w) return null;
      // Elements past the right edge that aren't inside a scrolling box, innermost first.
      const scrolls = (el) => { const o = getComputedStyle(el).overflowX; return o === "auto" || o === "scroll" || o === "hidden"; };
      const sticksOut = (el) => {
        if (el.getBoundingClientRect().right <= w + 1) return false;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) if (scrolls(a)) return false;
        return true;
      };
      const free = (el) => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) if (scrolls(a)) return false; return true; };
      // Also boxes whose content (incl. ::before/::after) is wider than the screen.
      const all = [...document.querySelectorAll("body *")].filter((el) => sticksOut(el) || (free(el) && !scrolls(el) && el.getBoundingClientRect().left + el.scrollWidth > w + 1));
      const leaves = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
      const desc = (el) => el.tagName.toLowerCase() + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : "") +
        ` "${(el.textContent ?? "").trim().slice(0, 30)}" right=${Math.round(el.getBoundingClientRect().right)}`;
      // Find it by elimination: the deepest element whose hiding brings the page back to screen width.
      const fits = () => document.documentElement.scrollWidth <= w;
      let culprit = null;
      let level = [...document.body.children];
      for (let depth = 0; depth < 30 && level.length; depth++) {
        let next = null;
        for (const el of level) {
          const prev = el.style.display;
          el.style.display = "none";
          const ok = fits();
          el.style.display = prev;
          if (ok) { culprit = el; next = [...el.children]; break; }
        }
        if (!next) break;
        level = next;
      }
      const scroll = document.documentElement.scrollWidth;
      return { scroll, w, els: [culprit ? "culprit " + desc(culprit) : "no single culprit", ...leaves.slice(0, 4).map(desc)] };
    });
    if (wide) problems.push(`phone: ${n} scrolls sideways (${wide.scroll}px > ${wide.w}px): ${wide.els.join(", ")}`);
  };
  const shot = async (n) => { await overflow(page, n); await page.screenshot({ path: `${SHOTS}${n}.png`, fullPage: true }); };
  const card = (name) => page.locator("section.card", { has: page.locator("h2", { hasText: new RegExp(`^${name}$`) }) });
  // A player's whole row (header line + its details), by player name.
  const playerRow = (who, name) =>
    card(who).locator(".player-row", { has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
  // "+ Add a person" at the top opens the add forms (open already when nobody but the admin exists).
  const openAddPerson = async () => {
    if (!(await page.locator("#add-person").isVisible())) await page.locator('button:has-text("+ Add a person")').click();
  };
  // Open a row's ⋯ menu.
  const openMenu = (row) => row.locator("details.menu > summary").first().click();

  async function login(p, email, password) {
    await p.goto(`${B}/login`);
    await p.fill('input[name="email"]', email);
    await p.fill('input[name="password"]', password);
    await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click('button:has-text("Sign in")')]);
  }

  // ---------- Sign in ----------
  await step("First-run setup: sign-in sends a new install to /setup; the code from the log creates the admin", async () => {
    await page.goto(`${B}/login`);
    expect(new URL(page.url()).pathname === "/setup", `not sent to setup: ${page.url()}`);
    const fill = async (code) => {
      await page.getByLabel("Setup code").fill(code);
      await page.getByLabel("Your email").fill(firstAdmin.email);
      await page.getByLabel("Password", { exact: true }).fill(firstAdmin.password);
      await page.getByLabel("Password again").fill(firstAdmin.password);
      await page.getByRole("button", { name: "Create admin account" }).click();
    };
    await fill("WRNG-CODE");
    await page.waitForURL(/error=code/);
    await shot("00-setup");
    await fill(setupCode.toLowerCase().replace("-", " ")); // forgiving about case and separators
    await page.waitForURL((u) => new URL(u).pathname.startsWith("/admin"));
    expect((await page.locator("header nav").count()) === 1, "not signed in after setup");
    // Done once: /setup now sends people to sign in, and the old code is gone.
    // Leave the admin page first: with the cookie gone, its background prefetches would bounce to /login.
    await page.goto("about:blank");
    await admin.clearCookies();
    await page.goto(`${B}/setup`);
    expect(new URL(page.url()).pathname === "/login", `setup still open: ${page.url()}`);
    return "wrong code refused; admin created and signed in; /setup closed afterwards";
  });
  await step("Login page: wrong password is refused; security headers are sent", async () => {
    const h = (await page.goto(`${B}/login`)).headers();
    expect(h["x-frame-options"] === "DENY" && h["x-content-type-options"] === "nosniff", "security headers missing");
    expect((h["content-security-policy"] ?? "").includes("frame-ancestors 'none'"), "frame-ancestors missing");
    await page.fill('input[name="email"]', "admin@test.local");
    await page.fill('input[name="password"]', "wrong-password-123");
    await page.click('button:has-text("Sign in")');
    await page.waitForURL(/error=/);
    return new URL(page.url()).search;
  });
  await step("Admin signs in", async () => { await login(page, "admin@test.local", "testpassword1"); return page.url(); });
  await step("Home: Getting started checklist on an empty install", async () => {
    await page.goto(`${B}/admin`);
    const t = await text();
    expect(t.includes("Getting started"), "no Getting started box");
    expect(!/No alerts/.test(t), "still shows 'No alerts'");
    const nav = (await page.locator("header nav").innerText()).replace(/\s+/g, " ");
    expect(nav.includes("EPG") && nav.includes("How to") && !nav.includes("Guides"), `nav is "${nav}"`);
    await shot("01-home-empty");
    return nav;
  });

  // ---------- Playlists ----------
  async function addPlaylist({ type, name, urls, username, password, url }) {
    await page.goto(`${B}/admin/sources?add=1`);
    const form = page.locator("#add-source-form form");
    await form.locator('select[name="type"]').selectOption(type);
    await form.locator('input[name="name"]').fill(name);
    if (type === "XTREAM") {
      await form.locator('textarea[name="urls"]').fill(urls);
      await form.locator('input[name="username"]').fill(username);
      await form.locator('input[name="password"]').fill(password);
    } else {
      await form.locator('input[name="url"]').fill(url);
    }
    await Promise.all([page.waitForURL(/\/admin\/sources\/[a-z0-9]+\?/), form.locator('button[type="submit"]').click()]);
    return page.url().match(/sources\/([a-z0-9]+)/)[1];
  }
  async function waitForChannels(id, n) {
    for (let i = 0; i < 40; i++) {
      await page.goto(`${B}/admin/sources/${id}`);
      const v = (await page.locator(".stat .value").first().innerText()).replace(/,/g, "");
      if (Number(v) >= n) return Number(v);
      await page.waitForTimeout(1000);
    }
    throw new Error(`channels never reached ${n}`);
  }
  let alice, bob, plain;
  await step("Add Xtream playlist (unassigned) and it syncs", async () => {
    alice = await addPlaylist({ type: "XTREAM", name: "Alice provider", urls: PROV, username: "alice", password: "pw1" });
    const n = await notice();
    expect(/Playlist added/.test(n), `notice: ${n}`);
    const ch = await waitForChannels(alice, 9);
    expect((await text()).includes("unassigned"), "owner not shown as unassigned");
    await shot("02-playlist-page");
    return `${ch} channels`;
  });
  await step("Add get.php M3U link: becomes Xtream automatically", async () => {
    bob = await addPlaylist({ type: "M3U", name: "Bob provider", url: `${PROV}/get.php?username=bob&password=pw2&type=m3u_plus` });
    const n = await notice();
    expect(/Xtream Codes/.test(n), `notice: ${n}`);
    return `${await waitForChannels(bob, 9)} channels`;
  });
  await step("Add plain M3U playlist", async () => {
    plain = await addPlaylist({ type: "M3U", name: "Local plain", url: `${PROV}/plain.m3u` });
    return `${await waitForChannels(plain, 2)} channels`;
  });
  await step("Wrong Xtream password shows a clear error", async () => {
    const id = await addPlaylist({ type: "XTREAM", name: "Broken", urls: PROV, username: "alice", password: "nope" });
    const t = await text();
    expect(/Login rejected|wrong username or password/i.test(t), "no login error shown");
    // clean up (Settings tab)
    await page.goto(`${B}/admin/sources/${id}/settings`);
    await page.locator('input[name="confirm"]').check();
    await Promise.all([page.waitForURL(/ok=deleted/), page.click('button:has-text("Delete playlist")')]);
    return `deleted ${id}`;
  });
  await step("Playlists list: all three, unassigned first", async () => {
    await page.goto(`${B}/admin/sources`);
    const t = await text();
    expect(["Alice provider", "Bob provider", "Local plain"].every((n) => t.includes(n)), "missing a playlist");
    expect(t.includes("3 unassigned right now"), "pool count wrong");
    await shot("13-playlists");
    return "ok";
  });
  await step("Categories: hide UK| ENTERTAINMENT on Alice", async () => {
    await page.goto(`${B}/admin/sources/${alice}/categories?q=UK`);
    const row = page.locator("tr", { hasText: "UK| ENTERTAINMENT" });
    await row.locator('button:has-text("Hide")').click();
    await until(async () => {
      await page.reload();
      return (await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator('button:has-text("Show")').count()) === 1;
    }, "not hidden");
    await shot("03-categories");
    return "hidden";
  });
  await step("Don't import: hidden categories' channels are removed and skipped at sync; showing one imports it again", async () => {
    const carol = await addPlaylist({ type: "XTREAM", name: "Carol provider", urls: PROV, username: "carol", password: "pw3" });
    await waitForChannels(carol, 10);
    const cats = `${B}/admin/sources/${carol}/categories`;
    await page.goto(`${cats}?q=UK`);
    expect((await page.locator("button", { hasText: "Don't import hidden categories" }).count()) === 0, "clean-up offered with nothing hidden");
    await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator('button:has-text("Hide")').click();
    await until(async () => (await page.locator("button", { hasText: "Don't import hidden categories" }).count()) === 1, "clean-up not offered");
    expect(/of which 2 are in hidden categories/.test(await text()), "hidden count missing");
    await shot("03b-categories-hidden");
    let asked = "";
    page.once("dialog", (d) => ((asked = d.message()), d.accept()));
    await Promise.all([page.waitForURL(/did=skip/), page.click("button:has-text(\"Don't import hidden categories\")")]);
    expect(/Stop importing the hidden category\? Their 2 channels/.test(asked), `confirm: ${asked}`);
    expect(/1 category won't be imported any more/.test(await notice()), await notice());
    await page.goto(`${cats}?q=UK`);
    const row = page.locator("tr", { hasText: "UK| ENTERTAINMENT" });
    expect(/Not imported/.test(await row.innerText()) && /\b2\b/.test(await row.innerText()), await row.innerText());
    await shot("03c-categories-not-imported");
    expect(/1 category isn't imported \(2 channels\)/.test(await text()), "not-imported summary missing");
    await page.goto(`${B}/admin/sources/${carol}`);
    expect((await page.locator(".stat .value").first().innerText()) === "8", "UK channels still stored");

    // A sync skips them and says so.
    await page.click('button:has-text("Sync channels now")');
    await until(async () => {
      await page.goto(`${B}/admin/sources/${carol}`);
      return /skipped 2 in categories not imported/.test(await text());
    }, "sync didn't skip");
    expect((await page.locator(".stat .value").first().innerText()) === "8", "sync stored skipped channels");

    // Showing it imports it again (with a sync started right away).
    await page.goto(`${cats}?q=UK`);
    await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator('button:has-text("Show")').click();
    await waitForChannels(carol, 10);
    await page.goto(`${cats}?q=UK`);
    expect(/Visible/.test(await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).innerText()), "not visible again");

    // New categories: three choices, saved on change.
    await page.goto(cats);
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), page.getByLabel("New categories").selectOption("skip")]);
    await until(async () => (await page.reload(), (await page.getByLabel("New categories").inputValue()) === "skip"), "setting not saved");
    await shot("03d-categories-new");

    // Clean up so later steps see the same playlists as before.
    await page.goto(`${B}/admin/sources/${carol}/settings`);
    await page.locator('input[name="confirm"]').check();
    await Promise.all([page.waitForURL(/ok=deleted/), page.click('button:has-text("Delete playlist")')]);
    return "2 channels skipped, sync skipped them, imported again";
  });
  await step("Playlist tabs: every tab renders with the shared header; Test connection stays on its tab", async () => {
    const tabs = ["Overview", "Players", "Categories", "Guide", "Logos", "Settings"];
    for (const [i, p] of ["", "/players", "/categories", "/guide", "/logos", "/settings"].entries()) {
      const r = await page.goto(`${B}/admin/sources/${alice}${p}`);
      expect(r.status() === 200, `${p || "/"} -> ${r.status()}`);
      expect((await page.locator("h1").innerText()) === "Alice provider", `${p}: title`);
      const active = (await page.locator(".page-tabs a.active").innerText()).trim();
      expect(active.startsWith(tabs[i]), `${p}: active tab ${active}`);
      if (p === "/guide") await shot("11-guide-matches");
      if (p === "/logos") await shot("12-logos");
      if (p === "") await shot("02b-playlist-tabs");
      if (p === "/players") await shot("02c-playlist-players");
      if (p === "/settings") await shot("02d-playlist-settings");
    }
    expect(/Categories\s*3\/4/.test(await page.locator(".page-tabs").innerText()), "categories count on the tab");
    await page.goto(`${B}/admin/sources/${alice}/categories`);
    await Promise.all([page.waitForURL(/categories\?note=test/), page.click('button:has-text("Test connection")')]);
    await until(async () => /Connection OK/.test(await text()), "no connection message on the Categories tab");
    expect(!/Updated/.test(await text()), "categories message shown for the header's note");
    return "6 tabs";
  });
  await step("Match logos now: iptv-org logos appear (needs internet)", async () => {
    await page.goto(`${B}/admin/sources/${alice}/logos`);
    await page.locator('button:has-text("Match logos now")').click();
    const org = page.locator(".logo-thumb[title]", { has: page.locator(".logo-label", { hasText: /^iptv-org/ }) });
    await until(async () => {
      await page.reload();
      return (await org.count()) > 0;
    }, "no iptv-org logo matched", 90_000);
    const n = await org.count();
    await shot("12-logos");
    // Pick a logo by clicking it, then set one by URL: both save and come back to the same page.
    const row = page.locator("table.dense tbody tr", { has: page.locator("button.logo-pick") }).first();
    const chan = (await row.locator("td").first().innerText()).split("\n")[0];
    const mine = () => page.locator("table.dense tbody tr", { hasText: chan }).first();
    await row.locator("button.logo-pick").first().click();
    await until(async () => /set by you/.test(await mine().innerText()), "clicked logo not saved", 15_000);
    await mine().locator('input[name="url"]').fill("https://example.com/e2e-logo.png");
    await mine().locator('button:has-text("Set")').click();
    await until(async () => /Custom/.test(await mine().innerText()), "logo URL not saved", 15_000);
    // Back to automatic, so later steps (fixes carried on switch) see no logo choice.
    await mine().locator(`summary[aria-label="More for ${chan}"]`).click();
    await mine().locator('button:has-text("Back to automatic")').click();
    await until(async () => !/set by you/.test(await mine().innerText()), "logo not back to automatic", 15_000);
    return `${n} iptv-org logo(s); picked and set a logo for ${chan}`;
  });
  await step("EPG page", async () => {
    const r = await page.goto(`${B}/admin/guides`);
    expect(r.status() === 200 && (await page.locator("h1").innerText()) === "EPG", "EPG title");
    return "ok";
  });

  // ---------- Test a list of playlists ----------
  await step("Test a list of playlists: 3 links, 2 working, duplicate flagged", async () => {
    await page.goto(`${B}/admin/sources/scan`);
    await page.fill("textarea", [
      `${PROV}/get.php?username=alice&password=pw1&type=m3u_plus`,
      `${PROV}/get.php?username=alice&password=pw1&type=m3u`,
      `${PROV}/get.php?username=alice&password=WRONG`,
      `${PROV}/plain.m3u`,
    ].join("\n"));
    await page.click('button:has-text("Test 4 links")');
    await page
      .waitForFunction(() => /3\s*\/\s*3 checked/.test(document.body.innerText), null, { timeout: 30_000 })
      .catch(async () => { throw new Error("scan never finished; page says: " + (await text()).slice(-500)); });
    const t = await text();
    expect(t.includes("2 working"), "expected 2 working");
    expect(t.includes("same account as #1"), "duplicate not flagged");
    expect(/Login rejected/.test(t), "wrong password not reported");
    expect(!t.includes("pw1"), "password echoed back!");
    await shot("04-scan");
    return "ok";
  });

  // ---------- People ----------
  await step("Add managed person Mom", async () => {
    await page.goto(`${B}/admin/users`);
    await openAddPerson();
    const f = page.locator("form", { has: page.locator('button:has-text("Add person")') }).first();
    await f.locator('input[name="name"]').fill("Mom");
    await Promise.all([page.waitForURL(/ok=createdManaged/), f.locator('button:has-text("Add person")').click()]);
    await until(async () => (await card("Mom").count()) === 1, "no Mom card");
    return "ok";
  });
  let living = {};
  await step("Add two players on the same playlist (the first takes it from the pool)", async () => {
    for (const name of ["Living room", "Bedroom"]) {
      const c = card("Mom");
      await c.locator('button:has-text("+ New player")').click();
      await c.locator('input[name="name"][aria-label="Player name"]').fill(name);
      await c.locator('form:has(button:has-text("Add player")) select[name="sourceId"]').selectOption({ label: name === "Living room" ? "Alice provider (unassigned)" : "Alice provider" });
      await Promise.all([page.waitForURL(name === "Living room" ? /ok=tvClaimed/ : /ok=tv&/), c.locator('button:has-text("Add player")').click()]);
      await until(async () => (await playerRow("Mom", name).count()) === 1, `no ${name} row`);
    }
    await until(async () => (await card("Mom").locator("a", { hasText: /^Alice provider$/ }).count()) === 1, "Alice not in Mom's card");
    await until(async () => /Alice provider[\s\S]*2 players/.test(await card("Mom").innerText()), "playlist doesn't say 2 players");
    const row = playerRow("Mom", "Living room");
    await row.locator('button[aria-label^="Login and details"]').click();
    expect(await row.locator(".row-detail").isVisible(), "details didn't open");
    const inputs = row.locator("input[readonly]");
    living = { server: await inputs.nth(0).inputValue(), username: await inputs.nth(1).inputValue(), password: await inputs.nth(2).inputValue() };
    expect(living.username && living.password, "no credentials shown");
    await shot("05-people");
    return `${living.username} @ ${living.server}`;
  });
  await step("Copy buttons on the login details: one per field, Copied and 'Name copied' announced, clipboard gets the value", async () => {
    const row = playerRow("Mom", "Living room");
    const copy = (name) => row.getByRole("button", { name: `Copy ${name}`, exact: true });
    const status = () => row.locator('[role="status"]').allTextContents();
    await row.locator("summary", { hasText: "M3U and EPG links" }).click();
    for (const name of ["Server", "Username", "Password", "M3U playlist", "EPG (XMLTV)"]) {
      expect((await copy(name).count()) === 1, `no "Copy ${name}" button`);
    }
    // The label is tied to its input by id, so the input is found by its field label.
    expect((await row.getByLabel("Username", { exact: true }).inputValue()) === living.username, "label isn't linked to its input");
    await admin.grantPermissions(["clipboard-read", "clipboard-write"], { origin: B });
    await row.screenshot({ path: `${SHOTS}05f-copy-before.png` });
    await copy("Username").click();
    await until(async () => (await copy("Username").textContent()).trim() === "Copied", "button didn't say Copied");
    await until(async () => (await status()).includes("Username copied"), `live region: ${JSON.stringify(await status())}`);
    expect((await page.evaluate(() => navigator.clipboard.readText())) === living.username, "clipboard doesn't hold the username");
    await row.screenshot({ path: `${SHOTS}05f-copy-after.png` });
    // The password is copied, but only its label is announced: the value must never reach the live region.
    await copy("Password").click();
    await until(async () => (await status()).includes("Password copied"), `live region: ${JSON.stringify(await status())}`);
    expect(!(await status()).some((t) => t.includes(living.password)), "live region contains the password");
    expect((await page.evaluate(() => navigator.clipboard.readText())) === living.password, "clipboard doesn't hold the password");
    await copy("M3U playlist").click();
    await until(async () => (await status()).includes("M3U playlist copied"), "no M3U playlist announcement");
    expect((await page.evaluate(() => navigator.clipboard.readText())).includes(`/get.php?username=${living.username}`), "clipboard doesn't hold the M3U link");
    await row.locator("summary", { hasText: "M3U and EPG links" }).click();
    return "5 buttons with their aria-labels; Copied; live region 'Name copied'; clipboard holds the value, not the password text";
  });
  await step("Copy buttons without the clipboard API (plain http at home): selection fallback, then the Ctrl+C message", async () => {
    // TV Tender is often reached at http://<lan-ip>, where navigator.clipboard is missing. Force that here:
    // isSecureContext false makes the app take the fallback; a missing execCommand makes it take the last one.
    const openFallback = async (init) => {
      const p = await admin.newPage();
      watch(p, "fallback");
      await p.addInitScript(init);
      await p.goto(`${B}/admin/users`);
      const r = p.locator("section.card", { has: p.locator("h2", { hasText: /^Mom$/ }) })
        .locator(".player-row", { has: p.locator("strong", { hasText: /^Living room$/ }) });
      await r.locator('button[aria-label^="Login and details"]').click();
      await r.locator("summary", { hasText: "M3U and EPG links" }).click();
      return { p, r, copy: (name) => r.getByRole("button", { name: `Copy ${name}`, exact: true }) };
    };
    const noSecure = 'Object.defineProperty(window, "isSecureContext", { get: () => false });';
    // 1) The selection fallback copies: execCommand("copy") succeeds, the button says Copied, focus stays on the button.
    const a = await openFallback(noSecure);
    await a.copy("Username").click();
    await until(async () => (await a.copy("Username").textContent()).trim() === "Copied", "no Copied on the fallback");
    expect((await a.r.locator('[role="status"]').allTextContents()).includes("Username copied"), "no 'Username copied' announcement");
    expect((await a.p.evaluate(() => navigator.clipboard.readText())) === living.username, "fallback didn't put the username on the clipboard");
    expect((await a.p.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "Copy Username", "focus moved away from the button");
    await a.p.close();
    // 2) Both fallbacks refused: the value's input is selected and the user is asked to press Ctrl+C.
    const b = await openFallback(`${noSecure} document.execCommand = () => false;`);
    await b.copy("Password").click();
    await until(async () => (await b.r.locator('[role="status"]').allTextContents()).includes("Press Ctrl+C to copy"), "no Ctrl+C message");
    expect((await b.copy("Password").textContent()).trim() === "Copy", "button changed although nothing was copied");
    const sel = await b.p.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLInputElement ? { value: el.value, all: el.selectionStart === 0 && el.selectionEnd === el.value.length } : null;
    });
    expect(sel && sel.all && sel.value === living.password, `password input not selected: ${JSON.stringify(sel && { all: sel.all })}`);
    expect(!(await b.r.locator('[role="status"]').allTextContents()).some((t) => t.includes(living.password)), "live region contains the password");
    await b.p.close();
    return "fallback copies and keeps focus; when both fail the input is selected and 'Press Ctrl+C to copy' is shown";
  });
  await step("Switch Bedroom to unassigned Bob provider with the dropdown (auto-save)", async () => {
    await Promise.all([
      page.waitForURL(/ok=movedClaimed/),
      playerRow("Mom", "Bedroom").locator('select[name="sourceId"]').selectOption({ label: "Bob provider (unassigned)" }),
    ]);
    // Alice's hidden UK| ENTERTAINMENT comes along to Bob.
    expect(/came along: 1 hidden category\./.test(await notice()), await notice());
    await page.reload();
    const sel = await playerRow("Mom", "Bedroom").locator('select[name="sourceId"]').evaluate((s) => s.options[s.selectedIndex].text);
    expect(sel === "Bob provider", `dropdown shows ${sel}`);
    return "moved";
  });
  await step("Turn idle alerts off for Bedroom (spare)", async () => {
    const row = playerRow("Mom", "Bedroom");
    await openMenu(row);
    await row.locator('button:has-text("Idle alerts: on")').click();
    await until(async () => {
      await page.reload();
      return (await card("Mom").innerText()).includes("spare (no idle alerts)");
    }, "not marked spare");
    return "ok";
  });
  await step("Unassign is refused while players use a playlist", async () => {
    // Bob provider has Bedroom on it and Alice has Living room, so neither offers Unassign.
    const n = await card("Mom").locator('button:has-text("Unassign")').count();
    expect(n === 0, `${n} Unassign item(s) offered for playlists with players`);
    return "no Unassign offered";
  });

  // ---------- What the TV app sees ----------
  await step("TV app endpoints with the player login", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    const api = await (await admin.request.get(`${B}/player_api.php?${q}`)).json();
    expect(Number(api.user_info?.auth) === 1, "player_api login failed");
    const streams = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json();
    expect(streams.length === 7, `expected 7 visible channels (UK hidden), got ${streams.length}`);
    const m3u = await (await admin.request.get(`${B}/get.php?${q}&type=m3u_plus&output=ts`)).text();
    expect(m3u.startsWith("#EXTM3U") && !m3u.includes("BBC One"), "M3U wrong or hidden channel present");
    const xml = await admin.request.get(`${B}/xmltv.php?${q}`);
    expect(xml.status() === 200, `xmltv ${xml.status()}`);
    const live = await admin.request.get(`${B}/live/${living.username}/${living.password}/100.ts`, { maxRedirects: 0 });
    const loc = live.headers()["location"] ?? "";
    expect(live.status() === 302 && loc.startsWith(`${PROV}/live/alice/pw1/100`), `live -> ${live.status()} ${loc}`);
    const bad = await admin.request.get(`${B}/player_api.php?username=${living.username}&password=wrong`);
    const badJson = await bad.json().catch(() => ({}));
    expect(Number(badJson.user_info?.auth ?? 0) !== 1, "wrong password accepted");
    return `7 channels, redirect to provider`;
  });
  await step("Own channel list for a player: pick, group, order, export and load back", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    await page.goto(`${B}/admin/users`);
    await playerRow("Mom", "Living room").locator("a.player-channels").click();
    await page.waitForURL(/\/admin\/players\/[^/]+\/channels$/);
    const loginId = page.url().split("/").at(-2);
    await page.getByText("Its own channel list").click();
    // Search, add one; a heading, then a whole category under it; a channel hidden on the playlist.
    await page.getByLabel("Search channels").fill("fox news");
    await page.locator(".cl-results li", { hasText: "Fox News" }).getByRole("button", { name: /Add/ }).click();
    await page.getByRole("button", { name: "Category", exact: true }).click();
    await page.getByLabel("Category name").fill("Sports");
    await page.getByLabel("Search channels").fill("");
    await page.getByLabel("Playlist category").selectOption({ label: "US| SPORTS (3)" });
    await page.getByRole("button", { name: /Add all 3 from US\| SPORTS/ }).click();
    await page.getByLabel("Playlist category").selectOption({ index: 0 });
    await page.getByLabel("Search channels").fill("bbc");
    await until(async () => /hidden on the playlist/.test(await page.locator(".cl-results").innerText()), "BBC One not offered");
    await page.locator(".cl-results li", { hasText: "BBC One" }).getByRole("button", { name: /Add/ }).click();
    // Move BBC One above NHL Network.
    await page.getByRole("button", { name: "Move BBC One up" }).click();
    expect((await page.locator(".count-pill").innerText()).startsWith("5 /"), "count isn't 5");
    await shot("14-channel-list");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => /Saved\. Living room gets these 5 channels/.test(await notice()), "not saved");

    const cats = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_categories`)).json();
    expect(cats.map((c) => c.category_name).join() === "My channels,Sports", `categories ${JSON.stringify(cats)}`);
    const streams = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json();
    const got = streams.map((s) => `${s.num}:${s.name}:${s.category_id}`).join("|");
    expect(got === "1:Fox News:1|2:ESPN:2|3:FOX Sports 1:2|4:BBC One:2|5:NHL Network:2", got);
    const sports = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams&category_id=2`)).json();
    expect(sports.length === 4, `Sports category has ${sports.length}`);
    const m3u = await (await admin.request.get(`${B}/get.php?${q}&type=m3u_plus&output=ts`)).text();
    expect(m3u.includes('tvg-chno="4"') && m3u.includes("BBC One") && !m3u.includes("CNN"), "get.php list wrong");
    const xml = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    expect(xml.includes("FoxNews.us") && !xml.includes('"CNN.us"'), "guide not limited to the list");
    const cnn = await admin.request.get(`${B}/live/${living.username}/${living.password}/100.ts`, { maxRedirects: 0 });
    expect(cnn.status() === 404, `CNN (not listed) plays: ${cnn.status()}`);
    const bbc = await admin.request.get(`${B}/live/${living.username}/${living.password}/106.ts`, { maxRedirects: 0 });
    expect(bbc.status() === 302, `BBC One (listed, hidden on playlist) -> ${bbc.status()}`);

    // Backup: export, clear, load the file back, save: same list.
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: /Download backup/ }).click()]);
    expect(dl.suggestedFilename() === "Living-room-channels.m3u", `download name ${dl.suggestedFilename()}`);
    const file = fs.readFileSync(await dl.path(), "utf8");
    expect(file.startsWith("#EXTM3U") && file.includes('group-title="Sports"') && file.includes('tvg-chno="5"'), "export wrong");
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Clear" }).click();
    await until(async () => (await page.locator(".cl-items li").count()) === 0, "not cleared");
    await page.locator('input[type="file"]').setInputFiles({ name: "backup.m3u", mimeType: "audio/x-mpegurl", buffer: Buffer.from(file) });
    await until(async () => /Loaded 5 channels from backup\.m3u/.test(await notice()), `not loaded: ${await notice()}`);
    expect((await page.locator(".cl-heading-name").inputValue()) === "Sports", "heading not restored");
    // The file holds exactly the saved list, so there is nothing new to save.
    expect(/All changes saved/.test(await page.locator(".cl-save-state").innerText()), "loaded list differs from the saved one");
    expect(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), "Save enabled with nothing to save");
    const again = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json();
    expect(again.map((s) => `${s.num}:${s.name}:${s.category_id}`).join("|") === got, "loaded list differs");

    // Moving without dragging: type a number, the row menu, collapse all.
    const names = async () => (await page.locator(".cl-channel .cl-name").evaluateAll((els) => els.map((e) => e.firstChild.textContent.trim()))).join(",");
    await page.locator(".cl-channel", { hasText: "BBC One" }).locator("button.cl-num").click();
    await page.getByLabel("New number for BBC One").fill("1");
    await page.getByLabel("New number for BBC One").press("Enter");
    await until(async () => (await names()) === "BBC One,Fox News,ESPN,FOX Sports 1,NHL Network", `number move: ${await names()}`);
    await page.getByRole("button", { name: "More moves for BBC One" }).click();
    await shot("14c-channel-list-menu");
    await page.locator(".cl-menu").getByRole("menuitem", { name: "Sports" }).click();
    await until(async () => (await names()) === "Fox News,ESPN,FOX Sports 1,NHL Network,BBC One", `menu move: ${await names()}`);
    await page.getByRole("button", { name: "More moves for NHL Network" }).click();
    await page.locator(".cl-menu").getByRole("menuitem", { name: "Move to top" }).click();
    await until(async () => (await names()) === "NHL Network,Fox News,ESPN,FOX Sports 1,BBC One", `top move: ${await names()}`);
    await page.getByRole("button", { name: "Collapse all" }).click();
    await until(async () => (await names()) === "NHL Network,Fox News", `collapsed shows ${await names()}`);
    await shot("14b-channel-list-collapsed");
    await page.getByRole("button", { name: "Expand all" }).click();
    await until(async () => (await names()).split(",").length === 5, "expand all");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await until(async () => (await names()) === "Fox News,ESPN,FOX Sports 1,BBC One,NHL Network", `discard: ${await names()}`);

    // Several at once: tick, Shift-click a range, move to a category, remove.
    await page.getByLabel("Select Fox News").check();
    await page.getByLabel("Move the selected channels to a category").selectOption({ label: "Sports" });
    await until(async () => (await names()) === "ESPN,FOX Sports 1,BBC One,NHL Network,Fox News", `multi move: ${await names()}`);
    await page.getByLabel("Select ESPN").click();
    await page.getByLabel("Select BBC One").click({ modifiers: ["Shift"] });
    await until(async () => /3 selected/.test(await page.locator(".cl-selbar").innerText()), "range select");
    await shot("14d-channel-list-selected");
    await page.locator(".cl-selbar").getByRole("button", { name: "Remove" }).click();
    await until(async () => (await names()) === "NHL Network,Fox News", `multi remove: ${await names()}`);
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await until(async () => (await names()) === "Fox News,ESPN,FOX Sports 1,BBC One,NHL Network", `discard 2: ${await names()}`);

    // People shows it; back to the playlist's channels (the list is kept).
    await page.goto(`${B}/admin/users`);
    expect((await playerRow("Mom", "Living room").locator("a.player-channels").innerText()).includes("Own list · 5"), "People doesn't show the list");
    await page.goto(`${B}/admin/players/${loginId}/channels`);
    await page.getByText("Same as the playlist").click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => /gets the playlist's channels again/.test(await notice()), "not switched back");
    const all = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json();
    expect(all.length === 7, `back to playlist: ${all.length}`);
    return "5 channels in 2 categories, export + load round trip";
  });
  await step("Guide matches: watched channels without a guide come first; matches show what's on now", async () => {
    // NHL Network has no guide id at the provider: start it once on the Living room TV.
    const nhl = await admin.request.get(`${B}/live/${living.username}/${living.password}/105.ts`, { maxRedirects: 0 });
    expect(nhl.status() === 302, `live 105 -> ${nhl.status()}`);
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}/guide`);
      return /1 watched channel has no guide/.test(await page.locator(".msgbar").innerText());
    }, "no watched-without-guide message", 20_000);
    const first = await page.locator("table.dense tbody tr").first().innerText();
    expect(/NHL Network/.test(first) && /Watched once/.test(first), `first No guide row: ${first}`);
    await shot("11b-guide-watched");
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    expect(/1 watched without a guide/.test(await page.locator("#guide + .card").innerText()), "playlist page doesn't flag it");
    // Matched tab: the fake guide has "<name> Live" on now for every channel.
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}/guide?show=matched`);
      return /Now: CNN Live · \d+ min left/.test(await page.locator("table.dense").innerText());
    }, "no on-now line for CNN", 60_000);
    await shot("11c-guide-on-now");
    // The event slot gets a guide built from its name: "Upcoming: …" now, the event in two hours.
    const q = `username=${living.username}&password=${living.password}`;
    const streams = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json();
    const evCh = streams.find((s) => s.name.includes("Bills vs Jets"));
    expect(evCh && /^event-\d+$/.test(evCh.epg_channel_id ?? ""), `event channel guide id: ${evCh?.epg_channel_id}`);
    // TVs see just the event, not "NEXT | Bills vs Jets | <date> | <time> (GMT) | US: PPV 1".
    expect(evCh.name === "Bills vs Jets", `event channel name on TV: ${evCh.name}`);
    const m3uEv = await (await admin.request.get(`${B}/get.php?${q}&type=m3u_plus&output=ts`)).text();
    expect(m3uEv.includes('tvg-name="Bills vs Jets"') && m3uEv.includes(",Bills vs Jets\n"), "event name not cleaned in M3U");
    const xml = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    expect(xml.includes("<display-name>Bills vs Jets</display-name>"), "event name not cleaned in xmltv");
    expect(xml.includes(`channel="${evCh.epg_channel_id}"`) && xml.includes("<title>Upcoming: Bills vs Jets</title>") && xml.includes("<title>Bills vs Jets</title>"), "event guide missing from xmltv");
    const short = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_short_epg&stream_id=${evCh.stream_id}`)).json();
    const firstTitle = Buffer.from(short.epg_listings?.[0]?.title ?? "", "base64").toString();
    expect(firstTitle === "Upcoming: Bills vs Jets", `short epg: ${firstTitle}`);
    await page.goto(`${B}/admin/sources/${alice}/guide?show=all&noise=1&q=bills`);
    const evRow = await page.locator("table.dense").innerText();
    expect(/Event guide/.test(evRow) && /Now: Upcoming: Bills vs Jets/.test(evRow), `event row: ${evRow}`);
    return "NHL Network listed first; CNN shows Now: CNN Live; event slot gets Upcoming: Bills vs Jets";
  });
  await step("A feed that leaves a channel out for one download doesn't blank its guide", async () => {
    await admin.request.get(`${PROV}/__drop?ch=CNN.us`);
    const done = () => (appLog().match(/\[guide\] refresh done/g) ?? []).length;
    const before = done();
    await page.goto(`${B}/admin/guides`);
    await page.locator('button:has-text("Refresh now")').click();
    await until(async () => done() > before, "guide refresh didn't finish", 120_000);
    expect(/kept the stored guide of 1 channel/.test(appLog()), "no 'kept' log line");
    await page.goto(`${B}/admin/sources/${alice}/guide?show=matched&q=cnn`);
    const t = await page.locator("table.dense").innerText();
    expect(/Now: CNN Live/.test(t), `CNN lost its guide: ${t}`);
    return "CNN kept Now: CNN Live after the feed left it out";
  });
  await step("A feed's times can be shifted: TVs get the programmes moved", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    const foxStart = async () => {
      const xml = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
      const m = /<programme start="(\d{14}) \+0000"[^>]*channel="FoxNews\.us"><title>Fox News Live</.exec(xml);
      expect(m, "Fox News Live missing from xmltv");
      const s = m[1];
      return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12));
    };
    const done = () => (appLog().match(/\[guide\] refresh done/g) ?? []).length;
    const shiftTo = async (minutes, label) => {
      await page.goto(`${B}/admin/sources/${alice}#guide`);
      const row = page.locator(".feed-row", { hasText: "Provider guide" });
      await row.locator("summary").click();
      await row.locator('a:has-text("Edit times")').click();
      await page.locator('.feed-edit select[name="shiftMinutes"]').selectOption(String(minutes));
      await page.locator('.feed-edit button:has-text("Save")').click();
      await page.waitForURL(/ok=epgedit/);
      if (label) expect((await page.locator(".feed-stats", { hasText: label }).count()) === 1, `row doesn't say ${label}`);
      const before = done();
      await page.goto(`${B}/admin/guides`);
      await page.locator('button:has-text("Refresh now")').click();
      await until(async () => done() > before, "guide refresh didn't finish", 120_000);
    };
    const was = await foxStart();
    await shiftTo(180, "times +3 h");
    const moved = await foxStart();
    // The fake feed's times follow the clock, so a few minutes pass between downloads.
    expect(Math.abs(moved - was - 3 * 3600e3) <= 5 * 60e3, `moved by ${(moved - was) / 60e3} min`);
    await shiftTo(0, null); // back, for the checks that follow
    expect(Math.abs((await foxStart()) - was) <= 5 * 60e3, "not back after shift 0");
    return "provider guide +3 h: Fox News Live starts 3 h later on TVs; back at 0";
  });
  await step("Settings → Guide: channel name as the guide for channels without one, then off", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    const done = () => (appLog().match(/\[guide\] refresh done/g) ?? []).length;
    const setNamed = async (on) => {
      await page.goto(`${B}/admin/settings#guide`);
      await page.locator('input[name="namedGuides"]').setChecked(on);
      await page.locator('button:has-text("Save guide settings")').click();
      await page.waitForURL(/ok=guide/);
      const before = done();
      await page.goto(`${B}/admin/guides`);
      await page.locator('button:has-text("Refresh now")').click();
      await until(async () => done() > before, "guide refresh didn't finish", 120_000);
    };
    await setNamed(true);
    // NHL Network is in no feed: TVs get its name as the guide.
    const streams = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json();
    const nhl = streams.find((s) => s.name === "NHL Network");
    expect(nhl && /^name-\d+$/.test(nhl.epg_channel_id ?? ""), `NHL guide id: ${nhl?.epg_channel_id}`);
    const xml = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    expect(xml.includes(`channel="${nhl.epg_channel_id}"><title>NHL Network</title>`), "no name guide in xmltv");
    const short = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_short_epg&stream_id=${nhl.stream_id}`)).json();
    const title = Buffer.from(short.epg_listings?.[0]?.title ?? "", "base64").toString();
    expect(title === "NHL Network", `short epg: ${title}`);
    await page.goto(`${B}/admin/sources/${alice}/guide?q=nhl`);
    expect(/Name as guide/.test(await page.locator("table.dense").innerText()), "guide page doesn't show Name as guide");
    await shot("11d-guide-named");
    await setNamed(false);
    const after = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    expect(!/channel="name-\d+"/.test(after), "name guide still sent with the setting off");
    return "on: NHL Network gets name-<id> with 'NHL Network' in xmltv and short EPG; off: gone";
  });
  await step("Match guides now: candidates for channels without a guide, nothing changes until Apply", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    const done = () => (appLog().match(/\[guide\] refresh done/g) ?? []).length;
    const refresh = async () => {
      const before = done();
      await page.goto(`${B}/admin/guides`);
      await page.locator('button:has-text("Refresh now")').click();
      await until(async () => done() > before, "guide refresh didn't finish", 120_000);
    };
    // A playlist feed with "NHL Network USA": close to NHL Network, but not close enough to be chosen automatically.
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    const add = page.locator('form:has(input[name="url"][type="url"])').first();
    await add.locator('input[name="name"]').fill("Extra guide");
    await add.locator('input[name="url"]').fill(`${PROV}/extra.xml`);
    await add.locator('button:has-text("Add feed")').click();
    await page.waitForURL(/ok=epg/);
    await refresh();
    expect(!(await (await admin.request.get(`${B}/xmltv.php?${q}`)).text()).includes("NHL.Network.USA.us"), "matched before Apply");

    await page.goto(`${B}/admin/sources/${alice}/guide`);
    await page.locator('a:has-text("Match guides now")').click();
    await page.waitForURL(/\/guide\/bulk$/);
    const row = page.locator("tr", { hasText: "NHL Network" }).first();
    expect(/Check/.test(await row.innerText()), "NHL Network should be 'Check', not chosen");
    const sel = row.locator("select");
    expect((await sel.inputValue()) === "", "a weak candidate was chosen for the admin");
    await shot("11e-guide-bulk");
    expect(/NHL Network USA/.test(await sel.locator("option").nth(1).innerText()), "first candidate isn't NHL Network USA");
    await sel.selectOption({ index: 1 });
    await page.locator('button:has-text("Apply chosen guides")').first().click();
    await page.waitForURL(/ok=bulk&n=1/);
    expect(/Guide set for 1 channel/.test(await page.locator(".msgbar").first().innerText()), "no applied message");
    expect(/NHL Network[\s\S]*NHL\.Network\.USA\.us/.test(await page.locator("table.dense").innerText()), "NHL not under Set by you");
    await refresh();
    const xml = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    expect(xml.includes('channel="NHL.Network.USA.us"><title>NHL Tonight</title>'), "applied guide not sent to TVs");

    // Back as it was for the checks that follow: automatic matching for NHL Network, extra feed gone.
    const nhl = page.locator("tr", { hasText: "NHL Network" }).first();
    await page.goto(`${B}/admin/sources/${alice}/guide?show=manual`);
    await nhl.locator("summary").click();
    await nhl.locator('button:has-text("Back to automatic")').click();
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}/guide?show=manual`);
      return !(await page.locator("tr", { hasText: "NHL Network" }).count());
    }, "NHL still set by you", 20_000);
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    const extra = page.locator(".feed-row", { hasText: "Extra guide" });
    await extra.locator("summary").click();
    await extra.locator('button:has-text("Delete")').click();
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}#guide`);
      return !(await page.locator(".feed-row", { hasText: "Extra guide" }).count());
    }, "extra feed not deleted", 20_000);
    return "NHL Network: 'NHL Network USA' offered (not chosen), applied, TVs get NHL Tonight; undone";
  });
  await step("Streams in use (Settings → Alerts, off by default): checked after a channel start, alert when all are in use", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    const play = (id) => admin.request.get(`${B}/live/${living.username}/${living.password}/${id}.ts`, { maxRedirects: 0 });
    const setRule = async (on) => {
      await page.goto(`${B}/admin/settings#alerts`);
      const sw = page.locator('input[name="streamsFull"]');
      if (on) expect(!(await sw.isChecked()), "streams-in-use rule should start off");
      await sw.setChecked(on);
      await Promise.all([page.waitForURL(/ok=alerts/), page.locator("form.rules").getByRole("button", { name: "Save" }).click()]);
    };
    await setRule(true);
    // One stream in use: counted, no alert.
    await admin.request.get(`${PROV}/__active?n=1`);
    await play(101);
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}`);
      return /1 of 2 in use/.test(await page.locator(".stat", { hasText: "Streams at once" }).innerText());
    }, "playlist page doesn't show 1 of 2 in use", 20_000);
    // Both in use when the TV starts another channel: the alert names it.
    await admin.request.get(`${PROV}/__active?n=2`);
    await play(102);
    let body = "";
    await until(async () => {
      await page.goto(`${B}/admin/alerts`);
      body = await page.locator("main").innerText();
      return /All streams were in use on Alice provider/.test(body);
    }, "no streams-full alert", 20_000);
    expect(/Living room started a channel while 2 of 2 streams were in use/.test(body), `alert detail: ${body.replace(/\s+/g, " ").slice(0, 600)}`);
    await shot("09b-alert-streams");
    await page.goto(`${B}/admin/users`);
    expect((await page.locator(".status", { hasText: "2 of 2 streams in use" }).count()) >= 1, "People doesn't show 2 of 2 streams in use");
    const info = await (await admin.request.get(`${B}/player_api.php?${q}`)).json();
    expect(info.user_info.active_cons === "2", `TV sees active_cons ${info.user_info.active_cons}`);
    // Off again: the alert clears and nothing is asked any more.
    await setRule(false);
    await admin.request.get(`${PROV}/__active?n=0`);
    await page.goto(`${B}/admin/alerts`);
    expect(!/All streams were in use/.test(await page.locator("main").innerText().then((t) => t.split(/Resolved|Cleared/i)[0])), "alert still open after turning the rule off");
    // The TV's last channel was NHL Network before this step (People's activity check expects it).
    const nhl = (await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json()).find((s) => s.name === "NHL Network");
    await play(nhl.stream_id);
    return "1 of 2 shown; at 2 of 2 the alert names Living room; People and active_cons show it; off clears it";
  });
  await step("Sports page: scheduled games with the channels that show them, reruns left out", async () => {
    await page.goto(`${B}/admin/sports?source=${alice}`);
    const t = await text();
    const row = async (name) => (await page.locator("tr", { hasText: name }).first().innerText()).replace(/\s+/g, " ");
    expect(/NHL/.test(t) && /ESPN ?US\| SPORTS/.test(await row("Florida Panthers at New York Islanders")), `NHL game not on ESPN: ${t.slice(0, 600)}`);
    expect(/Not found/.test(await row("Boston Bruins at Toronto Maple Leafs")), "a rerun was counted as the game");
    const nfl = await row("Buffalo Bills at New York Jets");
    expect(/Bills vs Jets/.test(nfl) && /event slot/.test(nfl), `event channel missing: ${nfl}`);
    expect(!/Rider Broncs/.test(t), "college game with no channel listed");
    expect((await page.locator(".game-logos img").count()) >= 6, "team logos missing");
    await shot("13-sports");
    return "NHL game on ESPN, Bills at Jets on the event slot, rerun-only game not found, unshown college game left out";
  });
  await step("Sports settings: favourite team listed first, event guide from the schedule", async () => {
    await page.locator("details#settings > summary").click();
    await page.locator("input[name=eventGuide]").check();
    await page.locator("details.team-league > summary", { hasText: "NHL" }).click();
    await page.locator("label", { hasText: "Florida Panthers" }).locator("input").check();
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForURL(/ok=saved/);
    const fav = (await page.locator("section", { has: page.locator("h2", { hasText: "Your teams" }) }).innerText()).replace(/\s+/g, " ");
    expect(/Florida Panthers at New York Islanders/.test(fav) && /NHL/.test(fav), `favourite game not first: ${fav}`);
    expect(/Event guide on · 1 favourite team/.test(await text()), "settings summary not updated");
    // The event slot's guide now carries the scheduled game: full names, real start, league and network.
    const q = `username=${living.username}&password=${living.password}`;
    const xml = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    expect(xml.includes("<title>Buffalo Bills at New York Jets</title>") && xml.includes("<desc>NFL. TV: CBS.</desc>"), "event guide not from the schedule");
    await page.locator("details#settings > summary").click();
    await page.locator("details.team-league > summary", { hasText: "NHL" }).click();
    await shot("13b-sports-settings");
    return "Panthers game under Your teams; Bills vs Jets slot's guide reads Buffalo Bills at New York Jets, NFL. TV: CBS.";
  });
  await step("Home: Mom online, Playlists card, checklist gone", async () => {
    await page.goto(`${B}/admin`);
    const t = await text();
    expect(t.includes("Living room online"), "Living room not online");
    expect(!t.includes("Getting started"), "checklist still shown");
    expect(/Playlists.*Local plain.*unassigned/.test(t), "Playlists card missing unassigned Local plain");
    await shot("06-home");
    return "ok";
  });
  await step("Pick an unassigned playlist for a player: it becomes the person's", async () => {
    await page.goto(`${B}/admin/users`);
    const sel = () => playerRow("Mom", "Bedroom").locator('select[name="sourceId"]');
    const groups = await sel().evaluate((s) => [...s.querySelectorAll("optgroup")].map((g) => g.label));
    expect(groups.some((g) => g.startsWith("Unassigned")), `no Unassigned group: ${groups}`);
    await Promise.all([page.waitForURL(/ok=movedClaimed/), sel().selectOption({ label: "Local plain (unassigned)" })]);
    expect((await notice()).includes("Playlist given to them"), await notice());
    await until(async () => (await card("Mom").locator("a", { hasText: /^Local plain$/ }).count()) === 1, "Local plain not in Mom's card");
    // Back to Bob, then Local plain is unused and can go back to the pool.
    await Promise.all([page.waitForURL(/ok=moved(?!C)/), sel().selectOption({ label: "Bob provider" })]);
    await card("Mom").locator('summary[aria-label="More actions for Local plain"]').click();
    await Promise.all([page.waitForURL(/ok=unassigned/), card("Mom").locator('button:has-text("Unassign")').click()]);
    await until(async () => (await card("Mom").locator("a", { hasText: /^Local plain$/ }).count()) === 0, "Local plain still Mom's");
    return "claimed, then unassigned";
  });
  await step("Switching a player brings the old playlist's fixes along", async () => {
    // A fix on Alice: NHL Network has no guide (UK| ENTERTAINMENT is already hidden there).
    await page.goto(`${B}/admin/sources/${alice}/guide`);
    const nhl = page.locator("tr", { hasText: "NHL Network" });
    await openMenu(nhl);
    await nhl.locator('button:has-text("No guide for this channel")').click();
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}/guide?show=manual`);
      return /No guide \(set by you\)/.test(await page.locator("table.dense").innerText());
    }, "fix not saved on Alice");
    // Switch Living room to Bob: the message lists what came along.
    await page.goto(`${B}/admin/users`);
    await Promise.all([
      page.waitForURL(/ok=moved&fixes=/),
      playerRow("Mom", "Living room").locator('select[name="sourceId"]').selectOption({ label: "Bob provider" }),
    ]);
    const msg = await notice();
    expect(/came along: 1 EPG fix./.test(msg), msg); // the hidden category came with Bedroom earlier
    await shot("05b-fixes-came-along");
    await page.goto(`${B}/admin/sources/${bob}/guide?show=manual`);
    expect(/NHL Network[\s\S]*No guide \(set by you\)/.test(await page.locator("table.dense").innerText()), "guide fix not on Bob");
    await page.goto(`${B}/admin/sources/${bob}/categories?q=UK`);
    expect((await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator('button:has-text("Show")').count()) === 1, "category not hidden on Bob");
    // Back to Alice: nothing new to copy, so no extra sentence.
    await page.goto(`${B}/admin/users`);
    await Promise.all([
      page.waitForURL(/ok=moved(?!&fixes)/),
      playerRow("Mom", "Living room").locator('select[name="sourceId"]').selectOption({ label: "Alice provider" }),
    ]);
    expect(!/came along/.test(await notice()), "copied again on the way back");
    // The delete hint on Alice says the fixes would go with the players.
    await page.goto(`${B}/admin/sources/${alice}/settings`);
    const hint = await page.locator(".danger-zone").innerText();
    expect(/move to Bob provider, keeping their logins, and your EPG fixes and other changes go with them\./.test(hint), hint);
    return "guide fix carried to Bob; hidden category already there; delete hint ok";
  });
  await step("Activity details on People: last channel and app", async () => {
    await page.goto(`${B}/admin/users`);
    const mom = (await card("Mom").innerText()).replace(/\s+/g, " ");
    expect(/(last on|on) NHL Network/.test(mom), `last channel not shown: ${mom.slice(0, 300)}`);
    // The line under the name counts the TVs that are on; the page sums everyone up.
    expect(/\d of 2 TVs on/.test(await card("Mom").locator(".person-status").innerText()), "no TVs-on line under Mom");
    expect(/\d+ people · \d+ of \d+ TVs on now/.test(await page.locator(".people-summary").innerText()), "no People summary");
    await shot("05f-people-activity");
    return "NHL Network, TVs-on line, summary";
  });
  await step("Old Activity link redirects to People", async () => {
    await page.goto(`${B}/admin/activity`);
    expect(new URL(page.url()).pathname === "/admin/users", page.url());
    return "ok";
  });

  // ---------- Alerts ----------
  await step("Alerts: change idle days, save, check now", async () => {
    await page.goto(`${B}/admin/settings#alerts`);
    await page.fill('input[name="idleDays"]', "5");
    await Promise.all([page.waitForURL(/ok=alerts/), page.locator("form.rules").getByRole("button", { name: "Save" }).click()]);
    expect(await page.inputValue('input[name="idleDays"]') === "5", "not saved");
    await page.goto(`${B}/admin/alerts`);
    await Promise.all([page.waitForURL(/ok=checked/), page.click('button:has-text("Check now")')]);
    // The fake provider's guide ends within 6 hours (5 h with the NHL rerun on ESPN): a feed-running-out alert.
    let body = "";
    await until(async () => {
      body = await page.locator("body").innerText();
      return /Alice provider.s provider guide only has guide data for \d+ more hours?/.test(body);
    }, "no feed-data alert").catch(() => expect(false, body.replace(/\s+/g, " ").slice(0, 900)));
    await shot("09-alerts");
    // …and the playlist's feed row says how far its data reaches, in amber.
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    expect((await page.locator(".feed-stats .warn-text", { hasText: /^guide until / }).count()) === 1, "no amber 'guide until'");
    return await notice();
  });
  await step("EPG page lists each playlist's matching", async () => {
    await page.goto(`${B}/admin/guides`);
    const rows = await page.locator('a:has-text("Review matches")').count();
    expect(rows > 0, "no playlist rows on the EPG page");
    // Each row: total and Review matches on one line, where the guides come from on the line below.
    const row = page.locator(".card .list-row", { has: page.locator(".match-detail") }).first();
    const [nameBox, linkBox, detailBox] = await Promise.all([".row-name", 'a:has-text("Review matches")', ".match-detail"].map((s) => row.locator(s).boundingBox()));
    expect(Math.abs(nameBox.y - linkBox.y) < 8 && detailBox.y > nameBox.y + 10, `row layout: name ${nameBox.y}, link ${linkBox.y}, detail ${detailBox.y}`);
    expect(/from the provider.s guide/.test(await row.locator(".match-detail").innerText()), "no breakdown under the total");
    // Coverage: where the guides come from, per playlist and for all of them.
    const main = await page.locator("main").innerText();
    expect(/All playlists: [\d,]+ of [\d,]+ visible channels have a guide \(\d+%\): [\d,]+ from the provider.s guide, [\d,]+ from other feeds/.test(main), `no coverage total: ${main.replace(/\s+/g, " ").slice(0, 400)}`);
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    expect(/[1-9]\d* of \d+ visible channels have a guide \(\d+%\)\s*[1-9]\d* from the provider.s guide, \d+ from other feeds \(\d+%\) · 1 more shows its name or event/.test(await page.locator("#guide + .card").innerText()), `playlist coverage line: ${(await page.locator("#guide + .card").innerText()).split("\n")[0]}`);
    await page.goto(`${B}/admin/guides`);
    await page.fill('input[aria-label="Feed name"]', "Test feed");
    await page.fill('input[aria-label="XMLTV URL"]', `${PROV}/xmltv.php`);
    await page.click('button:has-text("Add feed")');
    await page.waitForURL(/ok=epg/);
    const feed = page.locator(".feed-row", { hasText: "Test feed" });
    await feed.waitFor({ timeout: 10000 }).catch(() => {});
    expect((await feed.count()) === 1, "added feed not listed");
    await shot("10-epg");
    await feed.locator("details.menu > summary").click();
    await feed.locator('button:has-text("Delete")').click();
    await page.locator(".feed-row", { hasText: "Test feed" }).waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
    expect((await page.locator(".feed-row", { hasText: "Test feed" }).count()) === 0, "feed not deleted");
    return `${rows} playlist row(s); feed added and deleted`;
  });
  await step("Preview a guide feed: what it would add, nothing stored until Add this feed", async () => {
    await page.goto(`${B}/admin/guides`);
    const feeds = await page.locator(".feed-row").count();
    await page.fill('input[aria-label="Feed name"]', "Sample guide");
    await page.fill('input[aria-label="XMLTV URL"]', `${PROV}/preview.xml`);
    await page.getByRole("button", { name: "Preview", exact: true }).first().click();
    const card = page.locator("#preview");
    await card.waitFor({ timeout: 15000 });
    await until(async () => {
      await page.reload();
      return /Add this feed/.test(await card.innerText());
    }, "preview didn't finish", 60_000);
    const t = await card.innerText();
    expect(/^Preview\s+Sample guide/.test(t.trim()), `card title: ${t.slice(0, 80)}`);
    const stats = await card.locator(".preview-stats .stat").allInnerTexts();
    const first = (x) => Number((x ?? "").trim().split(/\s+/)[0].replace(/,/g, ""));
    const added = first(stats[0]);
    const backup = first(stats[1]);
    expect(added >= 1, `new guides: ${t.replace(/\s+/g, " ").slice(0, 600)}`);
    expect(backup >= 1, `backup only: ${stats[1]}`);
    const sample = await card.locator("tr", { hasText: "Local News at Six" }).innerText().catch(() => "");
    expect(/^Local News[\s\S]*Local News[\s\S]*Local News at Six/.test(sample.trim()), `sample row: ${t.replace(/\s+/g, " ").slice(0, 500)}`);
    expect(!/CNN Newsroom/.test(t), "a backup-only channel listed as new");
    expect(!/NHL Now/.test(t), "a channel set to No guide listed as new");
    expect((await page.locator(".feed-row").count()) === feeds, "feed stored before Add");
    await shot("10b-epg-preview");
    await card.getByRole("button", { name: "Add this feed" }).click();
    await page.waitForURL(/ok=epg/);
    const row = page.locator(".feed-row", { hasText: "Sample guide" });
    await row.waitFor({ timeout: 10000 }).catch(() => {});
    expect((await row.count()) === 1, "Add this feed didn't add it");
    expect((await page.locator("#preview").count()) === 0, "preview still shown after adding");
    await row.locator("details.menu > summary").click();
    await row.locator('button:has-text("Delete")').click();
    await page.locator(".feed-row", { hasText: "Sample guide" }).waitFor({ state: "detached", timeout: 10000 }).catch(() => {});

    // On a playlist's page: only that playlist counts. Alice has no Local News, CNN already has a guide and
    // NHL Network is set to No guide, so nothing new. Cancel drops the preview and adds nothing.
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    const own = await page.locator(".feed-row").count();
    const form = page.locator('form:has(input[name="url"][type="url"])').first();
    await form.locator('input[name="url"]').fill(`${PROV}/preview.xml`);
    await form.getByRole("button", { name: "Preview", exact: true }).click();
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}#preview`);
      return /Add this feed/.test(await page.locator("#preview").innerText().catch(() => ""));
    }, "playlist preview didn't finish", 60_000);
    const pt = await page.locator("#preview").innerText();
    expect(/No channel would get a new guide from this feed/.test(pt), `playlist preview: ${pt.replace(/\s+/g, " ").slice(0, 400)}`);
    expect(!/Channels on TVs/.test(pt), "per-playlist table shown for one playlist");
    expect(/after this playlist.s other feeds and before the shared ones/.test(pt), "playlist feed order line");
    await page.locator("#preview").scrollIntoViewIfNeeded();
    await shot("10c-playlist-preview");
    await page.locator("#preview").getByRole("button", { name: "Cancel" }).click();
    await page.locator("#preview").waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
    expect((await page.locator("#preview").count()) === 0, "preview still shown after Cancel");
    expect((await page.locator(".feed-row").count()) === own, "Cancel added a feed");
    return `${added} new, ${backup} backup only; added from the preview, then deleted; playlist preview: nothing new, cancelled`;
  });
  await step("EPG refresh shows its progress (steps, bar, menu spinner), then how it went", async () => {
    await fetch(`${PROV}/__slowguide?ms=8000`);
    try {
      await page.goto(`${B}/admin/guides`);
      await page.getByRole("button", { name: "Refresh now" }).click();
      const card = page.locator(".guide-progress");
      await card.waitFor({ timeout: 15000 });
      const t = await card.innerText();
      expect(/Refreshing the guide/.test(t) && /Download feeds/.test(t) && /\d+%/.test(t), `card: ${t}`);
      expect((await page.locator(".topbar .nav-busy").count()) === 1, "no spinner on the EPG menu link");
      await shot("10a-epg-refreshing");
    } finally {
      await fetch(`${PROV}/__slowguide?ms=0`);
    }
    await until(async () => (await page.locator(".guide-progress").count()) === 0, "refresh didn't finish", 90000);
    await page.locator(".msgbar", { hasText: /Guide refreshed/ }).waitFor({ timeout: 10000 });
    const done = await page.locator(".msgbar", { hasText: /Guide refreshed/ }).innerText();
    return done.replace(/\s+/g, " ").trim();
  });
  await step("Settings → Guide: days kept, logo library, ignore words (counts and preview), then back", async () => {
    await page.goto(`${B}/admin/settings#guide`);
    const days = page.locator('input[name="guideDays"]');
    const lib = page.getByLabel("Fallback logos from the tv-logos library");
    expect((await days.inputValue()) === "3" && (await lib.isChecked()), "defaults");
    await days.fill("5");
    await lib.uncheck();
    await page.getByLabel("Ignore words, one per line").fill("BACKUP\nNews\n★\nbackup");
    await Promise.all([page.waitForURL(/ok=guide/), page.getByRole("button", { name: "Save guide settings" }).click()]);
    const table = await page.locator(".ignore-card table").innerText();
    expect(/BACKUP\s+0\s+not in any channel name/.test(table), `BACKUP row: ${table}`);
    expect(/News\s+\d+\s+Fox News\s+matched as “fox”/.test(table), `News row: ${table}`);
    expect((await page.getByLabel("Ignore words, one per line").inputValue()) === "BACKUP\nNews\n★", "duplicate not dropped");
    expect((await days.inputValue()) === "5" && !(await lib.isChecked()), "days/switch not saved");
    await shot("10b-settings-guide");
    await page.getByLabel("Ignore words, one per line").fill("");
    await days.fill("3");
    await lib.check();
    await page.getByRole("button", { name: "Save guide settings" }).click();
    await until(async () => (await page.locator(".ignore-card table").count()) === 0, "list not cleared");
    expect((await days.inputValue()) === "3" && (await lib.isChecked()), "not restored");
    return "5 days + library off saved; 3 words (duplicate dropped), counts and preview shown; restored";
  });
  await step("Settings → About shows the version (a test build is a development build)", async () => {
    await page.goto(`${B}/admin/settings#about`);
    const row = await page.locator(".about-table tr", { hasText: "Version" }).innerText();
    expect(/TV Tender \d+\.\d+\.\d+ \(development build\)/.test(row), `version row: ${row}`);
    expect(!/What.s new/.test(row), "release-notes link on a development build");
    await page.locator("#about").scrollIntoViewIfNeeded();
    await shot("10c-settings-about");
    return row.replace(/\s+/g, " ").trim();
  });
  await step("Settings → Updates: check finds a newer release; Home shows it; monthly check on and off", async () => {
    await page.goto(`${B}/admin/settings#updates`);
    expect((await page.locator(".update-status").innerText()).includes("Not checked yet"), "a new install had already checked");
    expect(!(await page.locator('input[name="autoCheck"]').isChecked()), "monthly check is on by default");
    await page.getByRole("button", { name: "Check for updates" }).click();
    await page.waitForURL(/ok=checked/);
    const status = await page.locator(".update-status").innerText();
    expect(status.includes("TV Tender 9.9.0 is available"), `status: ${status}`);
    expect((await page.locator('input[aria-label="Update command"]').inputValue()).includes("install.sh | sh"), "no update command");
    await page.locator("#updates").scrollIntoViewIfNeeded();
    await shot("10d-settings-updates");
    await page.goto(`${B}/admin`);
    await page.getByText("TV Tender 9.9.0 is available").waitFor();
    await shot("06b-home-update");
    await page.goto(`${B}/admin/settings#updates`);
    await page.locator('input[name="autoCheck"]').check();
    await page.locator('form:has(input[name="autoCheck"])').getByRole("button", { name: "Save" }).click();
    await page.waitForURL(/ok=autoOn/);
    expect(await page.locator('input[name="autoCheck"]').isChecked(), "monthly check didn't stay on");
    await page.locator('input[name="autoCheck"]').uncheck();
    await page.locator('form:has(input[name="autoCheck"])').getByRole("button", { name: "Save" }).click();
    await page.waitForURL(/ok=autoOff/);
    return "9.9.0 found and shown with the update command; Home note; monthly check saved on, then off";
  });

  // ---------- Settings → Network (a stand-in applier: e2e/applier.mjs) ----------
  const switchButton = () => page.getByRole("button", { name: "Switch to this setup" });
  const applies = () => applier.seen.filter((a) => a === "apply").length;
  await step("Settings → Network: current setup; check HTTPS; a wrong password changes nothing; switch and keep", async () => {
    await page.goto(`${B}/admin/settings#network`);
    await page.getByText("Home network: TVs only on this network").waitFor();
    await page.getByRole("link", { name: "Change…" }).click();
    await page.waitForURL(/\/admin\/settings\/network/);
    let body = await text();
    expect(body.includes("http://192.168.1.50:3100"), `no TV address: ${body.slice(0, 300)}`);
    expect(!(await page.locator(".domain-field").isVisible()), "domain field shown for home network only");
    await page.getByLabel(/Also in other homes, over HTTPS/).check();
    expect(await page.locator(".domain-field").isVisible(), "no domain field for HTTPS");
    await page.fill('input[name="domain"]', "https://LOCALHOST/");
    await Promise.all([page.waitForURL(/check=1/), page.getByRole("button", { name: "Check this setup" }).click()]);
    body = await text();
    expect(body.includes("Ports 80, 443 and 3100 are free"), `no port check: ${body.slice(0, 600)}`);
    expect(body.includes("forward TCP port 443"), "no router to-do");
    await shot("10e-network-check");

    const before = applies();
    await page.fill('input[name="password"]', "not-my-password");
    await Promise.all([page.waitForURL(/error=password/), switchButton().click()]);
    await until(async () => (await text()).includes("That password isn't right"), "no password error");
    expect(applies() === before, "a wrong password still sent a switch");

    await page.fill('input[name="password"]', firstAdmin.password);
    await Promise.all([page.waitForURL(/switching=/), switchButton().click()]);
    await page.getByText("Does it work?").waitFor({ timeout: 10_000 });
    body = await text();
    expect(/comes back by itself in [45]:\d\d/.test(body), `no countdown: ${body.slice(0, 400)}`);
    expect(body.includes("https://localhost"), "the new address isn't shown");
    await shot("10f-network-pending");
    await page.getByRole("button", { name: "Keep this setup" }).click();
    await page.getByText("The new setup stays").waitFor({ timeout: 10_000 });
    await page.goto(`${B}/admin/settings/network`);
    expect((await text()).includes("Home network: TVs also in other homes, over HTTPS"), "not on the new setup");
    return "checked, refused a wrong password, switched to HTTPS and kept it";
  });
  await step("Network: a port in use blocks; not kept in time it switches back with an alert; Keep from the new address", async () => {
    await page.goto(`${B}/admin/settings/network`);
    await page.getByLabel(/Only on this home network/).check();
    await page.locator("details.port-field summary").click();
    await page.fill('input[name="port"]', "3200");
    await Promise.all([page.waitForURL(/check=1/), page.getByRole("button", { name: "Check this setup" }).click()]);
    expect((await text()).includes("Port 3200 is in use by another program"), "busy port not flagged");
    expect(await switchButton().isDisabled(), "can switch onto a busy port");

    // Switch, then let the time run out.
    await page.goto(`${B}/admin/settings/network?setup=home/local&port=3100&check=1#check`);
    await page.fill('input[name="password"]', firstAdmin.password);
    await Promise.all([page.waitForURL(/switching=/), switchButton().click()]);
    await page.getByText("Does it work?").waitFor({ timeout: 10_000 });
    applier.expire();
    await page.getByText("Switched back").waitFor({ timeout: 10_000 });
    expect((await text()).includes("Nobody pressed Keep within 5 minutes"), "no reason");
    await shot("10g-network-undone");
    await page.goto(`${B}/admin/settings/network`);
    expect((await text()).includes("Home network: TVs also in other homes, over HTTPS"), "the previous setup isn't back");
    await page.goto(`${B}/admin/alerts`);
    await Promise.all([page.waitForURL(/ok=checked/), page.click('button:has-text("Check now")')]);
    await page.getByText("A network change was undone").waitFor();

    // Switch again and keep it from the new address, where the admin isn't signed in.
    await page.goto(`${B}/admin/settings/network?setup=home/local&port=3100&check=1#check`);
    await page.fill('input[name="password"]', firstAdmin.password);
    await Promise.all([page.waitForURL(/switching=/), switchButton().click()]);
    await page.getByText("Does it work?").waitFor({ timeout: 10_000 });
    const id = new URL(page.url()).searchParams.get("switching");
    const stranger = await browser.newContext(ctxOpts);
    const other = await stranger.newPage();
    watch(other, "keep link");
    await other.goto(`${B}/network/keep?id=${"0".repeat(32)}`);
    expect((await other.locator("main").innerText()).includes("Nothing to keep"), "a wrong id offered Keep");
    await other.goto(`${B}/network/keep?id=${id}`);
    expect(!other.url().includes("/login"), "the keep link needs a sign-in");
    await other.getByText("Keep the new network setup?").waitFor();
    await other.screenshot({ path: `${SHOTS}10h-network-keep-link.png`, fullPage: true });
    await other.getByRole("button", { name: "Keep this setup" }).click();
    await other.getByRole("heading", { name: "Kept" }).waitFor({ timeout: 10_000 });
    await stranger.close();
    await page.getByText("The new setup stays").waitFor({ timeout: 10_000 });

    // The next change clears the alert.
    await page.goto(`${B}/admin/alerts`);
    await Promise.all([page.waitForURL(/ok=checked/), page.click('button:has-text("Check now")')]);
    expect((await page.locator(".alert-list li:not(.resolved)", { hasText: "A network change was undone" }).count()) === 0, "alert still open");
    return "busy port blocked; undone after the time ran out (alert); kept from the link";
  });
  await step("How to page", async () => {
    await page.goto(`${B}/admin/help`);
    await page.locator("summary", { hasText: "Remove someone" }).click();
    expect((await text()).includes("Delete person"), "help text missing");
    await shot("07-help");
    return "ok";
  });

  // ---------- A person who signs in ----------
  await step("Add a person who can sign in, give them a playlist and a player", async () => {
    await page.goto(`${B}/admin/users`);
    await openAddPerson();
    const f = page.locator("form", { has: page.locator('select[name="role"]') });
    await f.locator('input[name="email"]').fill("kid@test.local");
    await f.locator('input[name="name"]').fill("Kid");
    await f.locator('input[name="password"]').fill("kidpassword1");
    await Promise.all([page.waitForURL(/ok=created/), f.locator('button:has-text("Add person")').click()]);
    const c = card("Kid");
    await c.locator('button:has-text("+ New player")').click();
    await c.locator('input[aria-label="Player name"]').fill("Phone");
    await c.locator('form:has(button:has-text("Add player")) select[name="sourceId"]').selectOption({ label: "Local plain (unassigned)" });
    await Promise.all([page.waitForURL(/ok=tvClaimed/), card("Kid").locator('button:has-text("Add player")').click()]);
    // The People card has no "+ New playlist" any more (playlists are added on Playlists)…
    expect((await card("Kid").locator('a:has-text("+ New playlist")').count()) === 0, "+ New playlist still on the People card");
    // …and Playlists' Add form still takes ?owner= (the "No playlists to use: add one" link) with Kid preselected.
    const kidId = await card("Kid").getAttribute("id");
    await page.goto(`${B}/admin/sources?add=1&owner=${(kidId ?? "").replace(/^user-/, "")}#add-source`);
    const sel = await page.locator('#add-source-form select[name="ownerUserId"]').evaluate((s) => s.options[s.selectedIndex].text);
    expect(sel.startsWith("Kid"), `Belongs to shows ${sel}`);
    return "ok";
  });
  const userCtx = await browser.newContext(phone ? ctxOpts : {});
  const up = await userCtx.newPage();
  watch(up, "kid");
  await step("Kid signs in: home, Players (account), profiles", async () => {
    await login(up, "kid@test.local", "kidpassword1");
    const home = (await up.locator("main").innerText()).replace(/\s+/g, " ");
    expect(home.includes("Hi Kid") && home.includes("Local plain"), "home missing greeting or subscription");
    await up.goto(`${B}/account`);
    const acc = (await up.locator("main").innerText()).replace(/\s+/g, " ");
    expect(acc.includes("Phone"), "player not on account page");
    for (const p of ["/profiles", "/live"]) {
      const r = await up.goto(B + p);
      expect(r.status() === 200, `${p} -> ${r.status()}`);
    }
    await overflow(up, "08-user-account");
    await up.screenshot({ path: `${SHOTS}08-user-account.png`, fullPage: true });
    return "ok";
  });
  await step("Kid can't open admin pages", async () => {
    await up.goto(`${B}/admin/users`);
    expect(!new URL(up.url()).pathname.startsWith("/admin"), `landed on ${up.url()}`);
    const api = await userCtx.request.get(`${B}/api/admin/alerts`, { maxRedirects: 0 });
    expect(api.status() !== 200, "admin API answered a normal user");
    return `redirected to ${new URL(up.url()).pathname}`;
  });

  // ---------- Removing people ----------
  await step("Remove Kid's website login: Kid is signed out", async () => {
    await page.goto(`${B}/admin/users`);
    const c = card("Kid");
    await c.locator("button.text-toggle", { hasText: "Account" }).click();
    await Promise.all([page.waitForURL(/ok=managed/), c.locator('button:has-text("Remove website login")').click()]);
    await up.goto(`${B}/account`);
    expect(new URL(up.url()).pathname === "/login", `kid still in: ${up.url()}`);
    return "signed out";
  });
  await step("Groups: add Family, put Mom in it, filter People and Playlists, rename, delete", async () => {
    await page.goto(`${B}/admin/settings#groups`);
    await page.getByLabel("New group name").fill("Family");
    await Promise.all([page.waitForURL(/ok=groupAdded/), page.getByRole("button", { name: "+ Add group" }).click()]);
    await page.goto(`${B}/admin/users`);
    await card("Mom").getByLabel("Group for Mom").selectOption({ label: "Family" });
    await until(async () => (await page.locator("section.people-group", { has: page.locator("h2", { hasText: /^Family$/ }) }).locator("section.card h2", { hasText: /^Mom$/ }).count()) === 1, "Mom not under Family");
    const tabs = await page.locator("nav.tabs").innerText();
    expect(/Family\s*1/.test(tabs) && /No group\s*\d/.test(tabs), `tabs: ${tabs}`);
    await page.locator("nav.tabs a", { hasText: "Family" }).click();
    await page.waitForURL(/group=/);
    expect((await card("Mom").count()) === 1 && (await card("Kid").count()) === 0, "Family filter shows the wrong people");
    expect(/1 person/.test(await page.locator(".people-group-head").innerText()), "no group summary");
    expect((await page.locator("form", { has: page.locator('input[name="password"]') }).getByLabel("Group").evaluate((s) => s.options[s.selectedIndex].text)) === "Family", "Add person doesn't default to the shown group");
    await shot("05c-people-groups");
    const gid = new URL(page.url()).searchParams.get("group");
    await page.goto(`${B}/admin/sources?group=${gid}`);
    const owners = await page.locator("table.dense tbody").innerText();
    expect(owners.includes("Mom") && !owners.includes("Kid"), `Playlists filter: ${owners}`);
    await page.goto(`${B}/admin/settings#groups`);
    const row = page.locator(".group-row");
    expect(/1 person/.test(await row.innerText()), "count on Settings");
    await row.getByLabel("Name of group Family").fill("Family & close friends");
    await Promise.all([page.waitForURL(/ok=groupRenamed/), row.getByRole("button", { name: "Rename" }).click()]);
    await shot("05d-settings-groups");
    await page.goto(`${B}/admin/users`);
    expect((await page.locator("nav.tabs").innerText()).includes("Family & close friends"), "rename not shown");
    await page.goto(`${B}/admin/settings#groups`);
    await Promise.all([page.waitForURL(/ok=groupDeleted/), page.locator(".group-row").getByRole("button", { name: "Delete" }).click()]);
    await page.goto(`${B}/admin/users`);
    expect((await page.locator("nav.tabs").count()) === 0 && (await card("Mom").count()) === 1, "after delete");
    return "filtered, renamed, deleted (Mom kept)";
  });
  await step("Moving a TV to another provider keeps its channel ids (favourites); other TVs keep theirs", async () => {
    const carol = await addPlaylist({ type: "XTREAM", name: "Carol provider", urls: PROV, username: "carol", password: "pw3" });
    await waitForChannels(carol, 10);
    const streamsOf = async (who) =>
      (await (await admin.request.get(`${B}/player_api.php?username=${who.username}&password=${who.password}&action=get_live_streams`)).json());
    const idOf = (streams, name) => streams.find((s) => s.name === name)?.stream_id;
    const unique = (streams) => new Set(streams.map((s) => s.stream_id)).size === streams.length;
    // A new TV on Carol sees Carol's own ids.
    await page.goto(`${B}/admin/users`);
    const c = card("Mom");
    await c.locator('button:has-text("+ New player")').click();
    await c.locator('input[name="name"][aria-label="Player name"]').fill("Spare");
    await c.locator('form:has(button:has-text("Add player")) select[name="sourceId"]').selectOption({ label: "Carol provider (unassigned)" });
    await Promise.all([page.waitForURL(/ok=tvClaimed/), c.locator('button:has-text("Add player")').click()]);
    const row = playerRow("Mom", "Spare");
    await row.locator('button[aria-label^="Login and details"]').click();
    const inputs = row.locator("input[readonly]");
    const spare = { username: await inputs.nth(1).inputValue(), password: await inputs.nth(2).inputValue() };
    const spareBefore = await streamsOf(spare);
    expect(idOf(spareBefore, "US: CNN HD") === 700 && idOf(spareBefore, "Weather") === 100, `Spare ids: ${JSON.stringify(spareBefore.map((s) => [s.name, s.stream_id]))}`);

    // Living room (on Alice: CNN is 100, FOX Sports 1 is 104) moves to Carol.
    const before = await streamsOf(living);
    expect(idOf(before, "CNN") === 100 && idOf(before, "ESPN") === 103, "Living room's ids on Alice");
    await page.goto(`${B}/admin/users`);
    await Promise.all([
      page.waitForURL(/ok=moved.*&ids=/),
      playerRow("Mom", "Living room").locator('select[name="sourceId"]').selectOption({ label: "Carol provider" }),
    ]);
    const msg = await notice();
    expect(/Favourites on the TV carried over for 5 of 7 channels/.test(msg), msg);
    await shot("05e-favourites-kept");
    const after = await streamsOf(living);
    const ids = Object.fromEntries(after.map((s) => [s.name, s.stream_id]));
    expect(ids["US: CNN HD"] === 100 && ids["US: FOX Sports 1 HD"] === 104 && ids["US: NHL Network HD"] === 105, `kept ids: ${JSON.stringify(ids)}`);
    expect(ids["US: ESPN HD"] !== 103 && ids["US: ESPN FHD"] !== 103, "ESPN had two candidates and still got an old id");
    expect(ids["Weather"] !== 100 && unique(after), `Weather clashes or ids repeat: ${JSON.stringify(ids)}`);
    // Playing the old id opens Carol's CNN (provider id 700); the guide asks with the same id.
    const play = await admin.request.get(`${B}/live/${living.username}/${living.password}/100.ts`, { maxRedirects: 0 });
    expect(play.status() === 302 && /\/live\/carol\/pw3\/700\.ts$/.test(play.headers().location ?? ""), `100 -> ${play.status()} ${play.headers().location}`);
    const weather = await admin.request.get(`${B}/live/${living.username}/${living.password}/${ids["Weather"]}.ts`, { maxRedirects: 0 });
    expect(/\/live\/carol\/pw3\/100\.ts$/.test(weather.headers().location ?? ""), `Weather -> ${weather.headers().location}`);
    const m3u = await (await admin.request.get(`${B}/get.php?username=${living.username}&password=${living.password}&type=m3u_plus&output=ts`)).text();
    expect(m3u.includes(`/${living.username}/${living.password}/100.ts`), "M3U doesn't use the kept id");
    // The other TV on Carol keeps Carol's own ids (the move's fixes hid UK there, so compare channel by channel).
    const spareAfter = await streamsOf(spare);
    const changed = spareAfter.filter((s) => idOf(spareBefore, s.name) !== s.stream_id);
    expect(spareAfter.length >= 7 && !changed.length, `Spare's ids changed: ${JSON.stringify(changed.map((s) => [s.name, s.stream_id]))}`);

    // Back to Alice: the original ids again.
    await page.goto(`${B}/admin/users`);
    await Promise.all([page.waitForURL(/ok=moved/), playerRow("Mom", "Living room").locator('select[name="sourceId"]').selectOption({ label: "Alice provider" })]);
    const back = await streamsOf(living);
    expect(idOf(back, "CNN") === 100 && idOf(back, "FOX Sports 1") === 104 && unique(back), `back on Alice: ${JSON.stringify(back.map((s) => [s.name, s.stream_id]))}`);
    // Clean up: delete Carol (Spare moves to Mom's other playlist).
    await page.goto(`${B}/admin/sources/${carol}/settings`);
    await page.locator('input[name="confirm"]').check();
    await Promise.all([page.waitForURL(/ok=deleted/), page.click('button:has-text("Delete playlist")')]);
    return `5 of 7 kept (ESPN unclear); Weather moved off 100; Spare unchanged; back on Alice: CNN 100`;
  });
  await step("Delete Mom: playlists back to unassigned, players gone", async () => {
    await page.goto(`${B}/admin/users`);
    const c = card("Mom");
    await c.locator("button.text-toggle", { hasText: "Account" }).click();
    await c.locator('input[name="confirm"]').check();
    await Promise.all([page.waitForURL(/ok=deleted/), c.locator('button:has-text("Delete person")').click()]);
    const n = await notice();
    expect(/2 playlists are back in the unassigned pool/.test(n), n);
    await page.locator('.msgbar button[aria-label="Dismiss"]').first().click();
    expect(!new URL(page.url()).searchParams.has("ok"), "dismissing the message left ?ok= in the address");
    const api = await (await admin.request.get(`${B}/player_api.php?username=${living.username}&password=${living.password}`)).json().catch(() => ({}));
    expect(Number(api.user_info?.auth ?? 0) !== 1, "deleted player still works");
    return n;
  });
  await step("Sign out", async () => {
    await page.goto(`${B}/admin`);
    await Promise.all([page.waitForURL(/\/login/), page.click('header button:has-text("Sign out")')]);
    return "ok";
  });


  await browser.close();
  return { results, problems: [...new Set(problems)] };
}

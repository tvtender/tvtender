// The end-to-end checks: drives the app in a real browser like an admin would, plus the TV-app
// endpoints and a signed-in user's pages. Started by run.mjs, which sets up the app, database and
// fake provider. Each step records PASS/FAIL and carries on; page errors, console errors and
// 5xx/404 responses seen along the way are collected too.
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

/**
 * @param {{ base: string, provider: string, shotsDir: string, channel?: string }} opts
 *   base: the hub's URL; provider: the fake provider's URL; shotsDir: where screenshots go (ends with
 *   a path separator); channel: "chrome"/"msedge" to use an installed browser, or unset for Playwright's.
 */
export async function runChecks({ base: B, provider: PROV, shotsDir: SHOTS, channel, phone = false, appLog = () => "", appPid, restartApp, setupCode, admin: firstAdmin, applier }) {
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
  // Checks that read Linux's /proc (open files, resident memory) can't run elsewhere: listed as skipped, with why.
  const onLinux = process.platform === "linux";
  async function linuxStep(name, fn) {
    if (onLinux) return step(name, fn);
    results.push(["SKIP", name, `needs Linux's /proc; this run is on ${process.platform}`]);
  }
  // On a phone the admin's menu sits behind a button; on a wide screen it's always there.
  async function openNav(p) {
    const toggle = p.locator(".menu-toggle");
    if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  }
  const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
  // Server actions update the page after the URL changes: poll instead of reading once.
  // Inside until(), only use the non-waiting readers below. innerText() and friends wait up to
  // Playwright's 30 s default for a missing element, so one call would eat the whole budget and
  // leave the check a single try.
  async function until(fn, msg, ms = 10_000) {
    const end = Date.now() + ms;
    for (;;) {
      try { if (await fn()) return; } catch {}
      if (Date.now() > end) throw new Error(msg);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  // Empty text when nothing matches, at once.
  const innerTextOf = async (loc) => (await loc.allInnerTexts()).join("\n");
  const textContentOf = async (loc) => (await loc.allTextContents()).join("");
  const inputValueOf = async (loc) => ((await loc.count()) ? loc.inputValue() : "");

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
  // For until() polls only: the status line may not exist yet, and notice() would wait 30 s for it.
  const noticeNow = async () => (await innerTextOf(page.locator('[role="status"]').first())).trim();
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
  await step("Home: Set up your first TV on an empty install, starting with the playlist", async () => {
    await page.goto(`${B}/admin`);
    const t = await text();
    expect(t.includes("Set up your first TV") && t.includes("0 of 6 done"), "no first-setup card");
    expect((await page.locator(".first-setup li.open .fs-title").innerText()).startsWith("Add your playlist"), "the playlist step isn't open");
    expect((await page.locator(".first-setup li.open").getByRole("link", { name: "Add playlist" }).count()) === 1, "no Add playlist button");
    expect(!/No alerts/.test(t), "still shows 'No alerts'");
    await openNav(page);
    const nav = (await page.locator("header nav").innerText()).replace(/\s+/g, " ");
    expect(nav.includes("Guide") && nav.includes("How to") && !nav.includes("Guides"), `nav is "${nav}"`);
    await shot("01-home-empty");
    return nav;
  });
  await step("Menu: a slow page shows the loading bar and marks its link at once", async () => {
    // Hold back the People page's data for 2 s, as a busy server would.
    const slow = async (route) => {
      if (route.request().headers()["rsc"]) await new Promise((r) => setTimeout(r, 2000));
      // Next may drop a held request (a prefetch) and ask again; the dropped one is already handled.
      await route.continue().catch(() => {});
    };
    await page.route(/\/admin\/users(\?|$)/, slow);
    try {
      const people = page.locator("header nav a", { hasText: /^People$/ });
      await openNav(page);
      if (phone) {
        await page.screenshot({ path: `${SHOTS}01f-menu-open.png` });
        // Tapping the page you're on closes the menu too, and so does Escape.
        await page.locator("header nav a", { hasText: /^Home$/ }).click();
        await people.waitFor({ state: "hidden", timeout: 5000 });
        await openNav(page);
        await page.keyboard.press("Escape");
        await people.waitFor({ state: "hidden", timeout: 5000 });
        await openNav(page);
      }
      await people.click();
      await page.locator(".nav-progress").waitFor({ state: "visible", timeout: 1500 });
      expect((await people.getAttribute("class"))?.includes("active"), "People not marked while loading");
      expect(new URL(page.url()).pathname === "/admin", "page changed before its data came");
      await page.screenshot({ path: `${SHOTS}01b-nav-loading.png` });
      await page.waitForURL((u) => new URL(u).pathname === "/admin/users");
      await page.locator(".nav-progress").waitFor({ state: "detached", timeout: 5000 });
    } finally {
      await page.unroute(/\/admin\/users(\?|$)/, slow);
    }
    // A fast page doesn't flash it: the bar waits 150 ms before showing.
    await openNav(page);
    await page.locator("header nav a", { hasText: /^Home$/ }).click();
    await page.waitForURL((u) => new URL(u).pathname === "/admin");
    expect((await page.locator(".nav-progress").count()) === 0, "bar still there after the page came");
    return "bar while People loaded, link marked at once, gone when the page came";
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
  // "Visible channels: 7 of 9": the second number is how many are stored.
  const storedChannels = async () => (await innerTextOf(page.locator(".stat-tile", { hasText: "Visible channels" }).locator(".of"))).replace(/[^0-9]/g, "");
  async function waitForChannels(id, n) {
    for (let i = 0; i < 40; i++) {
      await page.goto(`${B}/admin/sources/${id}`);
      const v = await storedChannels();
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
  await step("Sync interval: 12 hours at first; weekly is saved and Overview says when the next sync is", async () => {
    const select = page.locator('select[name="syncEveryHours"]');
    const nextSync = () => innerTextOf(page.locator(".sync-log > summary"));
    // The playlist's sync has to be finished: while it runs there's no next one to show.
    await page.goto(`${B}/admin/sources/${plain}`);
    await until(async () => /Next sync in about 12 hours/.test(await nextSync()), "Overview doesn't say 12 hours", 20_000);
    const save = async (hours) => {
      await page.goto(`${B}/admin/sources/${plain}/settings`);
      await select.selectOption(hours);
      await Promise.all([page.waitForURL(/ok=saved/), page.getByRole("button", { name: "Save", exact: true }).click()]);
      await page.goto(`${B}/admin/sources/${plain}/settings`);
      expect((await select.inputValue()) === hours, `interval after saving ${hours}: ${await select.inputValue()}`);
    };
    await save("168");
    await shot("02e-sync-interval");
    await page.goto(`${B}/admin/sources/${plain}`);
    expect(/Next sync in about 7 days/.test(await nextSync()), `Overview: ${await nextSync()}`);
    await shot("02f-next-sync");
    // An Xtream playlist has its own form.
    await page.goto(`${B}/admin/sources/${alice}/settings`);
    expect((await select.inputValue()) === "12", "Alice's interval changed too");
    await shot("02g-sync-interval-xtream");
    await save("12");
    return "saved, shown on Overview, other playlists unchanged";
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
    expect(t.includes("3 playlists · 3 unassigned"), "pool count wrong");
    await page.locator('input[name="q"]').fill("bob");
    await Promise.all([page.waitForURL(/q=bob/), page.getByRole("button", { name: "Search", exact: true }).click()]);
    const found = await page.locator("table.rows tbody").innerText();
    expect(found.includes("Bob provider") && !found.includes("Alice provider"), `Find a playlist: ${found}`);
    await page.goto(`${B}/admin/sources`);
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
  await step("Categories on a slow connection: fine-tune shows the loading bar, Hide and Show change the row at once", async () => {
    const cats = `${B}/admin/sources/${alice}/categories`;
    await page.goto(cats);
    const slow = async (route) => {
      const r = route.request();
      if (r.method() === "POST" || r.headers()["rsc"]) await new Promise((ok) => setTimeout(ok, 1500));
      await route.continue().catch(() => {});
    };
    await page.route(/\/categories/, slow);
    try {
      // Same page, another filter: the bar has to show here too.
      await page.locator('a.fine-tune[href$="group=UK"]').click();
      await page.locator(".nav-progress").waitFor({ state: "visible", timeout: 1000 });
      await page.getByRole("heading", { name: "UK categories", exact: true }).waitFor();
      await page.locator(".nav-progress").waitFor({ state: "detached", timeout: 5000 });
      const row = page.locator("tr", { hasText: "UK| ENTERTAINMENT" });
      const press = async (button, status, next) => {
        const t = Date.now();
        await row.locator(`button:has-text("${button}")`).click();
        await row.getByText(status, { exact: true }).waitFor({ timeout: 1000 });
        expect((await row.locator('button[aria-busy="true"]').count()) === 1, `${button} doesn't show it's busy`);
        expect(Date.now() - t < 1400, "the row waited for the server");
        if (button === "Show") await page.screenshot({ path: `${SHOTS}03a-category-saving.png` });
        await row.locator(`button:has-text("${next}")`).waitFor({ timeout: 8000 });
      };
      await press("Show", "Visible", "Hide");
      await press("Hide", "Hidden", "Show");
    } finally {
      await page.unroute(/\/categories/, slow);
    }
    await page.goto(`${cats}?q=UK`);
    expect((await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator('button:has-text("Show")').count()) === 1, "not saved");
    return "bar on fine-tune; row changed before the server answered, then saved";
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
    // The group tiles above follow, so Apply isn't offering to show the category again.
    expect(!(await page.locator(".group-chip", { hasText: "UK" }).locator("input").isChecked()), "UK still ticked after hiding its only category");
    expect(await page.getByRole("button", { name: "Apply", exact: true }).isDisabled(), "Apply offered with nothing changed");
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
    expect((await storedChannels()) === "8", "UK channels still stored");

    // A sync skips them and says so.
    await page.click('button:has-text("Sync channels now")');
    await until(async () => {
      await page.goto(`${B}/admin/sources/${carol}`);
      return /skipped 2 in categories not imported/.test(await text());
    }, "sync didn't skip", 30_000).catch(async (e) => {
      throw new Error(`${e.message}. Page: ${(await text()).slice(0, 400).replace(/\s+/g, " ")}`);
    });
    expect((await storedChannels()) === "8", "sync stored skipped channels");

    // Showing it imports it again (with a sync started right away).
    await page.goto(`${cats}?q=UK`);
    await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator('button:has-text("Show")').click();
    await waitForChannels(carol, 10);
    await page.goto(`${cats}?q=UK`);
    expect(/Visible/.test(await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).innerText()), "not visible again");

    // New categories: three choices, saved on change.
    await page.goto(cats);
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), page.getByLabel("New categories").selectOption("skip")]);
    await until(async () => (await page.reload(), (await inputValueOf(page.getByLabel("New categories"))) === "skip"), "setting not saved");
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
    await until(async () => /set by you/.test(await innerTextOf(mine())), "clicked logo not saved", 15_000);
    const more = () => mine().locator(`summary[aria-label="More for ${chan}"]`).click();
    const address = mine().locator('input[name="url"]');
    const set = mine().getByRole("button", { name: "Set", exact: true });
    await more();
    await address.fill("not an address");
    await set.click();
    expect(await address.isVisible(), "the menu closed on an address that isn't one");
    await address.fill("https://example.com/e2e-logo.png");
    await set.click();
    await until(async () => /Custom/.test(await innerTextOf(mine())), "logo URL not saved", 15_000);
    // Back to automatic, so later steps (fixes carried on switch) see no logo choice.
    await more();
    await mine().locator('button:has-text("Back to automatic")').click();
    await until(async () => !/set by you/.test(await innerTextOf(mine())), "logo not back to automatic", 15_000);
    return `${n} iptv-org logo(s); picked and set a logo for ${chan}`;
  });
  await step("EPG page", async () => {
    const r = await page.goto(`${B}/admin/guides`);
    expect(r.status() === 200 && (await page.locator("h1").innerText()) === "Guide", "Guide title");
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

  // ---------- First TV, from Home ----------
  await step("Set up your first TV: person, TV and setup link from Home; the phone page needs no sign-in; done when the TV connects", async () => {
    const open = () => page.locator(".first-setup li.open");
    const openTitle = async () => (await open().locator(".fs-title").innerText()).trim();
    await page.goto(`${B}/admin`);
    // A handful of channels: nothing to choose, so that step is ticked already.
    expect((await openTitle()) === "Add the person it’s for", `open step: ${await openTitle()}`);
    await shot("01c-first-person");
    await open().locator('input[name="name"]').fill("Grandpa");
    await open().getByRole("button", { name: "Add person" }).click();
    await until(async () => (await openTitle()) === "Add their TV", "the TV step didn't open");
    await open().locator('input[name="name"]').fill("Den");
    await open().locator('select[name="sourceId"]').selectOption({ label: "Local plain" });
    await open().getByRole("button", { name: "Add TV" }).click();
    await until(async () => (await openTitle()) === "Connect the TV", "the connect step didn't open");
    await shot("01d-first-connect");
    expect((await open().locator("svg.qr").count()) === 1, "no QR code");
    const linkOf = () => open().getByLabel("Setup link", { exact: true }).inputValue();
    let link = await linkOf();
    expect(new RegExp(`^${B}/tv/[A-Za-z0-9_-]{22}$`).test(link), `link: ${link}`);

    // Canceled: the old link is dead, a new one works.
    await open().getByRole("button", { name: "Cancel link" }).click();
    await until(async () => (await open().getByRole("button", { name: "Create setup link" }).count()) === 1, "no Create setup link after canceling");
    const phoneCtx = await browser.newContext({ viewport: { width: 400, height: 800 } });
    try {
      const phone = await phoneCtx.newPage();
      const words = async () => (await phone.locator("main").innerText()).replace(/\s+/g, " ");
      await phone.goto(link);
      expect(/doesn't work any more/.test(await words()) && !/Grandpa|Den/.test(await words()), `canceled link: ${await words()}`);
      await open().getByRole("button", { name: "Create setup link" }).click();
      await until(async () => (await open().locator("svg.qr").count()) === 1, "no new link");
      expect((await linkOf()) !== link, "the new link is the old one");
      link = await linkOf();

      const res = await phone.goto(link);
      expect(/no-store/.test(res.headers()["cache-control"] ?? ""), `cache-control: ${res.headers()["cache-control"]}`);
      expect(!/Grandpa|Den/.test(await phone.title()), "the page title names whose TV it is");
      expect(/Set up Grandpa's Den TV/.test(await words()), await words());
      expect(!/TV Tender Player/.test(await words()), "TV Tender Player offered while TV Tender apps are off");
      await phone.screenshot({ path: `${SHOTS}20-tv-setup-apps.png` });
      await phone.getByRole("link", { name: /TiviMate/ }).click();
      await phone.waitForURL(/app=tivimate/);
      await phone.screenshot({ path: `${SHOTS}20b-tv-setup-tivimate.png`, fullPage: true });
      const values = await phone.locator(".tv-value > div").allInnerTexts();
      expect(values.length === 3 && values[0] === B, `values: ${values.join(", ")}`);
      const api = `${B}/player_api.php?username=${values[1]}&password=${values[2]}`;
      // Signing in alone isn't "connected" yet: the TV has to load its channels.
      expect((await (await fetch(api)).json()).user_info.auth === 1, "the login on the page doesn't work");
      expect((await (await fetch(`${api}&action=get_live_streams`)).json()).length > 0, "no channels");
      await until(async () => /The TV is connected/.test(await words()), "the phone page didn't notice the TV", 15_000);
      expect(!(await phone.content()).includes(values[2]), "the login is still on the page after connecting");
      await phone.screenshot({ path: `${SHOTS}20c-tv-setup-done.png` });
      expect(/doesn't work any more/.test(await (await fetch(`${B}/tv/${"x".repeat(22)}`)).text().then((t) => t.replace(/&#x27;/g, "'"))), "an unknown token shows something");
    } finally {
      await phoneCtx.close();
    }
    // Home notices by itself, and the card is gone.
    await until(async () => /Grandpa's Den TV is connected/.test(await text()), "Home doesn't say the TV connected", 15_000);
    expect((await page.locator(".first-setup").count()) === 0, "the card is still there");
    await shot("01e-first-done");
    // Clean up for the checks below.
    await page.goto(`${B}/admin/users`);
    const c = card("Grandpa");
    await c.locator("button.text-toggle", { hasText: "Account" }).click();
    await c.locator('input[name="confirm"]').check();
    await Promise.all([page.waitForURL(/ok=deleted/), c.locator('button:has-text("Delete person")').click()]);
    return "all from Home; canceled and unknown links show nothing; the login leaves the page once the TV connects";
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
    await until(async () => /Alice provider[\s\S]*2 players/.test(await innerTextOf(card("Mom"))), "playlist doesn't say 2 players");
    const row = playerRow("Mom", "Living room");
    await row.locator('button[aria-label*="ogin and details"]').click();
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
    await until(async () => (await textContentOf(copy("Username"))).trim() === "Copied", "button didn't say Copied");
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
      await r.locator('button[aria-label*="ogin and details"]').click();
      await r.locator("summary", { hasText: "M3U and EPG links" }).click();
      return { p, r, copy: (name) => r.getByRole("button", { name: `Copy ${name}`, exact: true }) };
    };
    const noSecure = 'Object.defineProperty(window, "isSecureContext", { get: () => false });';
    // 1) The selection fallback copies: execCommand("copy") succeeds, the button says Copied, focus stays on the button.
    const a = await openFallback(noSecure);
    await a.copy("Username").click();
    await until(async () => (await textContentOf(a.copy("Username"))).trim() === "Copied", "no Copied on the fallback");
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
      return (await innerTextOf(card("Mom"))).includes("spare (no idle alerts)");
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
  // ---------- Films & series ----------
  // Off by default. A TV gets films and series only when the playlist's switch and its own are both on, and
  // only from categories an admin has shown (new ones start hidden). Video is never served here: plays redirect.
  const tvq = () => `username=${living.username}&password=${living.password}`;
  const tvJson = async (action, extra = "") => (await admin.request.get(`${B}/player_api.php?${tvq()}&action=${action}${extra}`)).json();
  const tvPlay = (path) => admin.request.get(`${B}${path}`, { maxRedirects: 0 });
  // The fake provider's log of list requests ("get_vod_streams:11", "get_series:*", …); `clear` empties it after reading.
  const providerLists = async (clear = false) => (await fetch(`${PROV}/__lists${clear ? "?clear=1" : ""}`)).json();
  // The playlists whose channel list the hub asked for (each channel sync gets there after its film and series categories).
  const providerSyncs = async (clear = false) => (await fetch(`${PROV}/__syncs${clear ? "?clear=1" : ""}`)).json();
  // The film ids the hub asked get_vod_info for, since the last clear.
  const providerInfos = async (clear = false) => (await fetch(`${PROV}/__info${clear ? "?clear=1" : ""}`)).json();
  // Reads a TV's answer without keeping it. Returns its status, the bytes read, and the error if reading broke off.
  async function drain(path) {
    const res = await fetch(`${B}${path}`);
    const reader = res.body.getReader();
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
      }
      return { status: res.status, bytes };
    } catch (err) {
      return { status: res.status, bytes, error: err.message };
    }
  }
  const names = (list) => list.map((c) => c.category_name).sort();
  const playlistVod = async (on) => {
    await page.goto(`${B}/admin/sources/${alice}`);
    await page.locator("#films").getByRole("button", { name: on ? "Turn on" : "Turn off", exact: true }).click();
    await until(async () => (await page.locator("#films").innerText()).includes(on ? "On for this playlist" : "Off"), `playlist films not ${on ? "on" : "off"}`);
  };
  const livingVod = async (on) => {
    await page.goto(`${B}/admin/sources/${alice}/players`);
    const row = page.locator(".player-row", { has: page.locator("strong", { hasText: /^Living room$/ }) });
    await row.locator('button[aria-label*="ogin and details for Living room"]').click();
    await row.locator(`button:has-text("${on ? "Turn on" : "Turn off"} for this player")`).click();
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}/players`);
      const r = page.locator(".player-row", { has: page.locator("strong", { hasText: /^Living room$/ }) });
      await r.locator('button[aria-label*="ogin and details for Living room"]').click();
      return (await r.innerText()).includes(`on this player: ${on ? "on" : "off"}`);
    }, `player films not ${on ? "on" : "off"}`);
  };

  await step("Movies & series are off by default: the playlist says so, and a TV gets no movies, series or plays", async () => {
    await page.goto(`${B}/admin/sources/${alice}`);
    expect((await page.locator("#films").innerText()).includes("Off"), "playlist card doesn't say Off");
    expect((await tvJson("get_vod_categories")).length === 0, "film categories while off");
    expect((await tvJson("get_series_categories")).length === 0, "series categories while off");
    expect((await tvPlay(`/movie/${living.username}/${living.password}/5001.mkv`)).status() === 404, "film plays while off");
    await shot("vod-off");
    return "off, nothing offered";
  });
  await step("Turn movies & series on for the playlist and for the TV: still nothing shown, new categories start hidden", async () => {
    await playlistVod(true);
    await livingVod(true);
    expect((await tvJson("get_vod_categories")).length === 0, "a hidden category was offered");
    expect((await tvJson("get_series_categories")).length === 0, "a hidden series category was offered");
    await providerLists(true);
    expect(JSON.stringify(await tvJson("get_vod_streams")) === "[]", "films answered with nothing shown");
    expect(JSON.stringify(await tvJson("get_series")) === "[]", "series answered with nothing shown");
    const asked = await providerLists(true);
    expect(asked.length === 0, `the provider was asked for a list with nothing shown: ${asked.join(", ")}`);
    return "on for playlist and TV, all categories hidden; no provider list request";
  });
  await step("Picker: show action films, the big list and an action series; the other categories stay hidden", async () => {
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=films`);
    for (const name of ["US| MOVIES ACTION", "US| MOVIES BIG"]) {
      await page.locator("tr", { hasText: name }).locator('button:has-text("Show")').click();
      await until(async () => (await page.locator("tr", { hasText: name }).locator('button:has-text("Hide")').count()) === 1, `${name} not shown`);
    }
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=series`);
    await page.locator("tr", { hasText: "US| SERIES DRAMA" }).locator('button:has-text("Show")').click();
    await until(async () => (await page.locator("tr", { hasText: "US| SERIES DRAMA" }).locator('button:has-text("Hide")').count()) === 1, "series not shown");
    await shot("vod-series-picker");
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=films`);
    expect((await text()).includes("2 of 15 shown"), "count isn't 2 of 15");
    // Films & series is the playlist's tab, and the film picker is the one under it.
    expect((await page.locator('nav[aria-label="Playlist"] a.active').innerText()).includes("Movies & series"), "Movies & series tab not marked");
    expect(!(await page.locator('nav[aria-label="Playlist"] a.active').innerText()).includes("Overview"), "Overview still marked");
    await shot("vod-picker");
    return "2 of 15 movies, 1 of 3 series shown";
  });
  await step("Picker search: show matching, then hide matching (one kind at a time)", async () => {
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=films&q=${encodeURIComponent("UK| MOVIES")}`);
    await page.locator('button:has-text("Show matching")').click();
    await until(async () => (await text()).includes("1 movie category shown."), "bulk show notice missing");
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=films&q=${encodeURIComponent("UK| MOVIES")}`);
    await page.locator('button:has-text("Hide matching")').click();
    await until(async () => (await text()).includes("1 movie category hidden."), "bulk hide notice missing");
    expect((await tvJson("get_vod_categories")).length === 2, "bulk hide changed other categories");
    return "show and hide matching work";
  });
  await step("TV sees only shown categories and their titles; hidden categories come back empty", async () => {
    expect(JSON.stringify(names(await tvJson("get_vod_categories"))) === JSON.stringify(["US| MOVIES ACTION", "US| MOVIES BIG"]), "film categories");
    expect(JSON.stringify(names(await tvJson("get_series_categories"))) === JSON.stringify(["US| SERIES DRAMA"]), "series categories");
    const action = await tvJson("get_vod_streams", "&category_id=11");
    expect(JSON.stringify(action.map((f) => f.stream_id)) === "[5001,5003]", `action films: ${JSON.stringify(action.map((f) => f.stream_id))}`);
    expect(action.every((f) => f.direct_source === ""), "a direct link reached the TV");
    expect((await tvJson("get_vod_streams", "&category_id=12")).length === 0, "hidden film category listed");
    expect((await tvJson("get_series", "&category_id=22")).length === 0, "hidden series category listed");
    expect((await tvJson("get_series", "&category_id=21")).length === 1, "shown series missing");
    return "2 action films; hidden categories empty";
  });
  await step("Info: shown titles pass through; titles in hidden categories answer {} like unknown ones", async () => {
    const film = await tvJson("get_vod_info", "&vod_id=5001");
    expect(film.movie_data?.name === "Action Film" && film.movie_data.direct_source === "", `film info: ${JSON.stringify(film).slice(0, 120)}`);
    expect(Object.keys(await tvJson("get_vod_info", "&vod_id=5002")).length === 0, "hidden film info passed through");
    const show = await tvJson("get_series_info", "&series_id=6001");
    expect(show.info?.name === "Show One", "shown series info missing");
    expect(Object.keys(await tvJson("get_series_info", "&series_id=6002")).length === 0, "hidden series info passed through");
    return "shown info passed, hidden empty";
  });
  await step("Few categories shown: one provider request per shown category, not the whole list", async () => {
    // Shown now: films 11 and 99 (99 is the 186,000-title list), series 21.
    await providerLists(true);
    const films = await drain(`/player_api.php?${tvq()}&action=get_vod_streams`);
    expect(films.status === 200 && !films.error, `films HTTP ${films.status} ${films.error ?? ""}`);
    const askedFilms = await providerLists(true);
    expect(JSON.stringify(askedFilms) === JSON.stringify(["get_vod_streams:11", "get_vod_streams:99"]), `films asked: ${askedFilms.join(", ")}`);
    const series = await drain(`/player_api.php?${tvq()}&action=get_series`);
    expect(series.status === 200 && !series.error, `series HTTP ${series.status} ${series.error ?? ""}`);
    const askedSeries = await providerLists(true);
    expect(JSON.stringify(askedSeries) === JSON.stringify(["get_series:21"]), `series asked: ${askedSeries.join(", ")}`);
    return "films: 2 requests (11, 99); series: 1 request (21); no whole-list request";
  });
  await step("More than ten shown: one request for the whole list, filtered to the shown categories", async () => {
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=films&q=${encodeURIComponent("US| MOVIES EXTRA")}`);
    await page.locator('button:has-text("Show matching")').click();
    await until(async () => (await text()).includes("10 movie categories shown."), "bulk show of ten notice missing");
    try {
      await providerLists(true);
      const body = await tvJson("get_vod_streams");
      expect(JSON.stringify(body.map((f) => f.stream_id)) === "[5001,5003]", `whole-list answer: ${JSON.stringify(body.map((f) => f.stream_id))}`);
      const asked = await providerLists(true);
      expect(JSON.stringify(asked) === JSON.stringify(["get_vod_streams:*"]), `asked: ${asked.join(", ")}`);
      return "one whole-list request; only shown titles answered";
    } finally {
      await page.goto(`${B}/admin/sources/${alice}/vod?kind=films&q=${encodeURIComponent("US| MOVIES EXTRA")}`);
      await page.locator('button:has-text("Hide matching")').click();
      await until(async () => (await text()).includes("10 movie categories hidden."), "bulk hide of ten notice missing");
    }
  });
  await linuxStep("A list that breaks off mid-way fails for the TV, and no temporary file or open file is left behind", async () => {
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=films&q=${encodeURIComponent("US| MOVIES BROKEN")}`);
    await page.locator('button:has-text("Show matching")').click();
    await until(async () => (await text()).includes("1 movie category shown."), "bulk show notice missing");
    // Temporary directories are named vod-*, and earlier checks may leave one behind (a response they never read to
    // the end). So only directories that appear during this request count, and each one is described on failure.
    const vodDirs = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("vod-"));
    const dirsBefore = new Set(vodDirs());
    try {
      const res = await fetch(`${B}/player_api.php?${tvq()}&action=get_vod_streams&category_id=78`);
      const reader = res.body.getReader();
      let read = "complete";
      try {
        for (;;) if ((await reader.read()).done) break;
      } catch {
        read = "broke off";
      }
      expect(read === "broke off", "a broken list reached the TV as if it were complete");
      await new Promise((r) => setTimeout(r, 500));
      const pid = appPid();
      const openFiles = fs.readdirSync(`/proc/${pid}/fd`).map((fd) => { try { return fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { return ""; } });
      const leftFd = openFiles.filter((f) => /\/vod-[^/]*\/list-\d+\.json$/.test(f));
      expect(leftFd.length === 0, `still open: ${leftFd.join(", ")}`);
      const leftDirs = vodDirs().filter((n) => !dirsBefore.has(n));
      const describeDir = (n) => {
        try {
          const dir = join(os.tmpdir(), n);
          const age = ((Date.now() - fs.statSync(dir).mtimeMs) / 1000).toFixed(1);
          const files = fs.readdirSync(dir).map((f) => `${f} ${fs.statSync(join(dir, f)).size} B`);
          return `${n} (age ${age} s, files: ${files.join(", ") || "none"})`;
        } catch (err) {
          return `${n} (gone while reading: ${err.code})`;
        }
      };
      if (leftDirs.length) console.log(`[vod-dirs] left by the broken list: ${leftDirs.map(describeDir).join("; ")}`);
      expect(leftDirs.length === 0, `temporary directories left: ${leftDirs.map(describeDir).join("; ")}`);
      return "the answer broke off; file, parser and directory closed";
    } finally {
      await page.goto(`${B}/admin/sources/${alice}/vod?kind=films&q=${encodeURIComponent("US| MOVIES BROKEN")}`);
      await page.locator('button:has-text("Hide matching")').click();
      await until(async () => (await text()).includes("1 movie category hidden."), "bulk hide notice missing");
    }
  });
  await step("Episodes play after a restart without opening their series again; a hidden series still answers 404", async () => {
    // Opening a series in the app is what teaches the hub its episodes; the restart then has to keep them.
    await tvJson("get_series_info", "&series_id=6001");
    await tvJson("get_series_info", "&series_id=6002");
    await restartApp();
    const shown = await tvPlay(`/series/${living.username}/${living.password}/9001.mkv`);
    expect(shown.status() === 302 && (shown.headers()["location"] ?? "").startsWith(`${PROV}/series/alice/pw1/9001.mkv`), `shown episode after restart -> ${shown.status()}`);
    expect((await tvPlay(`/series/${living.username}/${living.password}/9101.mkv`)).status() === 404, "hidden series episode played");
    // The episode's start is written in the background, slowly on a just-restarted app. Wait for it to land, or it
    // can land after the film start in the next step and replace it there.
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}`);
      return (await page.locator("main").innerText()).includes("Series: Show One");
    }, "episode start not recorded", 15_000);
    return "shown episode 302 after the restart; hidden episode 404";
  });

  await step("Plays: shown films and episodes redirect to the provider; hidden or unknown ones are 404; bad login 401", async () => {
    const { username: u, password: p } = living;
    const movie = await tvPlay(`/movie/${u}/${p}/5001.mkv`);
    expect(movie.status() === 302 && (movie.headers()["location"] ?? "").startsWith(`${PROV}/movie/alice/pw1/5001.mkv`), `shown film -> ${movie.status()}`);
    // The start is written in the background, and the page shows only the player's last channel. Wait for the
    // film's start to show before the episode plays: a later start replaces it, and which of the two background
    // writes lands last is a race. The hidden, unknown and bad-login requests below are refused before any start
    // is recorded, so nothing after this wait can replace it.
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}`);
      return (await page.locator("main").innerText()).includes("Movie: Action Film");
    }, "play not recorded as Movie: Action Film", 15_000);
    expect((await tvPlay(`/movie/${u}/${p}/5002.mkv`)).status() === 404, "hidden film played");
    const ep = await tvPlay(`/series/${u}/${p}/9001.mkv`);
    expect(ep.status() === 302 && (ep.headers()["location"] ?? "").startsWith(`${PROV}/series/alice/pw1/9001.mkv`), `shown episode -> ${ep.status()}`);
    expect((await tvPlay(`/series/${u}/${p}/9101.mkv`)).status() === 404, "episode of a hidden series played");
    expect((await tvPlay(`/movie/${u}/${p}/7777.mkv`)).status() === 404, "unknown film played");
    expect((await tvPlay(`/movie/${u}/wrong/5001.mkv`)).status() === 401, "bad password not refused");
    return "302 for shown, 404 for hidden and unknown, 401 bad login; start recorded";
  });
  await step("A stored film plays with no info request on a start or a seek, and while the provider's API is down", async () => {
    const { username: u, password: p } = living;
    const play = (id) => tvPlay(`/movie/${u}/${p}/${id}.mkv`);
    const redirected = (r, id) => r.status() === 302 && (r.headers()["location"] ?? "").startsWith(`${PROV}/movie/alice/pw1/${id}.mkv`);
    // 5001 and 5003 were listed above, so each has a stored row: a start and two seeks each, none of them asks for info.
    await providerInfos(true);
    for (const id of ["5001", "5003"]) for (let i = 0; i < 3; i++) expect(redirected(await play(id), id), `film ${id} play ${i + 1} not redirected`);
    const asked = await providerInfos(true);
    expect(asked.length === 0, `provider info asked on plays of listed films: ${asked.join(", ")}`);
    // The API down: a stored film still redirects to its stream link.
    await fetch(`${PROV}/__fail?on=1`);
    try {
      expect(redirected(await play("5003"), "5003"), "stored film didn't play with the API down");
      // Not stored yet, so its info is needed, and the API is down: refused, as before the table existed.
      expect((await play("5004")).status() === 404, "unstored film played with the API down");
    } finally {
      await fetch(`${PROV}/__fail?on=0`);
    }
    // Back up: the first play of the unlisted film asks once and stores it; its later plays ask nothing.
    await providerInfos(true);
    for (let i = 0; i < 3; i++) expect(redirected(await play("5004"), "5004"), `unlisted film play ${i + 1} not redirected`);
    const askedOnce = await providerInfos(true);
    expect(JSON.stringify(askedOnce) === JSON.stringify(["5004"]), `info asked for the unlisted film: ${JSON.stringify(askedOnce)}`);
    return "listed films: 6 plays, no info request; API down: stored film plays, unstored 404; unlisted: one info request, then none";
  });
  await step("Provider fails on films and series: the TV's answers, the sync message and the app's log keep the provider's login and server address out", async () => {
    const { username: u, password: p } = living;
    // What must not show: alice's provider login and the fake provider's address, in each form an error could quote it.
    const hidden = [["username", "alice"], ["password", "pw1"], ["server address", PROV], ["server host", new URL(PROV).host]];
    const leaks = (s) => hidden.filter(([, v]) => s.includes(v)).map(([what]) => what);
    const from = appLog().length;
    const answers = [];
    await fetch(`${PROV}/__fail?on=1`);
    try {
      const paths = [
        [`/player_api.php?${tvq()}&action=get_vod_streams&category_id=11`, "[]"],
        [`/player_api.php?${tvq()}&action=get_series&category_id=21`, "[]"],
        [`/player_api.php?${tvq()}&action=get_vod_info&vod_id=5001`, "{}"],
        [`/player_api.php?${tvq()}&action=get_series_info&series_id=6001`, "{}"],
        [`/movie/${u}/${p}/5001.mkv`, null],
      ];
      for (const [path, empty] of paths) {
        // A redirect's Location is the provider's stream link, which the TV needs; only the body is checked for it.
        const r = await admin.request.get(`${B}${path}`, { maxRedirects: 0, failOnStatusCode: false });
        const body = await r.text();
        answers.push(`${path} -> ${r.status()} ${body}`);
        if (empty) expect(body.trim() === empty, `${path} answered ${body.slice(0, 80)} instead of ${empty}`);
      }
      // The channel sync reads the film and series categories too: its message is stored and shown on the playlist page.
      // Only that message is compared: the page also lists the server addresses, which an admin is meant to see.
      const syncMessage = () => page.locator("main").getByText(/categories not updated/).first().innerText().catch(() => "");
      await page.click('button:has-text("Sync channels now")');
      let message = "";
      await until(async () => {
        await page.goto(`${B}/admin/sources/${alice}`);
        message = await syncMessage();
        return /categories not updated/.test(message);
      }, "sync didn't report the failed categories", 60_000);
      answers.push(message);
    } finally {
      await fetch(`${PROV}/__fail?on=0`);
    }
    await new Promise((r) => setTimeout(r, 1000));
    const logs = appLog().slice(from);
    expect(/\[vod\] get_vod_streams/.test(logs), "the failing list didn't reach the app log, so nothing was checked");
    const inAnswers = leaks(answers.join("\n"));
    expect(inAnswers.length === 0, `provider ${inAnswers.join(", ")} in a TV answer or the sync message`);
    const inLog = leaks(logs);
    expect(inLog.length === 0, `provider ${inLog.join(", ")} in the app log`);
    expect(!logs.includes("username=") && !logs.includes("password="), "login parameters in the app log");
    return "lists empty, info {}, sync message and app log without the login or server address";
  });
  await step("Films & series off: a sync doesn't read their categories, so its log has no note about them", async () => {
    // Failing films & series answers make a note if the sync asks for them; with the switch off it must not ask.
    await playlistVod(false);
    await fetch(`${PROV}/__fail?on=1`);
    try {
      const newestRow = () => page.locator("details table.dense tbody tr").first();
      const newestStart = () => newestRow().locator("td").first().getAttribute("title").catch(() => null);
      await page.goto(`${B}/admin/sources/${alice}`);
      const before = await newestStart();
      await page.click('button:has-text("Sync channels now")');
      let row = "";
      let status = "";
      let seen = "";
      await until(async () => {
        await page.goto(`${B}/admin/sources/${alice}`);
        const start = await newestStart();
        seen = `newest start ${start} (before ${before})`;
        if (!start || start === before) return false;
        // The status cell alone: the row's text runs its cells together.
        status = ((await newestRow().locator("td").nth(2).textContent()) ?? "").trim();
        row = ((await newestRow().textContent()) ?? "").replace(/\s+/g, " ");
        seen += `; status ${status}`;
        return status === "OK" || status === "ERROR";
      }, "x", 60_000).catch((err) => { throw new Error(`the sync didn't finish: ${seen}`); });
      expect(status === "OK", `sync did not finish OK (status ${status}): ${row.slice(0, 200)}`);
      expect(!/categories not updated/.test(row), `the sync with films & series off still noted: ${row.slice(0, 200)}`);
      return "sync OK, no film or series category note";
    } finally {
      await fetch(`${PROV}/__fail?on=0`);
      await playlistVod(true);
    }
  });
  await linuxStep("Films and series stream through the hub under a 300 MB peak: 186,000 films and 50,000 series", async () => {
    // The app process's peak resident memory (VmHWM) during one request. The peak is reset just before the request, so
    // `growth` is what the request needed on top of the level before it. (The JS heap doesn't show buffers or the
    // allocator's own pages, so a buffered answer passed it.)
    // The app pid is read each time: the check restarts the app (below), so a pid taken once would go stale.
    const procKb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(fs.readFileSync(`/proc/${appPid()}/status`, "utf8"))[1]) / 1024;
    const clearRefs = () => fs.writeFileSync(`/proc/${appPid()}/clear_refs`, "5");
    async function peakFor(categoryId, count, action = "get_vod_streams") {
      clearRefs();
      // VmHWM right after the reset is the RSS at that moment (the base); the request's peak is at least this.
      const base = procKb("VmHWM");
      const res = await fetch(`${B}/player_api.php?${tvq()}&action=${action}&category_id=${categoryId}`);
      expect(res.ok, `list ${categoryId} HTTP ${res.status}`);
      const reader = res.body.getReader();
      const chunks = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      const peak = procKb("VmHWM");
      const body = Buffer.concat(chunks);
      const items = JSON.parse(body.toString("utf8"));
      expect(items.length === count, `list ${categoryId} has ${items.length} items, expected ${count}`);
      return { base, peak, growth: peak - base, mb: body.length / 1048576 };
    }
    // Show the small list on the picker for the duration of the check; hidden again afterwards.
    const showFilms = async (name, hide, kind = "films") => {
      await page.goto(`${B}/admin/sources/${alice}/vod?kind=${kind}`);
      await page.locator("tr", { hasText: name }).locator(`button:has-text("${hide ? "Hide" : "Show"}")`).click();
      await until(async () => (await page.locator("tr", { hasText: name }).locator(`button:has-text("${hide ? "Show" : "Hide"}")`).count()) === 1, `${name} not ${hide ? "hidden" : "shown"}`);
    };
    // Limit on the app process's own peak (VmHWM), not the container's cgroup total. The cgroup peak also counts page
    // cache from the spooled list file, up to about 417 MB here, which the app doesn't hold and the kernel reclaims
    // under pressure, so it would fail a healthy app. Real VmHWM peaks are about 160–210 MB (worst 209 MB); a list
    // buffered whole in memory peaked at about 522 MB, so it still fails. install/docker-compose.yml caps the app at
    // 448 MB, and 300 MB leaves margin for what this check can't see.
    const PEAK_LIMIT_MB = 300;
    try {
      await showFilms("US| SERIES HUGE", false, "series");
      await showFilms("US| MOVIES SMALL", false);
      // The app has run the earlier checks (guide refreshes, syncs), and the allocator keeps what they freed. So every
      // run starts a new app process (same database and provider) right before its one measured request, and waits
      // until /api/health answers. The base is then what a just-started server holds, and the first list request after
      // the start is what gets measured (no warm-up, as a restarted server would see it). The 300 MB limit applies to
      // every run, not to a median.
      const runs = { big: [], series: [] };
      const logRun = (kind, i, r) => console.log(`[peak] ${kind} run ${i + 1} (fresh app): base ${r.base.toFixed(1)} MB, peak (VmHWM) ${r.peak.toFixed(1)} MB, growth ${r.growth.toFixed(1)} MB`);
      for (let i = 0; i < 3; i++) {
        await restartApp();
        runs.big.push(await peakFor("99", 186000));
        logRun("films", i, runs.big[i]);
        await restartApp();
        runs.series.push(await peakFor("23", 50000, "get_series"));
        logRun("series", i, runs.series[i]);
      }
      const each = (rs, key) => rs.map((r) => r[key].toFixed(1)).join(" / ");
      const worstBig = Math.max(...runs.big.map((r) => r.peak));
      const worstSer = Math.max(...runs.series.map((r) => r.peak));
      expect(worstBig < PEAK_LIMIT_MB, `186,000 films: peak ${worstBig.toFixed(0)} MB in a fresh app (runs: ${each(runs.big, "peak")}; limit ${PEAK_LIMIT_MB} MB)`);
      expect(worstSer < PEAK_LIMIT_MB, `50,000 series: peak ${worstSer.toFixed(0)} MB in a fresh app (runs: ${each(runs.series, "peak")}; limit ${PEAK_LIMIT_MB} MB)`);
      return `186,000 films, 3 fresh app runs (${runs.big[0].mb.toFixed(0)} MB JSON): base ${each(runs.big, "base")}, peak ${each(runs.big, "peak")}, growth ${each(runs.big, "growth")} MB; ` +
        `50,000 series, 3 fresh app runs: base ${each(runs.series, "base")}, peak ${each(runs.series, "peak")}, growth ${each(runs.series, "growth")} MB; limit ${PEAK_LIMIT_MB} MB peak per run`;
    } finally {
      await showFilms("US| SERIES HUGE", true, "series").catch(() => {});
      await showFilms("US| MOVIES SMALL", true).catch(() => {});
    }
  });
  await step("Per-TV switch: off hides films and series from that TV at once; on brings them back", async () => {
    await livingVod(false);
    expect((await tvJson("get_vod_categories")).length === 0, "films still offered with the TV's switch off");
    expect((await tvPlay(`/movie/${living.username}/${living.password}/5001.mkv`)).status() === 404, "film played with the TV's switch off");
    await livingVod(true);
    await shot("vod-player-switch");
    expect((await tvJson("get_vod_categories")).length === 2, "films not back with the TV's switch on");
    return "off and on again";
  });
  await step("Films & series steps: the Overview shows all three done; a new player gets them; Turn on for all players", async () => {
    const steps = page.locator("#films");
    await page.goto(`${B}/admin/sources/${alice}`);
    const done = await steps.innerText();
    expect(done.includes("1 of 1 player on") && (await steps.locator("li.done").count()) === 3, `steps not all done: ${done}`);
    await shot("vod-steps-done");
    // A new player on a playlist with films & series on gets them, without anyone finding its own switch.
    await page.goto(`${B}/admin/sources/${alice}/players`);
    await page.locator('input[aria-label="Player name"]').fill("Kitchen");
    await Promise.all([page.waitForURL(/ok=login/), page.locator('button:has-text("+ Add player")').click()]);
    const kitchen = () => page.locator(".player-row", { has: page.locator("strong", { hasText: /^Kitchen$/ }) });
    try {
      let row = "";
      await until(async () => {
        await page.goto(`${B}/admin/sources/${alice}/players`);
        row = (await kitchen().innerText()).replace(/\s+/g, " ");
        return (await kitchen().locator(".badge", { hasText: "Movies & series" }).count()) === 1;
      }, "a new player didn't get movies & series").catch((err) => { throw new Error(`${err.message}: ${row}`); });
      await kitchen().locator('button[aria-label*="ogin and details for Kitchen"]').click();
      // Off for Kitchen: the Players tab and the Overview say a player is missing them, and one button fixes it.
      await kitchen().locator('button:has-text("Turn off for this player")').click();
      await until(async () => {
        await page.goto(`${B}/admin/sources/${alice}/players`);
        return (await text()).includes("Kitchen doesn't get movies & series yet.");
      }, "the Players tab doesn't say a player is missing movies & series");
      await shot("vod-players-missing");
      await page.goto(`${B}/admin/sources/${alice}`);
      expect((await steps.innerText()).includes("1 of 2 players on"), "the Overview doesn't count the player that's off");
      await shot("vod-steps-player-off");
      await Promise.all([page.waitForURL(/ok=vodAll/), steps.locator('button:has-text("Turn on for all players")').click()]);
      expect((await steps.innerText()).includes("2 of 2 players on"), "Turn on for all players left a player off");
    } finally {
      await page.goto(`${B}/admin/sources/${alice}/players`);
      await page.locator('summary[aria-label="More actions for Kitchen"]').click();
      await kitchen().locator('button:has-text("Revoke (stops working now)")').click();
      await until(async () => (await kitchen().locator(".status", { hasText: "Revoked" }).count()) === 1, "Kitchen not revoked");
      await page.locator('summary[aria-label="More actions for Kitchen"]').click();
      await kitchen().locator('button.menu-item:has-text("Delete")').click();
      await until(async () => (await kitchen().count()) === 0, "Kitchen not deleted");
    }
    return "three steps done; new player on; 1 of 2 shown on both pages; all players on";
  });
  await step("Playlist switch off hides films and series from every TV on it; back on restores them", async () => {
    await playlistVod(false);
    expect((await tvJson("get_vod_categories")).length === 0, "films offered with the playlist off");
    await playlistVod(true);
    expect((await tvJson("get_vod_categories")).length === 2, "films not back with the playlist on");
    return "off and on again";
  });
  await step("Playlist films & series off: a channel sync asks for no film or series categories; on again reads them at once", async () => {
    await playlistVod(false);
    try {
      await providerLists(true);
      await providerSyncs(true);
      await page.goto(`${B}/admin/sources/${alice}`);
      await page.click('button:has-text("Sync channels now")');
      await until(async () => (await providerSyncs()).includes("alice"), "the sync didn't reach the channel list", 60_000);
      const asked = (await providerLists(true)).filter((c) => /categories$|categories:/.test(c));
      expect(asked.length === 0, `film or series categories asked with the switch off: ${asked.join(", ")}`);
    } finally {
      await playlistVod(true);
    }
    const read = await providerLists(true);
    expect(read.includes("get_vod_categories:*") && read.includes("get_series_categories:*"), `switching on didn't read both lists at once: ${read.join(", ")}`);
    return "sync with the switch off: no category request; switching on: both lists read";
  });
  await step("A film or series category list that doesn't parse doesn't mark the playlist's mirror Failing", async () => {
    // Switching on reads both category lists at once, and nothing after it reads a channel list that would clear a
    // failure: so a broken answer here is what the mirror would show, if the category calls wrote its health.
    await playlistVod(false);
    await fetch(`${PROV}/__badcats?on=1`);
    try {
      await providerLists(true);
      await playlistVod(true);
      const asked = await providerLists(true);
      expect(asked.includes("get_vod_categories:*") && asked.includes("get_series_categories:*"), `the category lists weren't asked: ${asked.join(", ")}`);
      await page.goto(`${B}/admin/sources/${alice}`);
      const failing = await page.locator("span.status.error", { hasText: "Failing" }).count();
      expect(failing === 0, `${failing} server address(es) marked Failing after a broken category answer`);
    } finally {
      await fetch(`${PROV}/__badcats?on=0`);
    }
    return "both category lists answered broken; no server address marked Failing";
  });
  await step("A series whose info has no category is filed under its list's category, so its episodes play", async () => {
    // Show Three (6003) is in category 22; its info comes without category_id, so only the series list says where it is.
    await page.goto(`${B}/admin/sources/${alice}/vod?kind=series`);
    await page.locator("tr", { hasText: "UK| SERIES COMEDY" }).locator('button:has-text("Show")').click();
    await until(async () => (await page.locator("tr", { hasText: "UK| SERIES COMEDY" }).locator('button:has-text("Hide")').count()) === 1, "series comedy not shown");
    try {
      const list = await tvJson("get_series", "&category_id=22");
      expect(list.some((x) => String(x.series_id) === "6003"), "Show Three not in its category's list");
      const info = await tvJson("get_series_info", "&series_id=6003");
      expect(Object.keys(info.info ?? {}).length > 0, "Show Three's info came back empty without its category");
      expect(JSON.stringify(info.episodes ?? {}).includes('"9201"'), "Show Three's episode is missing from its info");
      const play = await tvPlay(`/series/${living.username}/${living.password}/9201.mkv`);
      expect(play.status() === 302 && (play.headers()["location"] ?? "").startsWith(`${PROV}/series/alice/pw1/9201.mkv`), `episode 9201 -> ${play.status()}`);
    } finally {
      await page.goto(`${B}/admin/sources/${alice}/vod?kind=series`);
      await page.locator("tr", { hasText: "UK| SERIES COMEDY" }).locator('button:has-text("Hide")').click();
      await until(async () => (await page.locator("tr", { hasText: "UK| SERIES COMEDY" }).locator('button:has-text("Show")').count()) === 1, "series comedy not hidden again");
    }
    return "info without category filed under 22 from the list; episode redirects";
  });

  await step("TV Tender apps (Settings, off by default): a player's setup code works once for its login; cancel and off stop it", async () => {
    const setup = (code) => admin.request.post(`${B}/api/tv/setup`, { data: { code } });
    const health = async () => (await (await admin.request.get(`${B}/api/health`)).json());
    const saveApps = async (on, ok) => {
      await page.goto(`${B}/admin/settings#apps`);
      const sw = page.locator('input[name="tvApps"]');
      if (on) await sw.check(); else await sw.uncheck();
      await page.locator('form:has(input[name="tvApps"])').getByRole("button", { name: "Save" }).click();
      await page.waitForURL(new RegExp(`ok=${ok}`));
    };
    const openLiving = async () => {
      await page.goto(`${B}/admin/users`);
      const row = playerRow("Mom", "Living room");
      if (!(await row.locator(".row-detail").isVisible())) await row.locator('button[aria-label*="ogin and details"]').click();
      return row;
    };
    const createCode = async () => {
      const row = await openLiving();
      await Promise.all([page.waitForURL(/ok=appCode&/), row.getByRole("button", { name: "Create setup code" }).click()]);
      const box = playerRow("Mom", "Living room").locator(".app-setup");
      await box.locator(".big").waitFor();
      return { code: (await box.locator(".big").innerText()).trim(), message: await box.locator("pre").innerText() };
    };

    // Off: nothing on People, the endpoint refuses, health doesn't say what it is.
    expect(!(await health()).app, "health names the app while TV Tender apps are off");
    expect((await setup("AAAA-AAAA")).status() === 404, "setup endpoint answers while off");
    await page.goto(`${B}/admin/settings#apps`);
    expect(!(await page.locator('input[name="tvApps"]').isChecked()), "TV Tender apps on by default");
    let row = await openLiving();
    expect((await row.locator(".app-setup").count()) === 0, "setup box shown while off");

    await saveApps(true, "appsOn");
    await page.locator("#apps").scrollIntoViewIfNeeded();
    await shot("10e-settings-apps");
    // How to has the app's own steps now.
    await page.goto(`${B}/admin/help`);
    expect(/With TV Tender Player/.test(await text()) && /6976989/.test(await text()) && /With another app/.test(await text()), "How to: no TV Tender Player steps while on");
    await shot("07b-help-tv-tender-apps");
    const h = await health();
    expect(h.app === "tvtender" && h.version, `health: ${JSON.stringify(h)}`);

    let { code, message } = await createCode();
    expect(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(code), `code looks wrong: ${code}`);
    expect(message.includes(`Setup code: ${code}`) && /Server address: \S+/.test(message), `message: ${message}`);
    await playerRow("Mom", "Living room").locator(".app-setup").scrollIntoViewIfNeeded();
    await shot("05c-people-setup-code");

    expect((await setup(code.replace(/.$/, (c) => (c === "2" ? "3" : "2")))).status() === 400, "a wrong code worked");
    // Typed sloppily: lower case, no dash, spaces.
    const res = await setup(` ${code.toLowerCase().replace("-", "")} `);
    expect(res.status() === 200, `setup ${res.status()}`);
    const got = await res.json();
    expect(got.username === living.username && got.password === living.password && got.name === "Living room" && got.server, `setup gave ${got.username} / ${got.name}`);
    expect((await setup(code)).status() === 400, "a used code worked again");
    await openLiving();
    expect((await playerRow("Mom", "Living room").getByRole("button", { name: "Create setup code" }).count()) === 1, "used code still shown");

    // Cancel.
    ({ code } = await createCode());
    await Promise.all([page.waitForURL(/ok=appCodeCancelled/), playerRow("Mom", "Living room").getByRole("button", { name: "Cancel code" }).click()]);
    expect((await setup(code)).status() === 400, "a cancelled code worked");

    // Turning the switch off cancels unused codes; turning it back on doesn't bring them back.
    ({ code } = await createCode());
    await saveApps(false, "appsOff");
    expect((await setup(code)).status() === 404, "setup answers after turning off");
    await saveApps(true, "appsOn");
    expect((await setup(code)).status() === 400, "a code from before turning off still works");
    await saveApps(false, "appsOff");
    return `code ${code.slice(0, 2)}…: login handed over once; wrong, used, cancelled and switched-off codes refused`;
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
    await until(async () => /hidden on the playlist/.test(await innerTextOf(page.locator(".cl-results"))), "BBC One not offered");
    await page.locator(".cl-results li", { hasText: "BBC One" }).getByRole("button", { name: /Add/ }).click();
    // Move BBC One above NHL Network. On phones the ↑ ↓ buttons are in the ⋯ menu.
    if (phone) {
      expect(!(await page.getByRole("button", { name: "Move BBC One up" }).isVisible()), "↑ shown on a phone");
      await page.getByRole("button", { name: "More moves for BBC One" }).click();
      await page.getByRole("menuitem", { name: "Move up" }).click();
    } else {
      await page.getByRole("button", { name: "Move BBC One up" }).click();
    }
    expect((await page.locator(".count-pill").innerText()).startsWith("5 /"), "count isn't 5");
    await shot("14-channel-list");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => /Saved\. Living room gets these 5 channels/.test(await noticeNow()), "not saved");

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
    await until(async () => /Loaded 5 channels from backup\.m3u/.test(await noticeNow()), `not loaded: ${await notice()}`);
    expect((await page.locator(".cl-heading-name").inputValue()) === "Sports", "heading not restored");
    // The file holds exactly the saved list, so there is nothing new to save.
    expect(/All saved/.test(await page.locator(".cl-save-state").innerText()), "loaded list differs from the saved one");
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
    await until(async () => /3 selected/.test(await innerTextOf(page.locator(".cl-selbar"))), "range select");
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
    await until(async () => /gets the playlist's channels again/.test(await noticeNow()), "not switched back");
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
      return /1 watched channel has no guide/.test(await innerTextOf(page.locator(".msgbar")));
    }, "no watched-without-guide message", 20_000).catch(async (e) => {
      throw new Error(`${e.message}. Page: ${(await text()).slice(0, 400).replace(/\s+/g, " ")}`);
    });
    const first = await page.locator("table.dense tbody tr").first().innerText();
    expect(/NHL Network/.test(first) && /Watched once/.test(first), `first No guide row: ${first}`);
    await shot("11b-guide-watched");
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    expect(/1 watched without a guide/.test(await page.locator("#guide").innerText()), "playlist page doesn't flag it");
    // Matched tab: the fake guide has "<name> Live" on now for every channel.
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}/guide?show=matched`);
      return /Now: CNN Live · \d+ min left/.test(await innerTextOf(page.locator("table.dense")));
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
  await step("Guide: Hide channel takes it off TVs and leaves the row with an Undo; a sync keeps it hidden; Show on the Hidden tab brings it back", async () => {
    const guide = `${B}/admin/sources/${alice}/guide`;
    const q = `username=${living.username}&password=${living.password}`;
    const onTv = async () => (await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json()).some((s) => s.name === "ESPN");
    const plays = async () => (await admin.request.get(`${B}/live/${living.username}/${living.password}/103.ts`, { maxRedirects: 0 })).status();
    const row = page.locator("table.dense tbody tr").filter({ hasText: /^\s*ESPN/ });
    const more = row.locator('summary[aria-label^="More for"]');
    const hide = async () => {
      await more.click();
      await row.getByRole("button", { name: "Hide channel" }).click();
      await row.getByRole("button", { name: "Undo" }).waitFor();
    };
    await page.goto(`${guide}?show=all`);
    expect((await page.locator(".tabs a", { hasText: "Hidden" }).count()) === 0, "Hidden tab with nothing hidden");
    expect((await onTv()) && (await plays()) === 302, "ESPN isn't on the TV to start with");
    const rows = await page.locator("table.dense tbody tr").count();
    await hide();
    expect(!(await onTv()), "still on the TV");
    expect((await plays()) === 404, `a hidden channel still plays: ${await plays()}`);
    expect((await page.locator("table.dense tbody tr").count()) === rows, "the list jumped");
    await shot("11d-guide-hide-channel");
    await row.getByRole("button", { name: "Undo" }).click();
    await until(onTv, "Undo didn't bring it back");
    await more.waitFor();
    // Saving fails: the row goes back to how it was and says so.
    const fail = (route) => (route.request().method() === "POST" ? route.abort() : route.continue());
    await page.route(/\/guide/, fail);
    await more.click();
    await row.getByRole("button", { name: "Hide channel" }).click();
    await page.getByText("Couldn't save that. Try again.").waitFor({ timeout: 5000 });
    await page.unroute(/\/guide/, fail);
    // That failure is ours, not the app's.
    const ours = problems.findIndex((x) => x.includes("/guide?show=all") && x.includes("ERR_FAILED"));
    if (ours >= 0) problems.splice(ours, 1);
    expect(await onTv(), "hidden although saving failed");
    await hide();
    // Hidden through a sync.
    await providerSyncs(true);
    await page.goto(`${B}/admin/sources/${alice}`);
    await page.getByRole("button", { name: "Sync channels now" }).click();
    await until(async () => (await providerSyncs()).length > 0, "no sync", 20_000);
    await until(async () => {
      await page.goto(`${guide}?show=hidden`);
      return (await page.getByRole("button", { name: "Sync channels now" }).count()) === 1;
    }, "sync didn't end", 30_000);
    expect(!(await onTv()), "the sync showed it again");
    expect(/^Hidden\s*1$/.test(await page.locator(".tabs a.active").innerText()), "Hidden tab wrong");
    await shot("11e-guide-hidden");
    await row.getByRole("button", { name: "Show" }).click();
    await until(onTv, "Show didn't bring it back");
    await row.waitFor({ state: "detached" });
    return "off the TV and its play link, back with Undo and with Show; kept through a sync; a failed save says so";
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
  await step("A feed's times can be shifted: TVs get the programs moved", async () => {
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
      await page.locator("#guide").getByRole("button", { name: "Save" }).click();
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
    await nhl.locator('summary[aria-label^="More for"]').click();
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
  await step("Showing a category: a quick guide update gives its channels programs, no full refresh", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    const xmltv = async () => (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    const count = (re) => (appLog().match(re) ?? []).length;
    const setUk = async (label) => {
      await page.goto(`${B}/admin/sources/${alice}/categories?q=UK`);
      await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator(`button:has-text("${label}")`).click();
      const other = label === "Show" ? "Hide" : "Show";
      await until(async () => {
        await page.reload();
        return (await page.locator("tr", { hasText: "UK| ENTERTAINMENT" }).locator(`button:has-text("${other}")`).count()) === 1;
      }, `not ${label === "Show" ? "shown" : "hidden"}`);
    };
    expect(!(await xmltv()).includes("<title>BBC One Live</title>"), "BBC One already on the TV");
    // Guide requests are checked every 2 s here instead of every 15 min, so the check doesn't wait for the scheduler.
    await restartApp({ GUIDE_CHECK_MS: "2000", GUIDE_REQUEST_DEBOUNCE_MS: "1000" });
    try {
      const full = count(/\[guide\] refresh done/g);
      const quick = count(/\[guide\] quick update in/g);
      await setUk("Show");
      await until(async () => count(/\[guide\] quick update in/g) > quick && (await xmltv()).includes("<title>BBC One Live</title>"), "no quick update with BBC One's programs", 60_000);
      expect(count(/\[guide\] refresh done/g) === full, "a full refresh ran");
      await page.goto(`${B}/admin/guides`);
      await shot("11e-guide-quick-update");
      await setUk("Hide"); // back, for the checks that follow
      await until(async () => !(await xmltv()).includes("<title>BBC One Live</title>"), "BBC One still on the TV", 30_000);
    } finally {
      await restartApp();
    }
    const line = /\[guide\] quick update in \d+s \(([\d,]+) programs added\)/.exec(appLog())?.[1];
    return `UK| ENTERTAINMENT shown: quick update (${line ?? "?"} programs added), BBC One Live on the TV, no full refresh; hidden again`;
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
      return /Streams in use\s+1 of 2/.test(await innerTextOf(page.locator(".stat-tile", { hasText: "Streams in use" })));
    }, "playlist page doesn't show 1 of 2 in use", 20_000);
    // Both in use when the TV starts another channel: the alert names it.
    await admin.request.get(`${PROV}/__active?n=2`);
    await play(102);
    let body = "";
    await until(async () => {
      await page.goto(`${B}/admin/alerts`);
      body = await innerTextOf(page.locator("main"));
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
    expect(!/All streams were in use/.test(await page.locator("main").innerText().then((t) => t.split("Fixed in the last 7 days")[0])), "alert still open after turning the rule off");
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
  await step("Sports settings: favorite team listed first, event guide from the schedule", async () => {
    await page.locator("details#settings > summary").click();
    await page.locator("input[name=eventGuide]").check();
    await page.locator("details.team-league > summary", { hasText: "NHL" }).click();
    await page.locator("label", { hasText: "Florida Panthers" }).locator("input").check();
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForURL(/ok=saved/);
    const fav = (await page.locator("section", { has: page.locator("h2", { hasText: "Your teams" }) }).innerText()).replace(/\s+/g, " ");
    expect(/Florida Panthers at New York Islanders/.test(fav) && /NHL/.test(fav), `favorite game not first: ${fav}`);
    expect(/Event guide on · 1 favorite team/.test(await text()), "settings summary not updated");
    // The event slot's guide now carries the scheduled game: full names, real start, league and network.
    const q = `username=${living.username}&password=${living.password}`;
    const xml = await (await admin.request.get(`${B}/xmltv.php?${q}`)).text();
    expect(xml.includes("<title>Buffalo Bills at New York Jets</title>") && xml.includes("<desc>NFL. TV: CBS.</desc>"), "event guide not from the schedule");
    // Stored programmes keep their episode title, genres and new/rerun marks for the TV app's details.
    expect(
      xml.includes("<title>Live: NHL Hockey</title><sub-title>Florida Panthers at New York Islanders</sub-title><category>Sports</category><category>Hockey</category><new/>") &&
        xml.includes("<sub-title>Boston Bruins at Toronto Maple Leafs</sub-title><category>Sports</category><category>Hockey</category><previously-shown/>"),
      `programme details missing: ${xml.slice(xml.indexOf("NHL Hockey") - 120, xml.indexOf("NHL Hockey") + 300)}`,
    );
    // TV Tender Player asks for tidied titles: episode line out of the title, Live marks as <live/>. Others get them as sent.
    const tidy = await (await admin.request.get(`${B}/xmltv.php?${q}&tidy=1`)).text();
    expect(xml.includes("<title>SportsCenter - Late Edition ᴸᶦᵛᵉ</title>"), "plain guide changed the title");
    expect(
      tidy.includes("<title>SportsCenter</title><sub-title>Late Edition</sub-title><live/>") &&
        tidy.includes("<title>NHL Hockey</title><sub-title>Florida Panthers at New York Islanders</sub-title><category>Sports</category><category>Hockey</category><new/><live/>"),
      `tidied guide wrong: ${tidy.slice(tidy.indexOf("SportsCenter") - 120, tidy.indexOf("SportsCenter") + 500)}`,
    );
    await page.locator("details#settings > summary").click();
    await page.locator("details.team-league > summary", { hasText: "NHL" }).click();
    await shot("13b-sports-settings");
    return "Panthers game under Your teams; Bills vs Jets slot's guide reads Buffalo Bills at New York Jets, NFL. TV: CBS.";
  });
  await step("TV app Sports: games with this TV's channels, live state, top players, favorite team card", async () => {
    const q = `username=${living.username}&password=${living.password}`;
    const streams = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_live_streams`)).json();
    const sports = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_sports`)).json();
    const g = (name) => sports.games.find((x) => x.name === name);
    const names = sports.games.map((x) => x.name).join(" | ");
    // Live games first, with scores, status and the game situation.
    expect(sports.games[0].live && sports.games[1].live, `live games not first: ${names}`);
    const nba = g("Boston Celtics at New York Knicks");
    expect(nba?.status === "Q4 5:12" && nba.teams.map((t) => t.score).join() === "88,91", `NBA live game wrong: ${JSON.stringify(nba)}`);
    expect(nba.leaders.map((l) => `${l.team} ${l.name} ${l.value} ${l.stat}`).join() === "BOS J. Tatum 27 PTS,NY J. Brunson 30 PTS" && nba.leaders[0].headshot?.includes("/headshots/"), `NBA leaders: ${JSON.stringify(nba.leaders)}`);
    const mlb = g("New York Yankees at Boston Red Sox");
    expect(JSON.stringify(mlb?.situation) === JSON.stringify({ balls: 2, strikes: 1, outs: 2, bases: [true, false, true], lastPlay: "Devers singled to right." }), `MLB situation: ${JSON.stringify(mlb?.situation)}`);
    // Coming up: team details and the channels by this TV's own ids.
    const nhl = g("Florida Panthers at New York Islanders");
    expect(nhl && !nhl.live && nhl.teams[0].abbr === "FLA" && nhl.teams[0].record === "10-5" && nhl.teams[0].color === "041e42" && nhl.venue === "Test Arena", `NHL game: ${JSON.stringify(nhl)}`);
    const espn = streams.find((s) => s.name === "ESPN");
    expect(espn && nhl.channels.some((c) => c.stream_id === espn.stream_id && !c.event), `NHL game not on this TV's ESPN: ${JSON.stringify(nhl.channels)}`);
    const ids = new Set(streams.map((s) => s.stream_id));
    const strays = sports.games.flatMap((x) => x.channels).filter((c) => !ids.has(c.stream_id));
    expect(strays.length === 0, `channels this TV doesn't have: ${JSON.stringify(strays)}`);
    expect(g("Buffalo Bills at New York Jets")?.leaders[0]?.name === "J. Allen", "NFL game leader missing");
    expect(!g("Rider Broncs at UConn Huskies"), "college game with no channel listed");
    // The favorite team's card: record, standing, last result and next game.
    const card = sports.teams.find((t) => t.id === "NHL|fla");
    expect(
      card?.record === "22-9-3" && card.standing === "1st in Atlantic" && card.last?.won === true && card.last.score === "4" && card.last.opponent.abbr === "TB" && card.next?.opponent.abbr === "NYI" && !card.next.home && card.next.tv.join() === "ESPN",
      `team card: ${JSON.stringify(card)}`,
    );
    // A TV's own favorite teams replace the household's; the team list has every league and the household picks.
    const own = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_sports&teams=${encodeURIComponent("NHL|xyz,NBA|nope")}`)).json();
    expect(own.teams.length === 0 && own.games.length === sports.games.length, `own teams not used: ${JSON.stringify(own.teams)}`);
    const choices = await (await admin.request.get(`${B}/player_api.php?${q}&action=get_sports_teams`)).json();
    const panthers = choices.leagues?.find((l) => l.league === "NHL")?.teams.find((t) => t.id === "NHL|fla");
    expect(
      choices.household?.join() === "NHL|fla" && choices.leagues.map((l) => l.league).join() === "NFL,NBA,NHL,MLB" && panthers?.short === "Panthers" && panthers.logo.includes("/nhl/500-dark/fla.png"),
      `team list: ${JSON.stringify({ household: choices.household, panthers })}`,
    );
    // Other players get an empty list for actions they don't know; a wrong password gets auth 0.
    const bad = await (await admin.request.get(`${B}/player_api.php?username=${living.username}&password=wrong&action=get_sports`)).json();
    expect(bad.user_info?.auth === 0, "get_sports without a login");
    return `${sports.games.length} games (${sports.games.filter((x) => x.live).length} live); NHL on ESPN by this TV's id; Panthers card 22-9-3, beat TB 4-2`;
  });
  await step("Home: Mom online, Playlists card, checklist gone", async () => {
    await page.goto(`${B}/admin`);
    const t = await text();
    expect(t.includes("Living room · online"), "Living room not online");
    // The four numbers: this TV is on, every playlist works, some channels have a guide.
    const tile = async (label) => (await page.locator(".stat-tile", { hasText: label }).innerText()).replace(/\s+/g, " ");
    expect(/TVs online now [1-9]\d* of 2/.test(await tile("TVs online now")), await tile("TVs online now"));
    expect(/Playlists working 3 of 3/.test(await tile("Playlists working")), await tile("Playlists working"));
    expect(/Channels with a guide [1-9]\d?%/.test(await tile("Channels with a guide")), await tile("Channels with a guide"));
    expect(!t.includes("Set up your first TV"), "first-setup card still shown");
    expect(/Playlists.*Local plain.*Unassigned/.test(t), "Playlists card missing unassigned Local plain");
    await shot("06-home");
    await page.getByRole("link", { name: "+ Add a person" }).click();
    await page.waitForURL(/add=1/);
    await page.locator("#add-person").waitFor({ state: "visible", timeout: 5000 });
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
    await nhl.locator('summary[aria-label^="More for"]').click();
    await nhl.locator('button:has-text("No guide for this channel")').click();
    await until(async () => {
      await page.goto(`${B}/admin/sources/${alice}/guide?show=manual`);
      return /No guide \(set by you\)/.test(await innerTextOf(page.locator("table.dense")));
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
  await step("One TV's wrong password doesn't shut out the others; a paused playlist says try later", async () => {
    const api = (user, pass) => fetch(`${B}/player_api.php?username=${user}&password=${pass}`);
    let last;
    for (let i = 0; i < 21; i++) last = await api("oldtv", "wrong");
    expect(last.status === 429, `21st wrong try -> ${last.status}`);
    const good = await api(living.username, living.password);
    expect(good.status === 200 && (await good.json()).user_info.auth === 1, "another TV's wrong password shut this one out");
    const setEnabled = async (on) => {
      await page.goto(`${B}/admin/sources/${alice}/settings`);
      await page.locator('input[name="enabled"]').setChecked(on);
      await Promise.all([page.waitForURL(/ok=saved/), page.locator("form", { has: page.locator('input[name="enabled"]') }).getByRole("button", { name: "Save" }).click()]);
    };
    await setEnabled(false);
    try {
      const paused = await api(living.username, living.password);
      expect(paused.status === 503, `paused playlist -> ${paused.status}`);
      const play = await tvPlay(`/live/${living.username}/${living.password}/100.ts`);
      expect(play.status() === 503, `play on a paused playlist -> ${play.status()}`);
      const wrong = await api(living.username, "wrong");
      expect(wrong.status === 200 && (await wrong.json()).user_info.auth === 0, "a wrong password learned that the playlist is paused");
    } finally {
      await setEnabled(true);
    }
    return "429 for the TV with the wrong password only; 503 while paused";
  });
  await step("A provider that suddenly lists far fewer channels: nothing is dropped, a notice and an alert say so", async () => {
    const names = async () => (await tvJson("get_live_streams")).map((s) => s.name).sort().join("|");
    const before = await names();
    const sync = async () => {
      await page.goto(`${B}/admin/sources/${alice}`);
      await page.click('button:has-text("Sync channels now")');
    };
    const shortNotice = () => page.locator(".msgbar", { hasText: "Much shorter channel list" });
    await fetch(`${PROV}/__short?on=1`);
    try {
      await sync();
      await until(async () => { await page.goto(`${B}/admin/sources/${alice}`); return (await shortNotice().count()) === 1; }, "no notice about the short list", 30_000);
      expect(/listed only 3 channels instead of 9/.test(await innerTextOf(shortNotice())), await innerTextOf(shortNotice()));
      await shot("09c-short-list");
      expect((await names()) === before, `the TV's channels changed: ${await names()}`);
      await page.goto(`${B}/admin/alerts`);
      await Promise.all([page.waitForURL(/ok=checked/), page.click('button:has-text("Check now")')]);
      expect(/Alice provider \(.+\) sent a much shorter channel list/.test(await innerTextOf(page.locator("main"))), "no alert about the short list");
      await shot("09d-alert-short-list");
    } finally {
      await fetch(`${PROV}/__short?on=0`);
    }
    await sync();
    await until(async () => { await page.goto(`${B}/admin/sources/${alice}`); return (await shortNotice().count()) === 0; }, "the notice stayed after the full list came back", 30_000);
    expect((await names()) === before, "the TV's channels changed after the full list came back");
    return "3 of 9 listed: all kept, hidden category still hidden; full list back clears it";
  });
  await step("Phone notifications: a TV that can't play is sent to ntfy without names, then with; fixed when something plays", async () => {
    const ntfy = async (q = "") => (await fetch(`${PROV}/__ntfy${q}`)).json();
    const form = () => page.locator("form.settings-form", { has: page.locator('input[name="resolved"]') });
    const save = async (values, ok) => {
      await page.goto(`${B}/admin/settings#phone`);
      for (const [name, v] of Object.entries(values)) {
        if (typeof v === "boolean") await form().locator(`input[name="${name}"]`).setChecked(v);
        else {
          if (!(await form().locator(`input[name="${name}"]`).isVisible())) await form().locator("summary").click();
          await form().locator(`input[name="${name}"]`).fill(v);
        }
      }
      await Promise.all([page.waitForURL(ok), form().getByRole("button", { name: "Save" }).click()]);
    };
    const report = (id, event, extra = "") => tvJson("report", `&stream_id=${id}&event=${event}${extra}`);
    await page.goto(`${B}/admin/settings#phone`);
    expect(!(await form().locator('input[name="enabled"]').isChecked()) && !(await text()).includes("Send a test"), "phone notifications aren't off at first");
    await save({ server: `${PROV}/`, enabled: true }, /ok=ntfyOn/);
    const topic = (await page.locator(".notify-topic code").innerText()).trim();
    expect(/^tvtender-[a-z2-9]{14}$/.test(topic), `topic: ${topic}`);
    await Promise.all([page.waitForURL(/ok=ntfyTest/), page.click('button:has-text("Send a test")')]);
    await shot("10i-settings-phone");
    let got = await ntfy("?clear=1");
    // Only the test: what was already open isn't sent when it's turned on.
    expect(got.length === 1 && got[0].topic === topic && /It works/.test(got[0].message), JSON.stringify(got));

    // A hidden channel (BBC One) and two that fail: not enough yet. The third makes it an alert.
    for (const id of [106, 100, 101]) await report(id, "trouble", "&reason=refused&since=20");
    await new Promise((r) => setTimeout(r, 1500));
    expect((await ntfy()).length === 0, `sent too early: ${JSON.stringify(await ntfy())}`);
    await report(102, "trouble", "&reason=refused&since=20");
    await until(async () => (await ntfy()).length === 1, "nothing sent for a TV that can't play", 15_000);
    got = await ntfy("?clear=1");
    expect(got[0].message === "A TV has a problem playing. Open TV Tender for details." && got[0].priority === 4, JSON.stringify(got));
    expect(!/Mom|Living|CNN|http/.test(JSON.stringify(got)), `names or an address in it: ${JSON.stringify(got)}`);
    await page.goto(`${B}/admin/alerts`);
    const alerts = await innerTextOf(page.locator("main"));
    expect(/Mom's Living room TV can't play channels/.test(alerts) && /3 channels failed: CNN, Fox News and MSNBC\./.test(alerts) && !/BBC/.test(alerts), alerts.replace(/\s+/g, " ").slice(0, 700));
    await shot("09e-alert-playback");
    await page.goto(`${B}/admin/users`);
    const row = playerRow("Mom", "Living room");
    if (!(await row.locator(".row-detail").isVisible())) await row.locator('button[aria-label*="ogin and details"]').click();
    expect(/MSNBC · refused by the provider \(still trying\)/.test((await innerTextOf(row)).replace(/\s+/g, " ")), "the problems aren't in the TV's details");
    await shot("05g-playback-problems");

    // ESPN plays: the TV is fine again.
    await report(103, "ok");
    await until(async () => (await ntfy()).length === 1, "not told it's fixed", 15_000);
    expect((await ntfy("?clear=1"))[0].message === "Fixed: The TV is playing again.", "wrong fixed message");

    // With details: names and a link. The ntfy server refusing shows in Settings, and the alert is sent later.
    await save({ details: true }, /ok=ntfy(#|$)/);
    await ntfy("?fail=1");
    for (const id of [100, 101, 102]) await report(id, "trouble", "&reason=no_answer");
    await until(async () => { await page.goto(`${B}/admin/settings#phone`); await page.reload(); return /The ntfy server refused the message/.test(await text()); }, "a refused message isn't shown", 15_000);
    await ntfy("?fail=0");
    await page.goto(`${B}/admin/alerts`);
    await Promise.all([page.waitForURL(/ok=checked/), page.click('button:has-text("Check now")')]);
    await until(async () => (await ntfy()).length === 1, "not sent after the server came back", 15_000);
    got = await ntfy("?clear=1");
    expect(got[0].title === "Mom's Living room TV can't play channels" && got[0].click?.startsWith(`${B}/admin/users`), JSON.stringify(got));
    await report(103, "ok");
    await until(async () => (await ntfy()).length === 1, "second fixed message missing", 15_000);
    await save({ enabled: false, details: false }, /ok=ntfyOff/);
    await ntfy("?clear=1");
    return "test arrives; 3 failed channels = one message, no names; fixed after ESPN plays; with details names and a link; a refused message is retried";
  });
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
      body = await innerTextOf(page.locator("body"));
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
    // Each row: the name with where the guides come from under it, a bar, and Review matches.
    const row = page.locator(".match-row", { has: page.locator(".match-detail") }).first();
    const [nameBox, linkBox, detailBox] = await Promise.all([".row-name", 'a:has-text("Review matches")', ".match-detail"].map((s) => row.locator(s).boundingBox()));
    expect((phone || (linkBox.x > nameBox.x + nameBox.width && linkBox.y < detailBox.y + detailBox.height)) && detailBox.y > nameBox.y + 10, `row layout: name ${nameBox.y}, link ${linkBox.y}, detail ${detailBox.y}`);
    expect(/from the provider.s guide/.test(await row.locator(".match-detail").innerText()), "no breakdown under the name");
    expect(/[\d,]+ of [\d,]+ channels\s+\d+%/.test(await innerTextOf(row.locator(".match-bar"))), "no coverage bar");
    // Coverage: where the guides come from, per playlist and for all of them.
    const main = await page.locator("main").innerText();
    expect(/Channels with a guide\s+\d+%\s+[\d,]+ of [\d,]+ visible channels\s+From providers\s+[\d,]+\s[\s\S]*From other feeds\s+[\d,]+\s[\s\S]*Name or event shown\s+[\d,]+/.test(main), `no coverage total: ${main.replace(/\s+/g, " ").slice(0, 400)}`);
    await page.goto(`${B}/admin/sources/${alice}#guide`);
    expect(/[1-9]\d* of \d+ visible channels have a guide \(\d+%\)\s*[1-9]\d* from the provider.s guide, \d+ from other feeds \(\d+%\) · 1 more shows its name or event/.test(await page.locator("#guide").innerText()), `playlist coverage line: ${(await page.locator("#guide").innerText()).split("\n")[0]}`);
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
      return /Add this feed/.test(await innerTextOf(card));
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
      return /Add this feed/.test(await innerTextOf(page.locator("#preview")));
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
      expect((await page.locator(".sidebar .nav-busy").count()) === 1, "no spinner on the Guide menu link");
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
    const words = page.locator(".ignore-words");
    const openWords = async () => { if (!(await words.locator("textarea").isVisible())) await words.locator("summary").click(); };
    const save = () => page.locator("#guide").getByRole("button", { name: "Save" }).click();
    await openWords();
    await page.getByLabel("Ignore words, one per line").fill("BACKUP\nNews\n★\nbackup");
    await Promise.all([page.waitForURL(/ok=guide/), save()]);
    expect(/BACKUP · 0 channels/.test(await innerTextOf(words.locator("summary"))), "no count beside Ignore words");
    await openWords();
    const table = await words.locator("table").innerText();
    // On phones each count says " channels" (the table has no header row there).
    expect(/BACKUP\s+0( channels)?\s+not in any channel name/.test(table), `BACKUP row: ${table}`);
    expect(/News\s+\d+( channels?)?\s+Fox News\s+matched as “fox”/.test(table), `News row: ${table}`);
    expect((await page.getByLabel("Ignore words, one per line").inputValue()) === "BACKUP\nNews\n★", "duplicate not dropped");
    expect((await days.inputValue()) === "5" && !(await lib.isChecked()), "days/switch not saved");
    await shot("10b-settings-guide");
    await page.getByLabel("Ignore words, one per line").fill("");
    await days.fill("3");
    await lib.check();
    await save();
    await until(async () => (await words.locator("table").count()) === 0, "list not cleared");
    expect((await days.inputValue()) === "3" && (await lib.isChecked()), "not restored");
    return "5 days + library off saved; 3 words (duplicate dropped), counts and preview shown; restored";
  });
  await step("Settings shows one section at a time: from a link, the list, Back, and a save", async () => {
    const shown = () => page.locator(".settings-body > section").evaluateAll((l) => l.filter((s) => s.offsetParent).map((s) => s.id).join(","));
    const isShown = (id) => until(async () => (await shown()) === id && (await page.locator(".side-tabs a.active").getAttribute("href")) === `#${id}`, `${id} isn't the only section shown`, 10_000);
    await page.goto(`${B}/admin/settings`);
    await isShown("guide");
    await page.goto(`${B}/admin/alerts`);
    await page.getByRole("link", { name: "Alert settings" }).click();
    await page.waitForURL(/settings#alerts/);
    await isShown("alerts");
    // What was typed in one section is still there after a look at another.
    await page.fill('input[name="idleDays"]', "9");
    await page.locator(".side-tabs a", { hasText: "About" }).click();
    await isShown("about");
    await page.goBack();
    await isShown("alerts");
    expect((await page.inputValue('input[name="idleDays"]')) === "9", "typed value lost");
    await page.fill('input[name="idleDays"]', "5");
    await Promise.all([page.waitForURL(/ok=alerts/), page.locator("form.rules").getByRole("button", { name: "Save" }).click()]);
    await isShown("alerts");
    await shot("10-settings-alerts");
    return "guide first; alerts from its link; about and back; alerts again after saving";
  });
  await step("Settings → About shows the version (a test build is a development build)", async () => {
    await page.goto(`${B}/admin/settings#about`);
    const row = await page.locator(".about-table tr", { hasText: "Version" }).innerText();
    expect(/TV Tender \d+\.\d+\.\d+(-[0-9A-Za-z.]+)? \(development build\)/.test(row), `version row: ${row}`); // 0.9.0 or 0.9.0-rc.1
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

  await step("Windows install: Updates links to the new setup.exe; Network points to the outside-access guide", async () => {
    // As windows/launcher.mjs starts it. Restarted back to a Docker install afterwards, whatever happens.
    // A blank page during each restart: an open admin page prefetches links, which fail while the app is down.
    await page.goto("about:blank");
    await restartApp({ TVTENDER_INSTALL: "windows", PUBLIC_URL: "http://192.168.1.50:3100" });
    try {
      await page.goto(`${B}/admin/settings#updates`);
      const link = page.getByRole("link", { name: "Download TV Tender 9.9.0 for Windows" });
      expect((await link.getAttribute("href")) === "https://github.com/tvtender/tvtender/releases/download/v9.9.0/TVTender-9.9.0-setup.exe", `link: ${await link.getAttribute("href")}`);
      expect((await page.locator('input[aria-label="Update command"]').count()) === 0, "the Docker update command is shown on Windows");
      await page.locator("#updates").scrollIntoViewIfNeeded();
      await shot("10e-settings-updates-windows");
      await page.locator(".side-tabs a", { hasText: "Network" }).click();
      const network = await page.locator("#network").innerText();
      expect(network.includes("TVs use http://192.168.1.50:3100") && network.includes("Tailscale"), `network card: ${network}`);
      expect((await page.locator("#network a", { hasText: "Change" }).count()) === 0, "the Docker network helper is offered on Windows");
      await page.locator("#network").scrollIntoViewIfNeeded();
      await shot("10f-settings-network-windows");
    } finally {
      await page.goto("about:blank");
      await restartApp();
      // A fresh load: the next check only changes the #hash, which wouldn't reload a Windows-mode page.
      await page.goto(`${B}/admin`);
    }
    return "download link to v9.9.0 setup.exe, no Docker command; Network card shows the home address and the guide";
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
    expect((await text()).includes("Turn on TV Tender apps") && !(await text()).includes("Create a setup code"), "How to: TV Tender Player steps shown while off");
    await shot("07-help");
    const tasks = page.locator("details.task:visible");
    const all = await tasks.count();
    await page.getByLabel("Search the tasks").fill("logo wrong");
    expect((await tasks.count()) === 1 && /no logo or the wrong one/.test(await tasks.innerText()), `search found ${await tasks.count()} of ${all}`);
    await page.getByLabel("Search the tasks").fill("zzz");
    expect((await tasks.count()) === 0 && (await text()).includes("Nothing here matches"), "no message for an empty search");
    await page.getByLabel("Search the tasks").fill("");
    expect((await tasks.count()) === all, "tasks not back after clearing the search");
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
  await step("Moving a TV to another provider keeps its channel ids (favorites); other TVs keep theirs", async () => {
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
    await row.locator('button[aria-label*="ogin and details"]').click();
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
    expect(/Favorites on the TV carried over for 5 of 7 channels/.test(msg), msg);
    await shot("05e-favorites-kept");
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
  await step("Use the new list: a much shorter list is taken when the admin says it's real", async () => {
    // Last, because it really drops channels.
    const count = async () => { await page.goto(`${B}/admin/sources/${alice}`); return storedChannels(); };
    await fetch(`${PROV}/__short?on=1`);
    try {
      await page.goto(`${B}/admin/sources/${alice}`);
      await page.click('button:has-text("Sync channels now")');
      const use = page.locator('.msgbar button:has-text("Use the new list")');
      await until(async () => { await page.goto(`${B}/admin/sources/${alice}`); return (await use.count()) === 1 && (await use.isEnabled()); }, "no Use the new list button", 30_000);
      expect((await count()) === "9", `channels before: ${await count()}`);
      await Promise.all([page.waitForURL(/ok=sync/), use.click()]);
      await until(async () => (await count()) === "3", "the new list wasn't used", 30_000);
      expect((await page.locator(".msgbar", { hasText: "Much shorter channel list" }).count()) === 0, "the notice stayed");
    } finally {
      await fetch(`${PROV}/__short?on=0`);
    }
    return "9 channels kept until the button; then 3";
  });
  await step("Sign out", async () => {
    await page.goto(`${B}/admin`);
    await openNav(page);
    await Promise.all([page.waitForURL(/\/login/), page.click('header button:has-text("Sign out")')]);
    return "ok";
  });


  await browser.close();
  return { results, problems: [...new Set(problems)] };
}

// One-command end-to-end run, all local and throwaway:
//   1. builds the app (skip with E2E_SKIP_BUILD=1 when .next/standalone is current)
//   2. starts an embedded Postgres in e2e/.tmp, applies migrations, creates the first admin
//      the same way a real install does (scripts/bootstrap.mjs)
//   3. starts the fake provider and the standalone server
//   4. runs checks.mjs in a browser, prints PASS/FAIL per step, exits 1 on any failure
//   5. stops everything and deletes the database
//
// Usage (from the repo root):  cd e2e && npm install && npm test
// Options (env): E2E_SKIP_BUILD=1, E2E_PHONE=1 (phone-size screen, screenshots in shots-phone/), E2E_BROWSER=chrome|msedge|chromium (default chrome; "chromium"
// needs `npx playwright install chromium` once), E2E_APP_PORT, E2E_PG_PORT, E2E_PROVIDER_PORT.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import { startApplier } from "./applier.mjs";
import { runChecks } from "./checks.mjs";
import { startProvider } from "./provider.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "..");
const tmp = join(here, ".tmp");
const appPort = Number(process.env.E2E_APP_PORT ?? 3199);
const pgPort = Number(process.env.E2E_PG_PORT ?? 54329);
const providerPort = Number(process.env.E2E_PROVIDER_PORT ?? 54400);
const browser = process.env.E2E_BROWSER ?? "chrome";
const base = `http://127.0.0.1:${appPort}`;
const ADMIN = { email: "admin@test.local", password: "testpassword1" }; // must match checks.mjs

const env = {
  ...process.env,
  DATABASE_URL: `postgresql://postgres:pw@127.0.0.1:${pgPort}/hub?options=-c%20TimeZone%3DUTC`,
  APP_SECRET: randomBytes(32).toString("hex"),
  PUBLIC_URL: base,
  NODE_ENV: "production",
  TURNSTILE_SITE_KEY: "",
  TURNSTILE_SECRET_KEY: "",
};

function run(cmd, args, opts = {}) {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { cwd: root, env, stdio: "inherit", shell: process.platform === "win32", ...opts });
    p.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`${cmd} ${args.join(" ")} exited ${code}`))));
  });
}

async function waitFor(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} never came up`);
}

const log = (m) => console.log(`\n[e2e] ${m}`);
let pg, provider, app, applier;
let failed = true;
try {
  if (process.env.E2E_SKIP_BUILD !== "1") {
    log("building the app");
    await run("npx", ["next", "build"]);
  }
  const standalone = join(root, ".next", "standalone");
  if (!existsSync(join(standalone, "server.js"))) throw new Error("no .next/standalone/server.js: build first");
  cpSync(join(root, ".next", "static"), join(standalone, ".next", "static"), { recursive: true });

  log("starting a throwaway Postgres");
  rmSync(tmp, { recursive: true, force: true });
  pg = new EmbeddedPostgres({
    databaseDir: join(tmp, "pg"),
    user: "postgres",
    password: "pw",
    port: pgPort,
    persistent: false,
    // Like production: UTF-8 (on Windows initdb would otherwise pick WIN1252, which can't store ★ and the like).
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {}, // Postgres chatter (e.g. "connection closed" when the app stops) isn't useful here
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("hub");
  await run("npx", ["prisma", "migrate", "deploy"]);
  // Like a new install: no admin in the env, so bootstrap prints a setup code; the first check uses it at /setup.
  const boot = await new Promise((ok, fail) => {
    const p = spawn(process.execPath, ["scripts/bootstrap.mjs"], { cwd: root, env, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("exit", (code) => (code === 0 ? ok(out) : fail(new Error(`bootstrap exited ${code}`))));
  });
  const setupCode = /Setup code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(boot)?.[1];
  if (!setupCode) throw new Error(`no setup code in the bootstrap output:
${boot}`);

  log("starting the fake provider and the app");
  provider = await startProvider(providerPort);
  // Settings → Network talks to a stand-in applier through this folder.
  const control = join(tmp, "control");
  applier = startApplier(control);
  app = spawn(process.execPath, ["server.js"], {
    cwd: standalone,
    env: { ...env, PORT: String(appPort), HOSTNAME: "127.0.0.1", SPORTS_SCHEDULE_URL: `http://127.0.0.1:${providerPort}/espn`, UPDATE_CHECK_URL: `http://127.0.0.1:${providerPort}/github/releases/latest`, STREAMS_CHECK_DELAY_MS: "1000", CONTROL_DIR: control },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let appLog = "";
  app.stdout.on("data", (d) => (appLog += d));
  app.stderr.on("data", (d) => (appLog += d));
  await waitFor(`${base}/api/health`);

  log(`running the checks in ${browser}`);
  const { results, problems } = await runChecks({
    base,
    provider: `http://127.0.0.1:${providerPort}`,
    shotsDir: join(here, process.env.E2E_PHONE === "1" ? "shots-phone" : "shots") + sep,
    phone: process.env.E2E_PHONE === "1",
    channel: browser === "chromium" ? undefined : browser,
    appLog: () => appLog,
    setupCode,
    admin: ADMIN,
    applier,
  });

  console.log("");
  for (const [s, n, note] of results) console.log(`${s === "PASS" ? "✔" : "✘"} ${n}${note ? `  — ${note}` : ""}`);
  const passed = results.filter((r) => r[0] === "PASS").length;
  console.log(`\n${passed}/${results.length} passed`);
  if (problems.length) console.log(`\nProblems seen while browsing:\n- ${problems.join("\n- ")}`);
  else console.log("No page errors, console errors or 5xx/404 responses.");
  if (/⨯|Error:/.test(appLog)) console.log(`\nServer log had errors:\n${appLog.split("\n").filter((l) => /⨯|Error/.test(l)).slice(0, 20).join("\n")}`);
  console.log(`Screenshots: ${join(here, "shots")}`);
  failed = passed !== results.length || problems.length > 0;
} catch (err) {
  console.error(`\n[e2e] setup failed: ${err.message}`);
} finally {
  app?.kill();
  provider?.close();
  applier?.stop();
  await pg?.stop().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

// TV Tender for Windows: what docker-entrypoint.sh does in the container, for a plain folder.
// Run by the Windows service (TVTender.exe, WinSW) with the bundled node.exe:
//   start Postgres (bundled, this PC only) -> migrate (only when the app changed) -> bootstrap -> server.js,
//   restarting the app if it crashes, and stopping Postgres cleanly when the service stops.
//
// Layout next to this file: node\node.exe, pgsql\, app\ (Next standalone), prisma-cli\, VERSION.
// Data (database, config with generated secrets, logs) goes in TVT_DATA (the service sets it to
// %ProgramData%\TV Tender), or .\data when run by hand.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.TVT_DATA || join(ROOT, "data");
const NODE = process.execPath;
const PGBIN = join(ROOT, "pgsql", "bin");
const PGDATA = join(DATA, "pg");
const LOGS = join(DATA, "logs");
const APP = join(ROOT, "app");
const VERSION = existsSync(join(ROOT, "VERSION")) ? readFileSync(join(ROOT, "VERSION"), "utf8").trim() : "";
mkdirSync(LOGS, { recursive: true });

const log = (...a) => console.log(new Date().toISOString(), "[launcher]", ...a);
const bin = (n) => join(PGBIN, n + ".exe");
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", windowsHide: true, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}`);
  return r;
};

// --- Config with generated secrets, kept between runs. Admins may edit port / publicUrl. ---
const CONFIG = join(DATA, "config.json");
if (!existsSync(CONFIG)) {
  writeFileSync(CONFIG, JSON.stringify({
    port: 3100,
    // Leave empty to use this PC's address on the home network. Set it to the address TVs in other homes use
    // (http://tvpc.tail1234.ts.net:3100 over Tailscale, https://tv.example.com over a Cloudflare Tunnel);
    // TVs that connect on the home address keep getting that one (docs/windows.md).
    publicUrl: "",
    pgPort: 54329,
    postgresPassword: randomBytes(24).toString("hex"),
    appSecret: randomBytes(32).toString("hex"),
  }, null, 2));
  log("created", CONFIG);
}
const cfg = JSON.parse(readFileSync(CONFIG, "utf8"));
const DATABASE_URL = `postgresql://tvtender:${cfg.postgresPassword}@127.0.0.1:${cfg.pgPort}/tvtender?schema=public`;
const pgEnv = { ...process.env, PGPASSWORD: cfg.postgresPassword };

// --- Backups: one dump a night in DATA\backups, the newest KEEP kept, like install/backup.sh ---
// Guide programmes and feed channel lists are skipped: the next guide refresh rebuilds them.
// Provider passwords in a dump are encrypted with appSecret, so config.json is copied next to the dumps:
// a dump can't be used without it. The data folder is for administrators only (the installer sets that).
const BACKUPS = join(DATA, "backups");
const KEEP = 7;
const BACKUP_AT = { hour: 3, minute: 15 }; // local time
const dumps = () => (existsSync(BACKUPS) ? readdirSync(BACKUPS).filter((n) => /^tvtender-\d{8}-\d{6}\.dump$/.test(n)).sort() : []);
const stampOf = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("") +
  "-" + [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");

// Tells the app how it went (Settings → About, Alerts). Before the first migration there's no table: ignored.
const recordBackup = (set) => spawnSync(bin("psql"), ["-h", "127.0.0.1", "-p", String(cfg.pgPort), "-U", "tvtender", "-d", "tvtender", "-q", "-c",
  `UPDATE "BackupStatus" SET ${set}`], { env: pgEnv, windowsHide: true, stdio: "ignore" });

function backup() {
  mkdirSync(BACKUPS, { recursive: true });
  // A dump cut short (the PC shut down mid-way) leaves a .tmp behind.
  for (const n of readdirSync(BACKUPS)) if (n.endsWith(".dump.tmp")) rmSync(join(BACKUPS, n), { force: true });
  const file = join(BACKUPS, `tvtender-${stampOf(new Date())}.dump`);
  return new Promise((resolve) => {
    const p = spawn(bin("pg_dump"), ["-h", "127.0.0.1", "-p", String(cfg.pgPort), "-U", "tvtender", "-d", "tvtender", "-Fc",
      '--exclude-table-data="Program"', '--exclude-table-data="EpgChannel"', "-f", file + ".tmp"], { env: pgEnv, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (b) => (err += b));
    p.on("error", (e) => (err += String(e)));
    p.on("close", (code) => {
      const size = existsSync(file + ".tmp") ? statSync(file + ".tmp").size : 0;
      if (code !== 0 || size === 0) {
        rmSync(file + ".tmp", { force: true });
        log(`backup FAILED (${code}): ${err.trim()}`);
        recordBackup(`"failedAt" = now() AT TIME ZONE 'utc'`);
        return resolve(false);
      }
      renameSync(file + ".tmp", file);
      copyFileSync(CONFIG, join(BACKUPS, "config.json"));
      const all = dumps();
      for (const old of all.slice(0, Math.max(0, all.length - KEEP))) rmSync(join(BACKUPS, old), { force: true });
      recordBackup(`"okAt" = now() AT TIME ZONE 'utc', "okBytes" = ${size}, "failedAt" = NULL`);
      log(`backup OK: ${file} (${(size / 1048576).toFixed(1)} MB), keeping the newest ${KEEP}`);
      resolve(true);
    });
  });
}

// `node launcher.mjs --backup`: one backup now (Postgres must be running, that is the service), then exit.
if (process.argv.includes("--backup")) process.exit((await backup()) ? 0 : 1);

// `node launcher.mjs --reset-password [email]`: a new password for someone locked out (reset-password.ps1).
if (process.argv.includes("--reset-password")) {
  const email = process.argv[process.argv.indexOf("--reset-password") + 1];
  const r = spawnSync(NODE, [join(APP, "scripts", "reset-password.mjs"), ...(email ? [email] : [])], { env: { ...process.env, DATABASE_URL }, cwd: APP, stdio: "inherit", windowsHide: true });
  process.exit(r.status ?? 1);
}

// --- Postgres ---
// The app's SQL writes now() into timestamp-without-time-zone columns and compares them with UTC
// dates from JavaScript, so the server must run in UTC (as it does in the container). Passed on
// every start, so it holds even if postgresql.conf is edited.
const PG_OPTS = "-c timezone=UTC -c log_timezone=UTC";
if (!existsSync(join(PGDATA, "PG_VERSION"))) {
  log("creating the database in", PGDATA);
  const pw = join(DATA, "pw.tmp");
  writeFileSync(pw, cfg.postgresPassword);
  try {
    run(bin("initdb"), ["-D", PGDATA, "-U", "tvtender", "--auth=scram-sha-256", `--pwfile=${pw}`, "-E", "UTF8", "--no-locale"]);
  } finally {
    rmSync(pw, { force: true });
  }
  // Only this PC talks to Postgres.
  writeFileSync(join(PGDATA, "postgresql.auto.conf"), `listen_addresses = '127.0.0.1'\nport = ${cfg.pgPort}\ntimezone = 'UTC'\nlog_timezone = 'UTC'\n`, { flag: "a" });
}
const pgRunning = () => spawnSync(bin("pg_ctl"), ["status", "-D", PGDATA], { windowsHide: true }).status === 0;
if (!pgRunning()) {
  // A hard power-off leaves postmaster.pid behind; pg_ctl start copes with that and replays the WAL.
  log("starting Postgres");
  run(bin("pg_ctl"), ["start", "-w", "-t", "120", "-D", PGDATA, "-l", join(LOGS, "postgres.log"), "-o", PG_OPTS]);
}
const hasDb = spawnSync(bin("psql"), ["-h", "127.0.0.1", "-p", String(cfg.pgPort), "-U", "tvtender", "-d", "postgres", "-tAc",
  "select 1 from pg_database where datname='tvtender'"], { env: pgEnv, windowsHide: true, encoding: "utf8" }).stdout?.trim() === "1";
if (!hasDb) run(bin("createdb"), ["-h", "127.0.0.1", "-p", String(cfg.pgPort), "-U", "tvtender", "tvtender"], { env: pgEnv });

// --- A restore asked for by restore.ps1: DATA\restore.dump, done here because only the service's Postgres can
// open the data folder. Restored into a separate database first, swapped in only when that worked, so a bad dump
// leaves the current data as it was. The outcome goes to DATA\restore-result.txt for restore.ps1 to show. ---
const RESTORE = join(DATA, "restore.dump");
const RESTORE_RESULT = join(DATA, "restore-result.txt");
if (existsSync(RESTORE)) {
  log("restoring", RESTORE);
  const pgc = ["-h", "127.0.0.1", "-p", String(cfg.pgPort), "-U", "tvtender"];
  const sql = (q) => spawnSync(bin("psql"), [...pgc, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", q], { env: pgEnv, windowsHide: true, encoding: "utf8" });
  sql("DROP DATABASE IF EXISTS tvtender_restore");
  let outcome;
  try {
    run(bin("createdb"), [...pgc, "tvtender_restore"], { env: pgEnv });
    const r = spawnSync(bin("pg_restore"), [...pgc, "-d", "tvtender_restore", "--no-owner", "--exit-on-error", RESTORE], { env: pgEnv, windowsHide: true, encoding: "utf8" });
    if (r.status !== 0) throw new Error((r.stderr || `pg_restore exited ${r.status}`).trim().slice(0, 500));
    const must = (q) => {
      const s = sql(q);
      if (s.status !== 0) throw new Error(`${q}: ${(s.stderr || "").trim()}`);
    };
    // Rename, not drop, the current data until the restored copy has its name.
    sql("DROP DATABASE IF EXISTS tvtender_before_restore");
    must("ALTER DATABASE tvtender RENAME TO tvtender_before_restore");
    try {
      must("ALTER DATABASE tvtender_restore RENAME TO tvtender");
    } catch (e) {
      sql("ALTER DATABASE tvtender_before_restore RENAME TO tvtender");
      throw e;
    }
    sql("DROP DATABASE tvtender_before_restore");
    rmSync(join(DATA, "migrated.txt"), { force: true }); // a dump from an older version gets the newer changes below
    // A dump from another install: its provider passwords need that install's appSecret (restore.ps1 leaves it).
    const SECRET = join(DATA, "restore-secret.txt");
    if (existsSync(SECRET)) {
      const secret = readFileSync(SECRET, "utf8").trim();
      if (/^[0-9a-f]{32,}$/i.test(secret)) {
        cfg.appSecret = secret;
        writeFileSync(CONFIG, JSON.stringify(cfg, null, 2));
        log("using the restored backup's appSecret");
      }
    }
    outcome = "OK";
    log("restore OK");
  } catch (e) {
    sql("DROP DATABASE IF EXISTS tvtender_restore");
    outcome = `FAILED: ${e.message}`;
    log("restore", outcome, "(the data from before is kept)");
  }
  rmSync(RESTORE, { force: true });
  rmSync(join(DATA, "restore-secret.txt"), { force: true });
  writeFileSync(RESTORE_RESULT, outcome + "\r\n");
}

// --- The address TV apps are given ---
// This PC can have several addresses (Wi-Fi and Ethernet, VPNs). The one on the route to the
// internet is the one other devices at home reach it on. A UDP "connect" picks it without sending anything.
async function homeAddress() {
  return new Promise((resolve) => {
    const s = createSocket("udp4");
    const done = (ip) => {
      try { s.close(); } catch {}
      resolve(ip);
    };
    s.on("error", () => done(null));
    s.connect(53, "1.1.1.1", () => {
      try { done(s.address().address); } catch { done(null); }
    });
  });
}
const lanIp = await homeAddress();
const lanUrl = lanIp ? `http://${lanIp}:${cfg.port}` : "";
const publicUrl = (cfg.publicUrl || "").trim().replace(/\/+$/, "") || lanUrl;
// With an outside address set, TVs at home that connect on the home address get the home address back
// (the app's PLAYER_HTTP_URL: requests to that host are answered with it), everyone else the outside one.
const playerHttpUrl = lanUrl && publicUrl !== lanUrl ? lanUrl : "";
log(`TV apps will be given ${publicUrl || "the address the admin page is opened on"}${playerHttpUrl ? `, or ${playerHttpUrl} when they connect on it` : ""}`);

const appEnv = {
  ...process.env,
  NODE_ENV: "production",
  TVTENDER_INSTALL: "windows", // the admin shows the Windows installer for updates, not the Docker command
  NEXT_TELEMETRY_DISABLED: "1",
  PORT: String(cfg.port),
  HOSTNAME: "0.0.0.0",
  DATABASE_URL,
  APP_SECRET: cfg.appSecret,
  APP_VERSION: VERSION,
  PUBLIC_URL: publicUrl,
  PLAYER_HTTP_URL: playerHttpUrl,
  GUIDE_DAYS: process.env.GUIDE_DAYS || "3",
  LOGO_LIBRARY: process.env.LOGO_LIBRARY || "on",
  NODE_OPTIONS: "--max-old-space-size=512",
};

// --- Migrations, only when the app's set of migrations changed (a cold migrate takes ~20 s) ---
const migrations = readdirSync(join(APP, "prisma", "migrations")).filter((n) => /^\d/.test(n)).sort();
const stamp = migrations[migrations.length - 1] || "";
const STAMP_FILE = join(DATA, "migrated.txt");
const applied = existsSync(STAMP_FILE) ? readFileSync(STAMP_FILE, "utf8").trim() : "";
if (applied !== stamp) {
  // There's no way back from a database change without a copy from before it. A failed backup is logged but doesn't
  // stop the start: nobody is watching a service, and the TVs would be off. The nightly ones are still there.
  if (hasDb) {
    log("backing up before the database changes");
    await backup();
  }
  log("applying database migrations");
  run(NODE, [join(ROOT, "prisma-cli", "node_modules", "prisma", "build", "index.js"), "migrate", "deploy", "--schema", join(APP, "prisma", "schema.prisma")], { env: appEnv });
  writeFileSync(STAMP_FILE, stamp + "\n");
} else log("database is up to date");

// --- Bootstrap: prints a setup code until the first admin exists. Kept in a file too, as nobody reads a service log. ---
const SETUP_FILE = join(DATA, "setup-code.txt");
const boot = run(NODE, [join(APP, "scripts", "bootstrap.mjs")], { env: appEnv, cwd: APP, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
process.stdout.write(boot.stdout);
const code = /Setup code:\s*(\S+)/.exec(boot.stdout)?.[1];
if (code) writeFileSync(SETUP_FILE, `Open ${publicUrl || `http://localhost:${cfg.port}`}/setup and enter this code:\r\n\r\n    ${code}\r\n`);
else rmSync(SETUP_FILE, { force: true });

// --- App, restarted on a crash ---
let app = null;
let stopping = false;
const startApp = () => {
  log(`starting app on :${cfg.port}`);
  app = spawn(NODE, ["--import", pathToFileURL(join(ROOT, "client-ip.mjs")).href, join(APP, "server.js")], { env: appEnv, cwd: APP, stdio: "inherit", windowsHide: true });
  app.on("exit", (code) => {
    app = null;
    if (stopping) return;
    log(`app exited (${code}), restarting in 5 s`);
    setTimeout(startApp, 5000);
  });
};
startApp();

// Nightly backup. Checked every 15 minutes rather than timed for 03:15, so a PC that was asleep or off at
// that time backs up soon after it wakes: a backup is due when the newest one is older than the last 03:15.
function backupDue(now = new Date()) {
  const last = new Date(now);
  last.setHours(BACKUP_AT.hour, BACKUP_AT.minute, 0, 0);
  if (last > now) last.setDate(last.getDate() - 1);
  const newest = dumps().at(-1);
  return !newest || newest.slice(9, 24) < stampOf(last);
}
let backingUp = false;
const checkBackup = async () => {
  if (backingUp || stopping || !backupDue()) return;
  backingUp = true;
  try { await backup(); } finally { backingUp = false; }
};
setTimeout(checkBackup, 5 * 60_000); // a first one soon after install or a long time off
setInterval(checkBackup, 15 * 60_000);

const stop = (sig) => {
  if (stopping) return;
  stopping = true;
  log("stopping on", sig);
  if (app) app.kill();
  spawnSync(bin("pg_ctl"), ["stop", "-w", "-t", "60", "-m", "fast", "-D", PGDATA], { stdio: "inherit", windowsHide: true });
  log("stopped");
  process.exit(0);
};
for (const s of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) process.on(s, () => stop(s));

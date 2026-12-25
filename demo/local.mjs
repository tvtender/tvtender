// Runs the demo on this computer without Docker, from the last `npm run build`:
//   node demo/local.mjs        then open http://localhost:3200
// Needs `npm install` in e2e/ (its database is used). Everything it makes is thrown away when it stops (Ctrl+C).
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { default: EmbeddedPostgres } = await import(pathToFileURL(join(root, "e2e/node_modules/embedded-postgres/dist/index.js")).href);
const PG = 54377, APP = 3277, PORT = Number(process.env.DEMO_PORT) || 3200;
const dir = mkdtempSync(join(tmpdir(), "tvtender-demo-"));
const standalone = join(root, ".next/standalone");
cpSync(join(root, ".next/static"), join(standalone, ".next/static"), { recursive: true });

// line2 and line3.example.com are the made-up provider in gate.mjs; line1 answers nobody.
const dns = join(dir, "dns.cjs");
writeFileSync(dns, `const dns = require("dns"), real = dns.lookup;
dns.lookup = (h, o, cb) => { if (typeof o === "function") { cb = o; o = {}; } if (/^line1\\./.test(h)) return process.nextTick(() => cb(Object.assign(new Error("getaddrinfo ENOTFOUND " + h), { code: "ENOTFOUND" }))); if (!/^line[23]\\.example\\.com$/.test(h)) return real(h, o, cb); process.nextTick(() => (o && o.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4))); };`);

const pg = new EmbeddedPostgres({ databaseDir: join(dir, "pg"), user: "postgres", password: "pw", port: PG, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog() {}, onError() {} });
const env = {
  // UTC like the Docker database: the app compares its own times with the database's.
  ...process.env, NODE_ENV: "production", DATABASE_URL: `postgresql://postgres:pw@127.0.0.1:${PG}/demo?options=-c%20TimeZone%3DUTC`, APP_SECRET: randomBytes(32).toString("hex"),
  PUBLIC_URL: process.env.PUBLIC_URL || `http://localhost:${PORT}`, DISABLE_SCHEDULER: "1", LOGO_LIBRARY: "off", IPTV_ORG: "off", TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "",
};
const kids = [];
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const k of kids) k.kill();
  await pg.stop().catch(() => {});
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(code);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
process.on("message", (m) => m === "stop" && stop());

try {
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("demo");
  execFileSync("npx", ["prisma", "migrate", "deploy"], { cwd: root, env, shell: true, stdio: "ignore" });
  const run = (args, cwd, more) => {
    const k = spawn(process.execPath, args, { cwd, env: { ...env, ...more }, stdio: "inherit" });
    k.on("exit", (code) => !stopping && (console.error("stopped:", args.at(-1), code), stop(1)));
    kids.push(k);
  };
  run(["--require", dns, "server.js"], standalone, { PORT: String(APP), HOSTNAME: "127.0.0.1" });
  run([join(root, "demo/gate.mjs")], root, { APP_URL: `http://127.0.0.1:${APP}`, APP_DIR: standalone, DEMO_PORT: String(PORT) });
} catch (e) {
  console.error(e);
  stop(1);
}

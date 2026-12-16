// A stand-in for the applier (install/applier.sh) in the e2e run, where there is no Docker. It speaks the same
// file protocol in a temp folder (the app's CONTROL_DIR) and pretends to switch: the app can't tell the
// difference. The real applier, its checks and the real switching are tested with Docker in install-test.yml.
//
// It acts like a home server at 192.168.1.50 on home/local, port 3100. Port 3200 is "in use by another program"
// and Tailscale isn't running. expire() makes a switch waiting to be kept time out now, as if nobody pressed Keep.
import fs from "node:fs";
import { join } from "node:path";

const SETUPS = ["home/local", "home/https", "home/tailscale", "home/proxy", "vps/https", "vps/tailscale", "vps/proxy"];

export function startApplier(dir) {
  const req = join(dir, "request");
  const state = join(dir, "state");
  fs.mkdirSync(req, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const now = () => Math.floor(Date.now() / 1000);
  let current = { setup: "home/local", domain: "", port: "3100" };
  let before = null;
  let pending = null; // { id, setup, domain, port, deadline }
  let result = null; // { id, outcome, reason, at }
  let check = null;
  const seen = []; // actions received, for the checks

  const write = () => {
    const lines = [
      "version=1", `updated=${now()}`, "kind=home", "lan=192.168.1.50", "tailscale=",
      `setup=${current.setup}`, `domain=${current.domain}`, `port=${current.port}`,
      `public_url=${current.domain ? `https://${current.domain}` : ""}`,
      `state=${pending ? "pending" : "idle"}`,
    ];
    if (pending) lines.push(`pending_id=${pending.id}`, `pending_setup=${pending.setup}`, `pending_domain=${pending.domain}`, `pending_port=${pending.port}`, `deadline=${pending.deadline}`);
    if (result) lines.push(`result_id=${result.id}`, `result=${result.outcome}`, `result_reason=${result.reason}`, `result_at=${result.at}`);
    if (check) lines.push(`check_id=${check.id}`, `check_busy=${check.busy}`);
    fs.writeFileSync(join(state, "status.new"), lines.join("\n") + "\n");
    // On Windows the rename fails (EPERM) while the app has the old file open for reading: try again shortly.
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(join(state, "status.new"), join(state, "status"));
        break;
      } catch (e) {
        if (e.code !== "EPERM" || i >= 20) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
  };
  const done = (id, outcome, reason = "") => (result = { id, outcome, reason, at: now() });
  const needed = (setup, port) =>
    setup === "vps/https" ? ["80", "443"] : setup === "home/https" ? ["80", "443", port] : /local|tailscale/.test(setup) ? [port] : [];

  const tick = () => {
    const t = new Date();
    fs.utimesSync(join(state, "alive"), t, t);
    const file = join(req, "request");
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8");
      fs.rmSync(file);
      const r = Object.fromEntries(text.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      seen.push(r.action);
      if (r.action === "check") {
        check = { id: r.id, busy: needed(r.setup ?? "", r.port ?? current.port).filter((p) => p === "3200").join(" ") };
      } else if (r.action === "apply") {
        if (!SETUPS.includes(r.setup)) done(r.id, "refused", "invalid:setup");
        else if (pending) done(r.id, "refused", "pending");
        else if (r.setup.endsWith("/tailscale")) done(r.id, "refused", "tailscale");
        else if (r.port === "3200") done(r.id, "refused", "ports:3200");
        else {
          before = current;
          current = { setup: r.setup, domain: r.domain ?? "", port: r.port || current.port };
          pending = { id: r.id, setup: r.setup, domain: r.domain ?? "", port: r.port ?? "", deadline: now() + 300 };
          result = null;
        }
      } else if (r.action === "keep") {
        if (pending?.id === r.id) { pending = null; before = null; done(r.id, "kept"); }
        else done(r.id, "refused", "nopending");
      }
      write();
    }
    if (pending && now() > pending.deadline) {
      current = before;
      done(pending.id, "rolledback", "notkept");
      pending = null;
      write();
    }
  };

  fs.writeFileSync(join(state, "alive"), "");
  write();
  const timer = setInterval(tick, 300);
  return {
    seen,
    expire: () => { if (pending) pending.deadline = now() - 1; },
    stop: () => clearInterval(timer),
  };
}

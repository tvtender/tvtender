import "server-only";
import { randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "node:tls";

// Settings → Network: how TVs and the admin reach this server. The app can't change that itself (it has no
// Docker access, by design). It leaves a request for the applier container (install/applier.sh), which checks
// it again and applies it, and reads the applier's answers back. The protocol is the applier's: see its top
// comment. Everything here mirrors the applier's checks so the admin gets clear errors early, but the applier
// never relies on them.

const CONTROL = process.env.CONTROL_DIR || "/control";
const REQUEST = join(CONTROL, "request");
const STATE = join(CONTROL, "state");

export const SETUPS = ["home/local", "home/https", "home/tailscale", "home/proxy", "vps/https", "vps/tailscale", "vps/proxy"] as const;
export type Setup = (typeof SETUPS)[number];
export type Kind = "home" | "vps";
export const isSetup = (s: string): s is Setup => (SETUPS as readonly string[]).includes(s);
export const kindOf = (s: Setup): Kind => (s.startsWith("vps/") ? "vps" : "home");
export const playersOf = (s: Setup) => s.split("/")[1] as "local" | "https" | "tailscale" | "proxy";
export const needsDomain = (s: Setup) => /\/(https|proxy)$/.test(s);
export const needsPort = (s: Setup) => s === "home/local" || s === "home/https" || s.endsWith("/tailscale");
export const KEEP_MINUTES = 5;

/** The same check as the applier's: lower-case host name with a dot and a letters-only last part, or localhost. */
export function validDomain(d: string): boolean {
  if (d === "localhost") return true;
  if (d.length > 253 || !/^[a-z0-9.-]+$/.test(d) || !d.includes(".")) return false;
  const labels = d.split(".");
  if (labels.some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return false;
  return /^[a-z]{2,}$/.test(labels[labels.length - 1]);
}
export function validPort(p: string): boolean {
  if (!/^[1-9][0-9]{3,4}$/.test(p)) return false;
  const n = Number(p);
  return n >= 1024 && n <= 65535 && n !== 3101;
}
/** "https://Tv.Example.com/x" → "tv.example.com": what people paste. */
export function cleanDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");
}

export type NetStatus = {
  kind: Kind | "unknown";
  lan: string;
  tailscale: string;
  setup: Setup | null;
  domain: string;
  port: string;
  publicUrl: string;
  state: "idle" | "applying" | "pending" | "rolling_back";
  pending: { id: string; setup: Setup | null; domain: string; port: string; deadline: number | null } | null;
  result: { id: string; outcome: "kept" | "rolledback" | "refused"; reason: string; at: number } | null;
  check: { id: string; busy: number[] } | null;
};

function parse(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) m.set(line.slice(0, i), line.slice(i + 1));
  }
  return m;
}
const num = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : null);
const setupOrNull = (s: string | undefined) => (s && isSetup(s) ? s : null);

/** The applier's latest status, or null when it isn't running (an older install, or a hand-made setup). */
export async function readStatus(): Promise<NetStatus | null> {
  try {
    const alive = await stat(join(STATE, "alive"));
    if (Date.now() - alive.mtimeMs > 30_000) return null;
    const m = parse(await readFile(join(STATE, "status"), "utf8"));
    if (m.get("version") !== "1") return null;
    const kind = m.get("kind");
    const pendingId = m.get("pending_id");
    const outcome = m.get("result");
    const checkId = m.get("check_id");
    return {
      kind: kind === "home" || kind === "vps" ? kind : "unknown",
      lan: m.get("lan") ?? "",
      tailscale: m.get("tailscale") ?? "",
      setup: setupOrNull(m.get("setup")),
      domain: m.get("domain") ?? "",
      port: m.get("port") || "3100",
      publicUrl: m.get("public_url") ?? "",
      state: (["applying", "pending", "rolling_back"].includes(m.get("state") ?? "") ? m.get("state") : "idle") as NetStatus["state"],
      pending: pendingId
        ? { id: pendingId, setup: setupOrNull(m.get("pending_setup")), domain: m.get("pending_domain") ?? "", port: m.get("pending_port") ?? "", deadline: num(m.get("deadline")) }
        : null,
      result:
        outcome === "kept" || outcome === "rolledback" || outcome === "refused"
          ? { id: m.get("result_id") ?? "", outcome, reason: m.get("result_reason") ?? "", at: (num(m.get("result_at")) ?? 0) * 1000 }
          : null,
      check: checkId
        ? { id: checkId, busy: (m.get("check_busy") ?? "").split(" ").filter(Boolean).map(Number) }
        : null,
    };
  } catch {
    return null;
  }
}

export const newRequestId = () => randomBytes(16).toString("hex");

/** Leaves a request for the applier. Values must already be checked; anything else is refused there anyway. */
export async function sendRequest(req: { id: string; action: "check" | "apply" | "keep"; setup?: Setup; domain?: string; port?: string }) {
  const lines = [`id=${req.id}`, `action=${req.action}`];
  if (req.setup) lines.push(`setup=${req.setup}`);
  if (req.domain) lines.push(`domain=${req.domain}`);
  if (req.port) lines.push(`port=${req.port}`);
  if (!lines.every((l) => /^[a-z]+=[A-Za-z0-9./-]*$/.test(l))) throw new Error("bad request");
  const text = lines.join("\n") + "\n";
  await mkdir(REQUEST, { recursive: true }).catch(() => {});
  const tmp = join(REQUEST, `r-${req.id}.tmp`);
  await writeFile(tmp, text, { mode: 0o600 });
  // One request at a time: let the applier pick up one that's still waiting, rather than replace it.
  const target = join(REQUEST, "request");
  for (let i = 0; i < 25 && (await stat(target).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 200));
  await rename(tmp, target); // the applier only ever sees a complete file
}

/** Waits (up to `ms`) until the applier's status passes `ok`. */
export async function waitForStatus(ok: (s: NetStatus) => boolean, ms: number): Promise<NetStatus | null> {
  const end = Date.now() + ms;
  let s: NetStatus | null = null;
  while (Date.now() < end) {
    s = await readStatus();
    if (s && ok(s)) return s;
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

/** Ports in `setup` (or just `port`) that another program on the server already uses. null: no answer. */
export async function busyPorts(setup: Setup | undefined, port: string | undefined): Promise<number[] | null> {
  const id = newRequestId();
  await sendRequest({ id, action: "check", setup, port: port || undefined });
  const s = await waitForStatus((x) => x.check?.id === id, 8_000);
  return s?.check?.busy ?? null;
}

// Cloudflare's proxy ranges (orange cloud), as in install.sh: built-in HTTPS can't get a certificate behind them.
const CLOUDFLARE = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
const ipNum = (ip: string) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);
export function isCloudflare(ip: string): boolean {
  const x = ipNum(ip);
  return CLOUDFLARE.some((r) => {
    const [base, bits] = r.split("/");
    const b = ipNum(base);
    return x >= b && x < b + 2 ** (32 - Number(bits));
  });
}

export type DnsCheck = { ips: string[]; cloudflare: boolean; error?: string };
export async function lookupDomain(domain: string): Promise<DnsCheck> {
  if (domain === "localhost") return { ips: ["127.0.0.1"], cloudflare: false };
  try {
    const ips = await dns.resolve4(domain);
    return { ips, cloudflare: ips.some(isCloudflare) };
  } catch (err) {
    return { ips: [], cloudflare: false, error: (err as NodeJS.ErrnoException).code ?? "lookup failed" };
  }
}

/**
 * Whether built-in HTTPS has a working certificate for `domain`: asks the https proxy container directly (by
 * its name on the compose network), checking the certificate the way a TV app would.
 */
export function checkCertificate(domain: string): Promise<{ ok: boolean; validTo?: string; error?: string }> {
  return new Promise((done) => {
    const sock = connect({ host: "https", port: 443, servername: domain, timeout: 5000 }, () => {
      const cert = sock.getPeerCertificate();
      done(sock.authorized ? { ok: true, validTo: cert?.valid_to } : { ok: false, error: String(sock.authorizationError ?? "not trusted") });
      sock.end();
    });
    sock.on("timeout", () => (done({ ok: false, error: "timeout" }), sock.destroy()));
    sock.on("error", (err) => done({ ok: false, error: (err as NodeJS.ErrnoException).code ?? err.message }));
  });
}

/** What the applier's reason codes mean, for the admin. */
export function reasonText(reason: string): string {
  if (reason.startsWith("ports:")) {
    const ports = reason.slice(6).split(",");
    return `${ports.length > 1 ? "Ports" : "Port"} ${listWords(ports)} ${ports.length > 1 ? "are" : "is"} in use by another program on this server.`;
  }
  if (reason.startsWith("invalid:")) return "The request wasn't valid, so nothing was changed.";
  return (
    {
      tailscale: "Tailscale isn't running on this server. Install it and run: sudo tailscale up",
      pending: "Another change is still waiting to be kept or undone.",
      noenv: "The installer's settings file (.env) wasn't found next to docker-compose.yml.",
      unhealthy: "The new setup didn't start in time (a proxy couldn't start, or TV Tender didn't come up), so the previous one is back.",
      notkept: `Nobody pressed Keep within ${KEEP_MINUTES} minutes, so the previous setup is back.`,
      interrupted: "The server restarted in the middle of the change, so the previous setup is back.",
      nopending: "There was no change waiting to be kept. It may have been undone already.",
    }[reason] ?? "Something went wrong, so nothing was changed."
  );
}
export const listWords = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Plain-language name of a setup, as the installer prints it. */
export function setupLabel(s: Setup): string {
  return {
    "home/local": "Home network: TVs only on this network",
    "home/https": "Home network: TVs also in other homes, over HTTPS",
    "home/tailscale": "Home network: TVs also in other homes, over Tailscale",
    "home/proxy": "Home network: your own reverse proxy",
    "vps/https": "VPS: TVs over HTTPS",
    "vps/tailscale": "VPS: TVs over Tailscale",
    "vps/proxy": "VPS: your own reverse proxy",
  }[s];
}

/** Where one switch (by id) stands, for the page that follows it. Plain data: it goes to the browser. */
export type SwitchView =
  | { phase: "unavailable" | "waiting" }
  | { phase: "applying" | "rolling_back"; label: string | null }
  | { phase: "pending"; label: string | null; deadline: number; keepUrl: string | null; addresses: { where: string; url: string }[] }
  | { phase: "kept" | "rolledback" | "refused"; reason: string; text: string };

export function switchView(s: NetStatus, id: string): SwitchView {
  if (s.result?.id === id) {
    const r = s.result;
    return { phase: r.outcome, reason: r.reason, text: r.outcome === "kept" ? "" : reasonText(r.reason) };
  }
  const p = s.pending?.id === id ? s.pending : null;
  if (!p) return { phase: "waiting" }; // the applier hasn't picked the request up yet
  const label = p.setup ? setupLabel(p.setup) : null;
  if (s.state === "rolling_back") return { phase: "rolling_back", label };
  if (!p.deadline || !p.setup) return { phase: "applying", label };
  const addresses = tvAddresses({ setup: p.setup, domain: p.domain, port: p.port || s.port, lan: s.lan, tailscale: s.tailscale });
  // The admin's way in on the new setup: the first address (the domain, Tailscale, or this network).
  const keepUrl = addresses[0]?.url.includes("<") ? null : `${addresses[0].url}/network/keep?id=${id}`;
  return { phase: "pending", label, deadline: p.deadline * 1000, keepUrl, addresses };
}

/** The addresses to type into TVs for a setup. */
export function tvAddresses(s: { setup: Setup; domain: string; port: string; lan: string; tailscale: string }): { where: string; url: string }[] {
  const lan = `http://${s.lan || "<this server>"}:${s.port}`;
  const ts = `http://${s.tailscale || "<Tailscale address>"}:${s.port}`;
  switch (s.setup) {
    case "home/local": return [{ where: "TVs on this network", url: lan }];
    case "home/https": return [{ where: "TVs in other homes", url: `https://${s.domain}` }, { where: "TVs in this house", url: lan }];
    case "home/tailscale": return [{ where: "TVs in other homes (with the Tailscale app)", url: ts }, { where: "TVs in this house", url: lan }];
    case "vps/tailscale": return [{ where: "TVs (with the Tailscale app)", url: ts }];
    default: return [{ where: "TVs", url: `https://${s.domain}` }];
  }
}

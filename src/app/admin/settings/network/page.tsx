import Link from "next/link";
import { ArrowLeft, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { MessageBar } from "@/components/MessageBar";
import { NetworkSwitch } from "@/components/NetworkSwitch";
import { SubmitButton } from "@/components/SubmitButton";
import { requireAdmin } from "@/lib/auth";
import {
  busyPorts,
  checkCertificate,
  cleanDomain,
  isSetup,
  KEEP_MINUTES,
  kindOf,
  listWords,
  lookupDomain,
  needsDomain,
  needsPort,
  readStatus,
  setupLabel,
  switchView,
  tvAddresses,
  validDomain,
  validPort,
  type Kind,
  type NetStatus,
  type Setup,
} from "@/lib/network";
import { switchNetwork } from "./actions";

export const metadata = { title: "Network" };

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  domain: "Enter a domain like tv.example.com (no https://, no path).",
  port: "Enter a port from 1024 to 65535 (not 3101, which TV Tender uses itself).",
  password: "That password isn't right. Nothing was changed.",
  rate: "Too many tries. Wait 15 minutes and try again.",
  noapplier: "The applier isn't running, so nothing was changed.",
  busy: "Another change is still under way. Wait for it to finish.",
};

const OPTIONS: Record<Kind, { setup: Setup; title: string; sub: string }[]> = {
  home: [
    { setup: "home/local", title: "Only on this home network", sub: "No domain and nothing opened on your router." },
    { setup: "home/https", title: "Also in other homes, over HTTPS", sub: "Needs a domain (a dynamic DNS name is fine) and port 443 forwarded on your router." },
    { setup: "home/tailscale", title: "Also in other homes, over Tailscale", sub: "Private and nothing opened; works behind CGNAT. Each TV elsewhere needs the Tailscale app." },
    { setup: "home/proxy", title: "My own reverse proxy", sub: "You already run Caddy, nginx or Traefik on this server." },
  ],
  vps: [
    { setup: "vps/https", title: "Over HTTPS", sub: "Recommended. Needs a domain pointing to this server." },
    { setup: "vps/tailscale", title: "Over Tailscale", sub: "Private: nothing open to the internet. Each TV needs the Tailscale app." },
    { setup: "vps/proxy", title: "My own reverse proxy", sub: "You already run Caddy, nginx or Traefik on this server." },
  ],
};

type Check = { tone: "success" | "error" | "warning"; text: React.ReactNode };
const ICON = { success: CircleCheck, error: CircleAlert, warning: TriangleAlert };

type Params = { setup?: string; domain?: string; port?: string; kind?: string; check?: string; switching?: string; error?: string };

export default async function NetworkPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdmin();
  const q = await searchParams;
  const status = await readStatus();

  const head = (
    <>
      <Link href="/admin/settings#network" className="back-link"><ArrowLeft size={14} aria-hidden="true" /> Settings</Link>
      <div className="page-head">
        <div className="page-title">
          <h1>Network</h1>
          <p>How TVs and you reach this server</p>
        </div>
      </div>
    </>
  );

  if (!status) {
    return (
      <>
        {head}
        <div className="card">
          <MessageBar tone="info" dismissible={false} title="Changes here need the applier">
            The installer adds it: run the installer again in the server&apos;s TV Tender folder (it keeps your settings and data).
            Until then, change the setup with the installer&apos;s <code>--reconfigure</code> option.
          </MessageBar>
          {process.env.PUBLIC_URL && (
            <p className="muted" style={{ margin: "12px 0 0", fontSize: 13 }}>Address TV apps are given now: <code>{process.env.PUBLIC_URL}</code></p>
          )}
        </div>
      </>
    );
  }

  // A switch under way (this one, or one started elsewhere) takes over the page.
  const following = q.switching && /^[0-9a-f]{32}$/.test(q.switching) ? q.switching : status.pending?.id;
  if (following) {
    return (
      <>
        {head}
        <NetworkSwitch id={following} initial={switchView(status, following)} />
      </>
    );
  }

  const current = status.setup;
  const kind: Kind = q.kind === "home" || q.kind === "vps" ? q.kind : status.kind !== "unknown" ? status.kind : current ? kindOf(current) : "home";
  const chosen: Setup | null = q.setup && isSetup(q.setup) && kindOf(q.setup) === kind ? q.setup : current && kindOf(current) === kind ? current : null;
  const domainIn = cleanDomain(q.domain ?? (chosen && chosen === current ? status.domain : ""));
  const portIn = (q.port ?? status.port ?? "3100").trim() || "3100";
  const checking = q.check === "1" && chosen;

  return (
    <>
      {head}
      {q.error && ERRORS[q.error] && <MessageBar tone="error">{ERRORS[q.error]}</MessageBar>}

      <CurrentSetup status={status} />

      <form method="get" action="/admin/settings/network#check" className="card list-card" id="change">
        <div className="list-card-head"><h2>Change</h2></div>
        <div className="card-body network-form">
        <input type="hidden" name="check" value="1" />
        <input type="hidden" name="kind" value={kind} />
        <fieldset className="radio-cards">
          <legend>Where are your TVs?</legend>
          {OPTIONS[kind].map((o) => (
            <label key={o.setup} className="radio-card">
              <input type="radio" name="setup" value={o.setup} defaultChecked={o.setup === chosen} required />
              <span>
                <strong>{o.title}</strong>
                {o.setup === current && <span className="badge">Now</span>}
                <span className="sub">{o.sub}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="muted network-kind">
          This server is {kind === "home" ? "on a home network" : "a VPS (a public address)"}.{" "}
          <Link href={`/admin/settings/network?kind=${kind === "home" ? "vps" : "home"}#change`}>
            {kind === "home" ? "It's a VPS" : "It's on a home network"}
          </Link>
        </p>
        <label className="domain-field">
          Domain
          <input name="domain" defaultValue={domainIn} placeholder="tv.example.com" autoComplete="off" spellCheck={false} />
          <span className="hint">For HTTPS and your own proxy. Just the name: no https://.</span>
        </label>
        <details className="port-field" open={portIn !== "3100"}>
          <summary>More options</summary>
          <label>
            Port for the home-network and Tailscale address
            <input name="port" defaultValue={portIn} inputMode="numeric" maxLength={5} style={{ maxWidth: 120 }} />
          </label>
        </details>
        <div className="row-form" style={{ justifyContent: "flex-end" }}>
          <button type="submit" className="secondary">Check this setup</button>
        </div>
        </div>
      </form>

      {checking && <CheckAndSwitch status={status} setup={chosen} domain={domainIn} port={portIn} />}
    </>
  );
}

async function CurrentSetup({ status }: { status: NetStatus }) {
  const s = status.setup;
  if (!s) {
    return (
      <div className="card list-card">
        <div className="list-card-head"><h2>Now</h2></div>
        <p className="empty">Set up by hand (no setup recorded in .env). Choose one below to let TV Tender manage it.</p>
      </div>
    );
  }
  const https = s.endsWith("/https") && status.domain;
  const cert = https ? await checkCertificate(status.domain) : null;
  return (
    <div className="card list-card">
      <div className="list-card-head"><h2>Now</h2></div>
      <div className="table-wrap">
        <div className="setting-row">{setupLabel(s)}</div>
        <table className="dense about-table">
          <tbody>
            {tvAddresses({ setup: s, domain: status.domain, port: status.port, lan: status.lan, tailscale: status.tailscale }).map((a) => (
              <tr key={a.where}><th>{a.where}</th><td><code>{a.url}</code></td></tr>
            ))}
            {cert && (
              <tr>
                <th>HTTPS certificate</th>
                <td className={cert.ok ? "tone-success" : "tone-warning"}>
                  {cert.ok ? `Valid${cert.validTo ? ` until ${new Date(cert.validTo).toISOString().slice(0, 10)}` : ""}` : `Not working yet (${cert.error}). ${s === "home/https" ? `Check port 443 is forwarded to ${status.lan || "this server"} on your router.` : `Check ${status.domain} points to this server and port 443 is open.`}`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

async function CheckAndSwitch({ status, setup, domain, port }: { status: NetStatus; setup: Setup; domain: string; port: string }) {
  if (needsDomain(setup) && !validDomain(domain)) return <MessageBar tone="error">{ERRORS.domain}</MessageBar>;
  if (needsPort(setup) && !validPort(port)) return <MessageBar tone="error">{ERRORS.port}</MessageBar>;
  const same = setup === status.setup && (!needsDomain(setup) || domain === status.domain) && (!needsPort(setup) || port === status.port);

  const checks: Check[] = [];
  const busy = await busyPorts(setup, needsPort(setup) ? port : undefined);
  const wanted = setup === "vps/https" ? ["80", "443"] : setup === "home/https" ? ["80", "443", port] : needsPort(setup) ? [port] : [];
  if (busy === null) checks.push({ tone: "warning", text: "Couldn't check the ports (the applier didn't answer)." });
  else if (busy.length) {
    const p = busy.map(String);
    checks.push({ tone: "error", text: <>{p.length > 1 ? "Ports" : "Port"} {listWords(p)} {p.length > 1 ? "are" : "is"} in use by another program on this server. {p.includes("80") || p.includes("443") ? "Stop that web server, or choose \"My own reverse proxy\"." : "Stop it, or pick another port under More options."}</> });
  } else if (wanted.length) checks.push({ tone: "success", text: `${wanted.length > 1 ? "Ports" : "Port"} ${listWords(wanted)} ${wanted.length > 1 ? "are" : "is"} free` });

  if (setup.endsWith("/tailscale")) {
    checks.push(
      status.tailscale
        ? { tone: "success", text: <>Tailscale is running: this server is <code>{status.tailscale}</code></> }
        : { tone: "error", text: <>Tailscale isn&apos;t running on this server. Install it (<code>curl -fsSL https://tailscale.com/install.sh | sh</code>) and run <code>sudo tailscale up</code>.</> },
    );
  }
  if (setup.endsWith("/https") && domain !== "localhost") {
    const d = await lookupDomain(domain);
    if (!d.ips.length) checks.push({ tone: "warning", text: <>{domain} doesn&apos;t point anywhere yet.{setup === "vps/https" && status.lan ? <> Add an A record: {domain} → <code>{status.lan}</code></> : ""}</> });
    else if (d.cloudflare) checks.push({ tone: "error", text: <>{domain} points to Cloudflare (orange cloud). Built-in HTTPS needs the record set to &quot;DNS only&quot; (gray cloud).</> });
    else if (setup === "vps/https" && status.lan && !d.ips.includes(status.lan)) checks.push({ tone: "warning", text: <>{domain} points to {d.ips.join(", ")}, but this server is {status.lan}. Change its A record (some clouds don&apos;t show the public address on the server: if you&apos;re sure, carry on).</> });
    else checks.push({ tone: "success", text: `${domain} points to ${setup === "vps/https" ? "this server" : d.ips.join(", ")}` });
  }
  const blocked = checks.some((c) => c.tone === "error");

  const todo: React.ReactNode[] = [];
  if (setup === "home/https") todo.push(<>On your router, forward TCP port 443 to <code>{status.lan || "this server"}</code> (port 80 isn&apos;t needed).</>);
  if (setup.startsWith("home/")) todo.push(<>Reserve <code>{status.lan || "this server's address"}</code> for this server in your router (&quot;DHCP reservation&quot;), or TVs lose it after a power cut.</>);
  if (setup.endsWith("/tailscale")) {
    todo.push("In the Tailscale admin console, turn off key expiry for the TVs and this server, or they sign out after a few months.");
    todo.push("Restart each TV once and check Tailscale reconnects by itself.");
  }
  if (setup === "vps/tailscale") {
    todo.push(<>Make Docker start after Tailscale (TV Tender listens on the Tailscale address only). On the server: <code>sudo mkdir -p /etc/systemd/system/docker.service.d && printf &apos;[Unit]\nAfter=tailscaled.service\nWants=tailscaled.service\n&apos; | sudo tee /etc/systemd/system/docker.service.d/tailscale.conf && sudo systemctl daemon-reload</code></>);
  }
  if (setup.endsWith("/proxy")) {
    todo.push(<>Point your reverse proxy for {domain} at <code>127.0.0.1:3101</code>, and have it set <code>X-Real-IP</code> to the visitor&apos;s address (sign-in limits use it). Do this before switching: TV Tender&apos;s own proxy stops.</>);
  }

  return (
    <>
      <section className="card list-card" id="check">
        <div className="list-card-head"><h2>{setupLabel(setup)}</h2></div>
        <div className="card-body">
        {same ? (
          <MessageBar tone="info" dismissible={false}>That&apos;s the current setup.</MessageBar>
        ) : (
          <>
            {checks.length > 0 && (
              <ul className="checklist network-checks">
                {checks.map((c, i) => {
                  const Icon = ICON[c.tone];
                  return (
                    <li key={i} className={`tone-${c.tone}`}>
                      <Icon size={16} aria-hidden="true" />
                      <span>{c.text}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            {todo.length > 0 && (
              <>
                <h3 className="network-subhead">To do</h3>
                <ul className="network-todo">{todo.map((t, i) => <li key={i}>{t}</li>)}</ul>
              </>
            )}
            <form action={switchNetwork} className="network-switch-form">
              <input type="hidden" name="setup" value={setup} />
              <input type="hidden" name="domain" value={needsDomain(setup) ? domain : ""} />
              <input type="hidden" name="port" value={needsPort(setup) ? port : ""} />
              <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
                TV Tender restarts (about a minute). Then you have {KEEP_MINUTES} minutes to press Keep; if you don&apos;t, or the new
                setup doesn&apos;t start, the current one comes back by itself.
              </p>
              <div className="row-form">
                <label className="network-password">
                  Your password
                  <input type="password" name="password" autoComplete="current-password" required disabled={blocked} />
                </label>
                <SubmitButton pendingText="Switching…" disabled={blocked}>Switch to this setup</SubmitButton>
              </div>
            </form>
          </>
        )}
        </div>
      </section>
    </>
  );
}

// A TV's setup page, for a phone next to it: pick the TV's app, follow the steps, done when the TV connects.
// No sign-in: the random token in the address is the key (see lib/setup-link.ts). Shows nothing but this one TV.
import type { Metadata } from "next";
import Link from "next/link";
import { CircleCheck, ChevronRight } from "lucide-react";
import { AutoRefresh } from "@/app/admin/sources/AutoRefresh";
import { Brand } from "@/components/Brand";
import { CopyField } from "@/components/CopyButton";
import { decryptSecret } from "@/lib/crypto";
import { pageBaseUrl } from "@/lib/page-url";
import { playerHttpUrl } from "@/lib/player";
import { DOWNLOADER_CODE } from "@/lib/player-app";
import { findSetup } from "@/lib/setup-link";
import { typedServerAddress } from "@/lib/tv-apps";
import { possessive } from "@/lib/users";

export const dynamic = "force-dynamic";
// Says nothing about whose TV it is: messaging apps show this as the link's preview.
export const metadata: Metadata = { title: "Set up a TV · TV Tender", description: "Steps to connect a TV", robots: { index: false, follow: false } };

function Value({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="tv-value">
      <small>{label}</small>
      <div>{children}</div>
    </div>
  );
}

export default async function TvSetupPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ app?: string }> }) {
  const [{ token }, { app }] = await Promise.all([params, searchParams]);
  const found = await findSetup(token);
  if (!found) {
    return (
      <main className="tv-setup">
        <Brand height={24} />
        <h1>This link doesn&apos;t work any more</h1>
        <p className="lead">Setup links work for 7 days. Ask the person who sent it to you for a new one.</p>
      </main>
    );
  }
  const { login, state } = found;
  const title = `${login.user.name ? `${possessive(login.user.name)} ` : ""}${login.name} TV`.replace(/\bTV TV$/, "TV");
  if (state === "connected") {
    return (
      <main className="tv-setup">
        <Brand height={24} />
        <h1>{title}</h1>
        <div className="tv-done" role="status">
          <CircleCheck className="tone-success" size={24} aria-hidden="true" />
          <div>
            <strong>The TV is connected</strong>
            <span>All done. You can close this page.</span>
          </div>
        </div>
      </main>
    );
  }

  const base = await pageBaseUrl();
  const http = playerHttpUrl();
  const password = decryptSecret(login.passwordEnc);
  const code = login.appCodeEnc && login.appCodeExpiresAt && login.appCodeExpiresAt > new Date() ? decryptSecret(login.appCodeEnc) : null;
  const here = `/tv/${token}`;
  const apps = [
    ...(code ? [{ id: "tvtender", name: "TV Tender Player", hint: "Android TV and Google TV. The shortest: one code." }] : []),
    { id: "tivimate", name: "TiviMate", hint: "Android TV, Google TV, Fire TV" },
    { id: "smarters", name: "IPTV Smarters", hint: "Most TVs, phones and tablets" },
    { id: "other", name: "Another app", hint: "Anything with an Xtream Codes login, or an M3U link" },
  ];
  const picked = apps.find((a) => a.id === app);

  // The code works once: it's gone the moment the TV has used it, a little before its channels have loaded.
  if (app === "tvtender" && !code) {
    return (
      <main className="tv-setup">
        <AutoRefresh seconds={3} />
        <Brand height={24} />
        <h1>{title}</h1>
        <div className="fs-wait"><span className="fs-pulse" aria-hidden="true" /><span className="fs-wait-text">Code accepted. Waiting for the TV to load its channels…</span></div>
        <p className="tv-foot">Nothing happening on the TV? The code works only once: ask the person who sent you this link for a new one.</p>
      </main>
    );
  }

  if (!picked) {
    return (
      <main className="tv-setup">
        <AutoRefresh seconds={5} />
        <Brand height={24} />
        <h1>Set up {title}</h1>
        <p className="lead">Which app is on the TV?</p>
        <div className="tv-apps">
          {apps.map((a) => (
            <Link key={a.id} href={`${here}?app=${a.id}`}>
              <span><strong>{a.name}</strong><small>{a.hint}</small></span>
              <ChevronRight size={20} aria-hidden="true" />
            </Link>
          ))}
        </div>
        <p className="tv-foot">
          No app yet? Look for TiviMate or IPTV Smarters in the TV&apos;s app store.
          {code && <> For TV Tender Player, install the app <strong>Downloader</strong> and enter <strong>{DOWNLOADER_CODE}</strong> there.</>}
        </p>
      </main>
    );
  }

  const loginValues = (
    <>
      <Value label="Server address (some versions say URL)">{base}</Value>
      <Value label="Username">{login.username}</Value>
      <Value label="Password">{password}</Value>
    </>
  );
  const q = `username=${encodeURIComponent(login.username)}&password=${encodeURIComponent(password)}`;
  const steps: Record<string, React.ReactNode[]> = {
    tvtender: [
      <>On the TV, open <strong>TV Tender Player</strong>. Not there yet? Install the app <strong>Downloader</strong> and enter <strong>{DOWNLOADER_CODE}</strong> in it.</>,
      <>Pick the server it found, or type this address:<Value label="Server address">{typedServerAddress(base)}</Value></>,
      <>Type this code:<div className="tv-value code">{code}</div></>,
    ],
    tivimate: [
      <>On the TV, open <strong>TiviMate</strong> and choose <strong>Add playlist</strong>.</>,
      <>Choose <strong>Xtream Codes</strong>.</>,
      <>Type these in with the remote:{loginValues}</>,
      <>Choose <strong>Next</strong> until the channels appear.</>,
    ],
    smarters: [
      <>On the TV, open <strong>IPTV Smarters</strong>. If it asks, choose <strong>Add User</strong>.</>,
      <>Choose <strong>Login with Xtream Codes API</strong>.</>,
      <>Type these in with the remote. The first box, a name, can be anything.{loginValues}</>,
      <>Choose <strong>Add User</strong> and wait for the channels to load.</>,
    ],
    other: [
      <>In the app, look for <strong>Xtream Codes</strong> and enter:{loginValues}</>,
      ...(http ? [<>If it signs in but channels won&apos;t play, use this server address instead:<Value label="Server address">{http}</Value></>] : []),
      <>
        No Xtream Codes there? Use these links instead:
        <CopyField label="M3U playlist" value={`${base}/get.php?${q}&type=m3u_plus&output=ts`} />
        <CopyField label="TV guide (EPG or XMLTV)" value={`${base}/xmltv.php?${q}`} />
      </>,
    ],
  };

  return (
    <main className="tv-setup">
      <AutoRefresh seconds={5} />
      <Brand height={24} />
      <h1>{title}</h1>
      <div className="tv-picked"><strong>{picked.name}</strong><Link href={here}>Change app</Link></div>
      <ol className="tv-steps">
        {steps[picked.id].map((s, i) => (
          <li key={i}><span className="fs-n" aria-hidden="true">{i + 1}</span><div>{s}</div></li>
        ))}
      </ol>
      <div className="fs-wait"><span className="fs-pulse" aria-hidden="true" /><span className="fs-wait-text">Waiting for the TV to connect…</span></div>
      <p className="tv-foot">Only for this TV. Don&apos;t share this page: anyone with it can use this login.</p>
    </main>
  );
}

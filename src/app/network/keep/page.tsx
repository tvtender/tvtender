import Link from "next/link";
import { Brand } from "@/components/Brand";
import { MessageBar } from "@/components/MessageBar";
import { SubmitButton } from "@/components/SubmitButton";
import { readStatus, reasonText, setupLabel } from "@/lib/network";
import { keepFromLink } from "./actions";

export const dynamic = "force-dynamic";

/**
 * Opened from the link Settings → Network shows during a switch: on the new address the admin isn't signed in
 * yet, and the old one may be gone. Reaching this page at all shows the new address works.
 */
export default async function KeepNetworkPage({ searchParams }: { searchParams: Promise<{ id?: string; sent?: string; error?: string }> }) {
  const { id = "", sent, error } = await searchParams;
  const valid = /^[0-9a-f]{32}$/.test(id);
  // After "Keep", the applier answers within a few seconds.
  const status = valid && sent ? await waitBriefly(id) : valid ? await readStatus() : null;
  const waiting = valid && status?.pending?.id === id && !!status.pending.deadline ? status.pending : null;
  const result = valid && status?.result?.id === id ? status.result : null;
  const minutesLeft = waiting?.deadline ? Math.max(0, Math.ceil((waiting.deadline * 1000 - Date.now()) / 60_000)) : 0;

  return (
    <main className="center-page">
      <div className="center-brand"><Brand height={30} /></div>
      <div className="card setup-card">
        {waiting ? (
          <>
            <h1>Keep the new network setup?</h1>
            <p className="muted" style={{ marginTop: 0 }}>
              This page opened on the new address, so it works. Keep{" "}
              {waiting.setup ? <strong>{setupLabel(waiting.setup)}</strong> : "it"}, or do nothing and the previous setup comes back
              by itself in about {minutesLeft} {minutesLeft === 1 ? "minute" : "minutes"}.
            </p>
            {error === "rate" && <MessageBar tone="error" dismissible={false}>Too many tries. Wait a few minutes.</MessageBar>}
            <form action={keepFromLink} className="stack">
              <input type="hidden" name="id" value={id} />
              <SubmitButton pendingText="Keeping…">Keep this setup</SubmitButton>
            </form>
          </>
        ) : result?.outcome === "kept" ? (
          <>
            <h1>Kept</h1>
            <p className="muted" style={{ marginTop: 0 }}>The new network setup stays. Sign in at this address to carry on.</p>
            <Link className="button-link" href="/login">Sign in</Link>
          </>
        ) : result ? (
          <>
            <h1>Not changed</h1>
            <MessageBar tone="warning" dismissible={false}>{reasonText(result.reason)}</MessageBar>
          </>
        ) : (
          <>
            <h1>Nothing to keep</h1>
            <p className="muted" style={{ marginTop: 0 }}>
              There&apos;s no network change waiting here. It may have been kept or undone already. Check Settings → Network.
            </p>
            <Link className="button-link" href="/login">Sign in</Link>
          </>
        )}
      </div>
    </main>
  );
}

async function waitBriefly(id: string) {
  for (let i = 0; i < 20; i++) {
    const s = await readStatus();
    if (s?.result?.id === id) return s;
    await new Promise((r) => setTimeout(r, 400));
  }
  return readStatus();
}

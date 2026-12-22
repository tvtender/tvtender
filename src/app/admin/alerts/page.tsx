import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { AlertList } from "@/components/AlertList";
import { Status } from "@/components/Status";
import { MessageBar } from "@/components/MessageBar";
import { openAlerts, resolvedAlerts } from "@/lib/alerts";
import { requireAdmin } from "@/lib/auth";
import { checkAlertsNow } from "./actions";
import { SubmitButton } from "@/components/SubmitButton";

export const metadata = { title: "Alerts" };

const NOTICES: Record<string, string> = { checked: "Checked just now." };

export default async function AlertsPage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  await requireAdmin();
  const { ok } = await searchParams;
  const [open, resolved] = await Promise.all([openAlerts(), resolvedAlerts(7)]);

  return (
    <>
      <div className="page-head">
        <h1>Alerts</h1>
        <span className="meta">Checked every 15 minutes · alerts clear by themselves once the problem is gone</span>
        <span className="spacer" />
        <form action={checkAlertsNow}>
          <SubmitButton className="secondary" pendingText="Checking…">
            <RefreshCw size={14} aria-hidden="true" /> Check now
          </SubmitButton>
        </form>
      </div>
      {ok && NOTICES[ok] && <MessageBar tone="success">{NOTICES[ok]}</MessageBar>}

      <div className="card">
        <div className="section-head list-row" style={{ paddingTop: 0 }}>
          <h3>Open <span className="count">{open.length}</span></h3>
        </div>
        {open.length ? <AlertList alerts={open} /> : <Status tone="success" label="Nothing needs attention." />}
        <details style={{ marginTop: 12 }}>
          <summary className="sync-summary">
            Resolved in the last 7 days <span className="count-pill">{resolved.length}</span>
          </summary>
          <div style={{ marginTop: 8 }}>
            {resolved.length ? <AlertList alerts={resolved} /> : <p className="empty">None.</p>}
          </div>
        </details>
      </div>

      <p className="hint">
        Which alerts are raised, and when, is set under <Link href="/admin/settings#alerts">Settings → Alerts</Link>.
      </p>
    </>
  );
}

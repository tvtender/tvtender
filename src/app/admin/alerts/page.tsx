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

const SHOWN = 10; // fixed alerts listed right away
const NOTICES: Record<string, string> = { checked: "Checked just now." };

export default async function AlertsPage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  await requireAdmin();
  const { ok } = await searchParams;
  const [open, resolved] = await Promise.all([openAlerts(), resolvedAlerts(7)]);

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <h1>Alerts</h1>
          <p>Checked every 15 minutes. Alerts clear by themselves once the problem is gone.</p>
        </div>
        <span className="spacer" />
        <Link href="/admin/settings#alerts" className="button-link secondary">Alert settings</Link>
        <form action={checkAlertsNow}>
          <SubmitButton pendingText="Checking…">
            <RefreshCw size={14} aria-hidden="true" /> Check now
          </SubmitButton>
        </form>
      </div>
      {ok && NOTICES[ok] && <MessageBar tone="success">{NOTICES[ok]}</MessageBar>}

      <section className="card list-card">
        <div className="list-card-head">
          <h2>Open</h2>
          <span className={`pill${open.length ? " warning" : ""}`}>{open.length}</span>
        </div>
        {open.length ? <AlertList alerts={open} buttons /> : <p className="empty"><Status tone="success" label="Nothing needs attention" /></p>}
      </section>

      <section className="card list-card">
        <div className="list-card-head">
          <h2>Fixed in the last 7 days</h2>
          <span className="pill">{resolved.length}</span>
        </div>
        {resolved.length ? <AlertList alerts={resolved.slice(0, SHOWN)} /> : <p className="empty">None</p>}
        {resolved.length > SHOWN && (
          <details className="more-rows">
            <summary>{resolved.length - SHOWN} more</summary>
            <AlertList alerts={resolved.slice(SHOWN)} />
          </details>
        )}
      </section>
    </>
  );
}

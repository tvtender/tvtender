import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { ALERT_LIMITS, alertSettings } from "@/lib/alerts";
import { saveAlertSettings } from "@/app/admin/alerts/actions";

type Limit = keyof typeof ALERT_LIMITS;

const UNITS: Record<Limit, [label: string, unit: string]> = {
  sourceGraceHours: ["Hours a provider may be down", "hours"],
  guideFailures: ["Failed guide refreshes in a row", "times"],
  expiryDays: ["Days before a subscription expires", "days"],
  idleDays: ["Days a player hasn't connected", "days"],
  backupDays: ["Days without a working backup", "days"],
};

/** One alert: what it's about, its limit if it has one, and a switch. */
function Rule({ name, on, title, limit, value, children }: { name: string; on: boolean; title: string; limit?: Limit; value?: number; children?: React.ReactNode }) {
  return (
    <div className="setting-row">
      <label htmlFor={`rule-${name}`}>
        {title}
        {children && <span className="sub">{children}</span>}
      </label>
      {limit && (
        <span className="num-unit">
          <input name={limit} type="number" min={ALERT_LIMITS[limit][0]} max={ALERT_LIMITS[limit][1]} defaultValue={value} required aria-label={UNITS[limit][0]} />
          {UNITS[limit][1]}
        </span>
      )}
      <input id={`rule-${name}`} type="checkbox" className="switch" role="switch" name={name} defaultChecked={on} />
    </div>
  );
}

/** The alert rules form (Admin → Settings → Alerts). */
export function AlertRules({ cfg }: { cfg: Awaited<ReturnType<typeof alertSettings>> }) {
  return (
    <form action={saveAlertSettings} className="card list-card rules">
      <div className="list-card-head">
        <div>
          <h2>Alert me when</h2>
          <p className="meta">Checked every 15 minutes. Open alerts are on <Link href="/admin/alerts">Alerts</Link>.</p>
        </div>
      </div>
      <Rule name="sourceErrors" on={cfg.sourceErrors} title="A provider stops working for" limit="sourceGraceHours" value={cfg.sourceGraceHours} />
      <Rule name="guideFailing" on={cfg.guideFailing} title="The guide refresh fails in a row" limit="guideFailures" value={cfg.guideFailures}>
        Also when a feed runs out of guide data, or far fewer channels get a guide
      </Rule>
      <Rule name="expiring" on={cfg.expiring} title="A subscription expires within" limit="expiryDays" value={cfg.expiryDays}>
        Also sets when playlists show amber
      </Rule>
      <Rule name="mirrorDown" on={cfg.mirrorDown} title="A backup server address stops working">
        While another one still works
      </Rule>
      <Rule name="idleDevices" on={cfg.idleDevices} title="A player hasn’t connected for" limit="idleDays" value={cfg.idleDays}>
        For a spare player, turn it off in the player’s ⋯ menu on People
      </Rule>
      <Rule name="playback" on={cfg.playback} title="A TV can’t play">
        3 channels fail within 20 minutes, one fails for 10, or a channel fails on several TVs. Only TV Tender Player reports this.
      </Rule>
      <Rule name="backupOld" on={cfg.backupOld} title="There’s been no working backup for" limit="backupDays" value={cfg.backupDays}>
        Turn it off if you back up another way
      </Rule>
      <Rule name="streamsFull" on={cfg.streamsFull} title="A player starts a channel while all of the subscription’s streams are in use">
        The provider is asked after each start; streams in use then show on People
      </Rule>
      <div className="setting-row">
        <span className="muted">Want them on your phone? Turn on <a href="#phone">phone notifications</a>.</span>
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
      </div>
    </form>
  );
}

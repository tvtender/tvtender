import { ALERT_LOOK } from "@/components/AlertList";
import { SubmitButton } from "@/components/SubmitButton";
import { ALERT_LIMITS, alertSettings } from "@/lib/alerts";
import { saveAlertSettings } from "@/app/admin/alerts/actions";

function Rule({ name, on, children }: { name: string; on: boolean; children: React.ReactNode }) {
  return (
    <label className="list-row rule">
      <input type="checkbox" className="switch" role="switch" name={name} defaultChecked={on} />
      <span className="rule-text">{children}</span>
    </label>
  );
}

function KindIcon({ kind }: { kind: keyof typeof ALERT_LOOK }) {
  const { tone, icon: Icon } = ALERT_LOOK[kind];
  return <Icon className={`tone-${tone}`} size={16} aria-hidden="true" />;
}

const UNITS: Record<keyof typeof ALERT_LIMITS, string> = {
  sourceGraceHours: "Hours a provider may be down",
  guideFailures: "Failed guide refreshes in a row",
  expiryDays: "Days before a subscription expires",
  idleDays: "Days a player hasn't connected",
  backupDays: "Days without a working backup",
};

function Num({ name, value }: { name: keyof typeof ALERT_LIMITS; value: number }) {
  const [min, max] = ALERT_LIMITS[name];
  return (
    <input name={name} type="number" min={min} max={max} defaultValue={value} required aria-label={UNITS[name]} className="sm" style={{ width: 56, margin: 0 }} />
  );
}

/** The alert rules form (Admin → Settings → Alerts). */
export function AlertRules({ cfg }: { cfg: Awaited<ReturnType<typeof alertSettings>> }) {
  return (
    <form action={saveAlertSettings} className="card rules">
      <Rule name="sourceErrors" on={cfg.sourceErrors}>
        <KindIcon kind="SOURCE_ERROR" /> A provider stops working for <Num name="sourceGraceHours" value={cfg.sourceGraceHours} /> hours
      </Rule>
      <Rule name="guideFailing" on={cfg.guideFailing}>
        <KindIcon kind="GUIDE_FAILING" /> The guide refresh fails <Num name="guideFailures" value={cfg.guideFailures} /> times in a row, a feed runs out of guide data, or far fewer channels get a guide
      </Rule>
      <Rule name="expiring" on={cfg.expiring}>
        <KindIcon kind="EXPIRING" /> A subscription expires within <Num name="expiryDays" value={cfg.expiryDays} /> days
      </Rule>
      <Rule name="mirrorDown" on={cfg.mirrorDown}>
        <KindIcon kind="MIRROR_DOWN" /> A backup server address stops working while another still works
      </Rule>
      <Rule name="idleDevices" on={cfg.idleDevices}>
        <KindIcon kind="IDLE_DEVICE" /> A player hasn&apos;t connected for <Num name="idleDays" value={cfg.idleDays} /> days
      </Rule>
      <Rule name="playback" on={cfg.playback}>
        <KindIcon kind="TV_PLAYBACK" /> A TV can&apos;t play (3 channels fail within 20 minutes, or one for 10), or a channel fails on
        several TVs. Only TV Tender Player reports this.
      </Rule>
      <Rule name="backupOld" on={cfg.backupOld}>
        <KindIcon kind="BACKUP_OLD" /> There&apos;s been no working backup for <Num name="backupDays" value={cfg.backupDays} /> days
        (switch it off if you back up another way)
      </Rule>
      <Rule name="streamsFull" on={cfg.streamsFull}>
        <KindIcon kind="STREAMS_FULL" /> A player starts a channel while all of the subscription&apos;s streams are in use (the
        provider is asked after each start; streams in use then show on People)
      </Rule>
      <div className="list-row">
        <span className="hint" style={{ margin: 0 }}>
          Switch spare players off one by one on the People page. The expiry days also set when playlists show amber.
          Get alerts on your phone under Phone notifications, below.
        </span>
        <span className="spacer" />
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
      </div>
    </form>
  );
}

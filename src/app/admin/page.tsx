import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { AlertList } from "@/components/AlertList";
import { Avatar } from "@/components/Avatar";
import { FirstSetup } from "@/components/FirstSetup";
import { sumStats, type GuideStats } from "@/components/GuideCoverage";
import { SourceStatus, Status, type Tone } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import { ONLINE_MS } from "@/lib/activity";
import { alertSettings, openAlerts } from "@/lib/alerts";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { serviceStatus, timeAgo } from "@/lib/status";
import { firstSetup } from "@/lib/first-setup";
import { setupState } from "@/lib/setup-link";
import { possessive, userLabel } from "@/lib/users";
import { updateState } from "@/lib/updates";
import { MessageBar } from "@/components/MessageBar";
import { checkAlertsNow } from "./alerts/actions";

export const metadata = { title: "Home" };

const statusSelect = {
  id: true,
  name: true,
  type: true,
  enabled: true,
  expiresAt: true,
  lastError: true,
  lastCheckedAt: true,
  lastSyncAt: true,
  syncEveryHours: true,
  urls: { select: { lastOkAt: true, lastError: true } },
} as const;

const DAY_MS = 86_400_000;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** "Bedroom", "Bedroom and Den", "3 TVs" */
const tvNames = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names.length} TVs`);

/** One number at the top of Home; the whole tile opens the page it's about. */
function StatTile({ href, label, value, of, tone, children }: { href: string; label: string; value: React.ReactNode; of?: number; tone?: Tone; children?: React.ReactNode }) {
  return (
    <Link href={href} className={`stat-tile${tone ? ` ${tone}` : ""}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        {of != null && <span className="of"> of {of}</span>}
      </span>
      {children}
    </Link>
  );
}

/** Admin home: "is everyone OK?" Four numbers, what needs attention (only when something does), people, playlists. */
export default async function AdminHome() {
  const admin = await requireAdmin(); // layouts and pages render in parallel, so guard the page too
  const upd = await updateState();
  const now = Date.now();
  const [alerts, { idleDays, expiryDays }, people, playlists, lastSync] = await Promise.all([
    openAlerts(),
    alertSettings(),
    db.user.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        disabled: true,
        sources: { select: statusSelect },
        playerLogins: {
          where: { revokedAt: null },
          orderBy: { createdAt: "asc" },
          select: { id: true, name: true, createdAt: true, lastUsedAt: true, idleAlerts: true, setupEnc: true, setupAt: true, setupExpiresAt: true, lastListAt: true },
        },
      },
    }),
    db.source.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        ...statusSelect,
        ownerUserId: true,
        owner: { select: { id: true, name: true, email: true } },
        _count: { select: { channels: true, playerLogins: { where: { revokedAt: null } } } },
        syncLogs: { where: { type: "EPG", status: "OK" }, orderBy: { startedAt: "desc" }, take: 1, select: { stats: true } },
      },
    }),
    db.syncLog.findFirst({ orderBy: { startedAt: "desc" } }),
  ]);
  const idleMs = idleDays * DAY_MS;
  const active = people.filter((p) => p.sources.length > 0 || p.playerLogins.length > 0);
  const others = people.length - active.length;
  // Unassigned first (they're waiting for someone), then in the order they were added.
  playlists.sort((a, b) => Number(a.ownerUserId != null) - Number(b.ownerUserId != null));

  // Same rule as the idle alert: only TVs that have it on, and never-used ones count from when they were added.
  const tvState = (l: (typeof people)[number]["playerLogins"][number]) => {
    const seen = l.lastUsedAt ? now - l.lastUsedAt.getTime() : null;
    return { l, seen, online: seen != null && seen < ONLINE_MS, idle: l.idleAlerts && now - (l.lastUsedAt ?? l.createdAt).getTime() > idleMs };
  };
  const allTvs = people.flatMap((p) => p.playerLogins.map(tvState));
  const idleTvs = allTvs.filter((t) => t.idle && t.seen != null).map((t) => t.l.name);
  const newTvs = allTvs.filter((t) => t.seen == null).map((t) => t.l.name);

  const lists = playlists.map((s) => ({ s, st: serviceStatus(s, null), days: s.expiresAt ? Math.ceil((s.expiresAt.getTime() - now) / DAY_MS) : null }));
  const onLists = lists.filter(({ s }) => s.enabled);
  const broken = onLists.filter(({ st }) => st.level === "problem" || st.level === "ended");
  const nextExpiry = onLists.reduce<number | null>((min, { days }) => (days != null && days > 0 && (min == null || days < min) ? days : min), null);

  const guide = sumStats(playlists.map((s) => (s.syncLogs[0]?.stats ?? {}) as GuideStats).filter((g) => g.visible != null));
  const guidePct = guide.visible > 0 ? Math.round((guide.matched / guide.visible) * 100) : null;

  // Shown until a first TV has connected.
  const setup = await firstSetup(admin.userId);
  // The first TV just connected through its setup link: say so where the card was.
  const tvs = people.flatMap((p) => p.playerLogins.map((l) => ({ p, l })));
  const only = tvs.length === 1 ? tvs[0] : null;
  const justConnected =
    only && setupState(only.l) === "connected" && now - only.l.lastListAt!.getTime() < 15 * 60_000 ? only : null;

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <h1>Home</h1>
          <p>
            {plural(people.length, "person", "people")} · {plural(playlists.length, "playlist")} ·{" "}
            {!lastSync
              ? "nothing synced yet"
              : `last ${lastSync.type === "EPG" ? "guide" : "channel"} update ${timeAgo(lastSync.startedAt)}${lastSync.status === "ERROR" ? " (failed)" : lastSync.status === "RUNNING" ? " (running)" : ""}`}
          </p>
        </div>
        {/* The setup card has its own next step. */}
        {!setup && (
          <>
            <span className="spacer" />
            <form action={checkAlertsNow}>
              <SubmitButton className="secondary" title="Checks for new alerts and shows them" pendingText="Checking…">
                <RefreshCw size={14} aria-hidden="true" /> Check now
              </SubmitButton>
            </form>
            <Link href="/admin/users?add=1" className="button-link">+ Add a person</Link>
          </>
        )}
      </div>

      {upd.available && (
        <MessageBar tone="info">
          TV Tender {upd.latest} is available (this server runs {upd.current}). <Link href="/admin/settings#updates">How to update</Link>
        </MessageBar>
      )}

      {setup && <FirstSetup s={setup} />}
      {justConnected && (
        <MessageBar tone="success" title={`${justConnected.p.role === "ADMIN" ? "Your" : possessive(userLabel(justConnected.p))} ${justConnected.l.name} TV is connected.`} dismissible={false}>
          Add more TVs and people on <Link href="/admin/users">People</Link>.
        </MessageBar>
      )}

      {!setup && (
        <div className="stat-tiles">
          <StatTile href="/admin/users" label="TVs online now" value={allTvs.filter((t) => t.online).length} of={allTvs.length}>
            {idleTvs.length > 0 ? (
              <span className="stat-note tone-warning">{tvNames(idleTvs)} not seen for {idleDays}+ days</span>
            ) : (
              <span className="stat-note">{newTvs.length > 0 ? `${tvNames(newTvs)} never connected` : allTvs.length === 0 ? "No TVs yet" : "Online means used in the last 5 minutes"}</span>
            )}
          </StatTile>
          <StatTile href="/admin/sources" label="Playlists working" value={onLists.filter(({ st }) => st.level === "ok").length} of={onLists.length}>
            {broken.length > 0 ? (
              <span className="stat-note tone-error">{broken.length === 1 ? `${broken[0].s.name} ${broken[0].st.level === "ended" ? "has expired" : "has a problem"}` : `${broken.length} need attention`}</span>
            ) : nextExpiry != null ? (
              <span className={`stat-note ${nextExpiry <= expiryDays ? "tone-warning" : "tone-success"}`}>Next expiry in {plural(nextExpiry, "day")}</span>
            ) : (
              <span className="stat-note">{onLists.length ? "No expiry dates" : "None yet"}</span>
            )}
          </StatTile>
          <StatTile href="/admin/guides" label="Channels with a guide" value={guidePct == null ? "–" : `${guidePct}%`}>
            {guidePct == null ? (
              <span className="stat-note">Not matched yet</span>
            ) : (
              <>
                <span className="stat-bar" aria-hidden="true"><i style={{ width: `${guidePct}%` }} /></span>
                <span className="stat-note">{guide.matched.toLocaleString("en-US")} of {guide.visible.toLocaleString("en-US")} visible channels</span>
              </>
            )}
          </StatTile>
          <StatTile href="/admin/alerts" label="Open alerts" value={alerts.length} tone={alerts.length ? "warning" : undefined}>
            <span className={alerts.length ? "stat-note" : "stat-note tone-success"}>{alerts.length ? "See what needs attention" : "Nothing needs attention"}</span>
          </StatTile>
        </div>
      )}

      {alerts.length > 0 && (
        <section className="card list-card">
          <div className="list-card-head">
            <h2>Needs attention</h2>
            <Link href="/admin/alerts">All alerts</Link>
          </div>
          <AlertList alerts={alerts.slice(0, 5)} />
        </section>
      )}

      {/* While the setup card shows, empty lists would only repeat it. */}
      <div className="home-lists">
        {(!setup || active.length > 0) && (
          <section className="card list-card">
            <div className="list-card-head">
              <h2>People</h2>
              <Link href="/admin/users">Open People</Link>
            </div>
            {active.length === 0 && (
              <p className="empty">
                Nobody set up yet. Start on <Link href="/admin/users?add=1">People</Link>: add a person, then give them a playlist and add a player.
              </p>
            )}
            {active.map((p) => (
              <div key={p.id} className="home-row">
                <Avatar name={userLabel(p)} />
                <div className="home-row-main">
                  <span className="home-row-name">
                    <Link href={`/admin/users#user-${p.id}`}>{userLabel(p)}</Link>
                    {p.disabled && <Status tone="neutral" label="Disabled" />}
                  </span>
                  <span className="pills">
                    {p.playerLogins.length === 0 && <span className="muted">No TVs yet</span>}
                    {p.playerLogins.map(tvState).map(({ l, seen, online, idle }) => (
                      <span key={l.id} className={`pill ${online ? "success" : idle ? "warning" : "neutral"}`}>
                        <span className={`dot ${online ? "success" : idle ? "warning" : ""}`} aria-hidden="true" />
                        {l.name} · {online ? "online" : seen == null ? "never connected" : `seen ${timeAgo(l.lastUsedAt!)}`}
                      </span>
                    ))}
                  </span>
                </div>
              </div>
            ))}
            {others > 0 && (
              <p className="list-card-foot">{others === 1 ? "1 more person has" : `${others} more people have`} no playlist or TV yet.</p>
            )}
          </section>
        )}

        {(!setup || playlists.length > 0) && (
          <section className="card list-card">
            <div className="list-card-head">
              <h2>Playlists</h2>
              <Link href="/admin/sources">Open Playlists</Link>
            </div>
            {playlists.length === 0 && (
              <p className="empty">
                No playlists yet. <Link href="/admin/sources?add=1#add-source">Add one</Link> or{" "}
                <Link href="/admin/sources/scan">test a list of links</Link> first.
              </p>
            )}
            {lists.map(({ s, st, days }) => (
              <div key={s.id} className="home-row">
                <div className="home-row-main">
                  <span className="home-row-name"><Link href={`/admin/sources/${s.id}`}>{s.name}</Link></span>
                  <span className="muted">
                    {s.owner ? userLabel(s.owner) : "Unassigned"}
                    {s._count.playerLogins > 0 && ` · ${plural(s._count.playerLogins, "TV")}`}
                    {` · ${plural(s._count.channels, "channel")}`}
                  </span>
                </div>
                <span className="as-pill"><SourceStatus st={st} expiresAt={s.expiresAt} enabled={s.enabled} warnDays={expiryDays} /></span>
                <span className="home-row-end">{days == null ? "No expiry" : days > 0 ? `${plural(days, "day")} left` : "Expired"}</span>
              </div>
            ))}
          </section>
        )}
      </div>
    </>
  );
}

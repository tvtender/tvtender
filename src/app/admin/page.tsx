import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { AlertList } from "@/components/AlertList";
import { FirstSetup } from "@/components/FirstSetup";
import { Dot, ExpiryStatus, SourceStatus, type Tone } from "@/components/Status";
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
  urls: { select: { lastOkAt: true, lastError: true } },
} as const;

const line = { display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap", padding: "0.45rem 0", borderBottom: "1px solid var(--border)" } as const;
const small = { fontSize: "0.9rem" } as const;

/** Admin home: "is everyone OK?" Alerts (only when there are some), people, then playlists. */
export default async function AdminHome() {
  const admin = await requireAdmin(); // layouts and pages render in parallel, so guard the page too
  const upd = await updateState();
  const now = Date.now();
  const [alerts, { idleDays, expiryDays }, people, playlists, channels, programs, lastSync] = await Promise.all([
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
        maxConnections: true,
        owner: { select: { id: true, name: true, email: true } },
        _count: { select: { channels: true, playerLogins: { where: { revokedAt: null } } } },
      },
    }),
    db.channel.count(),
    db.program.count(),
    db.syncLog.findFirst({ orderBy: { startedAt: "desc" } }),
  ]);
  const idleMs = idleDays * 86_400_000;
  const active = people.filter((p) => p.sources.length > 0 || p.playerLogins.length > 0);
  const others = people.length - active.length;
  // Unassigned first (they're waiting for someone), then in the order they were added.
  playlists.sort((a, b) => Number(a.ownerUserId != null) - Number(b.ownerUserId != null));

  // Shown until a first TV has connected.
  const setup = await firstSetup(admin.userId);
  // The first TV just connected through its setup link: say so where the card was.
  const tvs = people.flatMap((p) => p.playerLogins.map((l) => ({ p, l })));
  const only = tvs.length === 1 ? tvs[0] : null;
  const justConnected =
    only && setupState(only.l) === "connected" && now - only.l.lastListAt!.getTime() < 15 * 60_000 ? only : null;

  return (
    <>
      <h1>Home</h1>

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

      {alerts.length > 0 && (
        <div className="card" style={{ marginBottom: "1rem" }}>
          <h2 style={{ marginTop: 0, display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <TriangleAlert className="tone-warning" size={18} aria-hidden="true" /> {alerts.length} alert{alerts.length === 1 ? "" : "s"}{" "}
            <Link href="/admin/alerts" style={{ fontSize: "0.9rem", fontWeight: 400 }}>All alerts →</Link>
          </h2>
          <AlertList alerts={alerts.slice(0, 5)} />
        </div>
      )}

      {/* While the setup card shows, empty lists would only repeat it. */}
      {(!setup || active.length > 0) && (
        <>
          <h2>People</h2>
          <div className="card">
            {active.length === 0 && (
              <p className="empty">
                Nobody set up yet. Start on <Link href="/admin/users">People</Link>: add a person, then give them a playlist and add a player.
              </p>
            )}
            {active.map((p) => {
              const statuses = p.sources.map((s) => ({ s, st: serviceStatus(s, null) }));
              const playlistBad = statuses.some(({ st }) => st.level === "problem" || st.level === "ended");
              const players = p.playerLogins.map((l) => {
                const seen = l.lastUsedAt ? now - l.lastUsedAt.getTime() : null;
                const online = seen != null && seen < ONLINE_MS;
                // Same rule as the idle alert: never-used players count from when they were created.
                const idle = l.idleAlerts && now - (l.lastUsedAt ?? l.createdAt).getTime() > idleMs;
                return { l, seen, online, idle };
              });
              const anyIdle = players.some((x) => x.idle);
              const anyOnline = players.some((x) => x.online);
              const [tone, dotLabel]: [Tone, string] = p.disabled
                ? ["neutral", "Disabled"]
                : playlistBad || anyIdle
                  ? ["error", "Needs attention"]
                  : anyOnline
                    ? ["success", "A player is online"]
                    : players.length
                      ? ["warning", "No player online"]
                      : ["neutral", "No players"];
              return (
                <div key={p.id} style={line}>
                  <Dot tone={tone} hollow={players.length === 0 || p.disabled} label={dotLabel} />
                  <Link href={`/admin/users#user-${p.id}`} style={{ fontWeight: 600, minWidth: 90 }}>{userLabel(p)}</Link>
                  <span className="muted" style={small}>
                    {players.length === 0
                      ? "no players"
                      : players
                          .map(({ l, seen, online }) =>
                            `${l.name} ${online ? "online" : seen == null ? "never connected" : `seen ${timeAgo(l.lastUsedAt!)}`}`,
                          )
                          .join(" · ")}
                  </span>
                  <span style={{ flex: 1 }} />
                  <span style={{ ...small, display: "inline-flex", gap: "6px" }}>
                    {statuses.length === 0 ? (
                      <span className="muted">no playlist</span>
                    ) : (
                      statuses.map(({ s, st }, i) => (
                        <span key={s.id} className="inline-status">
                          {i > 0 && <span className="muted">·</span>}
                          {s.name} <SourceStatus st={st} expiresAt={s.expiresAt} enabled={s.enabled} warnDays={expiryDays} iconOnly />
                        </span>
                      ))
                    )}
                  </span>
                </div>
              );
            })}
            {others > 0 && (
              <p className="muted legend">
                <span>
                  + {others} {others === 1 ? "person" : "people"} with no playlist or player yet. <Link href="/admin/users">People →</Link>
                </span>
              </p>
            )}
          </div>
          {active.length > 0 && (
            <p className="muted legend below">
              <span><Dot tone="success" label="green" /> a player online now</span>
              <span><Dot tone="warning" label="amber" /> players, none online</span>
              <span><Dot tone="error" label="red" /> a playlist problem or a player not seen for {idleDays}+ days</span>
            </p>
          )}
        </>
      )}

      {(!setup || playlists.length > 0) && (
        <>
          <h2>Playlists</h2>
          <div className="card">
            {playlists.length === 0 && (
              <p className="empty">
                No playlists yet. <Link href="/admin/sources?add=1#add-source">Add one</Link> or{" "}
                <Link href="/admin/sources/scan">test a list of links</Link> first.
              </p>
            )}
            {playlists.map((s) => {
              const st = serviceStatus(s, null);
              const players = s._count.playerLogins;
              return (
                <div key={s.id} style={line}>
                  <SourceStatus st={st} expiresAt={s.expiresAt} enabled={s.enabled} warnDays={expiryDays} iconOnly />
                  <Link href={`/admin/sources/${s.id}`} style={{ fontWeight: 600, minWidth: 90, maxWidth: "calc(100% - 28px)" }}>{s.name}</Link>
                  <span style={small}>
                    {s.owner ? (
                      <Link href={`/admin/users#user-${s.owner.id}`}>{userLabel(s.owner)}</Link>
                    ) : (
                      <span className="badge">unassigned</span>
                    )}
                  </span>
                  <span className="muted" style={small}>
                    {players} player{players === 1 ? "" : "s"}
                    {s.maxConnections != null && ` · ${s.maxConnections} stream${s.maxConnections === 1 ? "" : "s"} at once`}
                    {` · ${s._count.channels.toLocaleString()} channels`}
                  </span>
                  <span style={{ flex: 1 }} />
                  <ExpiryStatus expiresAt={s.expiresAt} warnDays={expiryDays} />
                </div>
              );
            })}
          </div>
        </>
      )}

      <p className="muted" style={{ marginTop: "12px", fontSize: "13px" }}>
        {people.length} {people.length === 1 ? "person" : "people"} · {playlists.length} playlist{playlists.length === 1 ? "" : "s"} ·{" "}
        {channels.toLocaleString()} channels · {programs.toLocaleString()} guide entries ·{" "}
        {!lastSync
          ? "nothing synced yet"
          : `last ${lastSync.type === "EPG" ? "guide" : "channel"} update ${timeAgo(lastSync.startedAt)}${lastSync.status === "ERROR" ? " (failed)" : lastSync.status === "RUNNING" ? " (running)" : ""}`}
      </p>
    </>
  );
}

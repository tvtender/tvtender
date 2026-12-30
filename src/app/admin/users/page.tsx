import { CirclePause, ListVideo, Tv } from "lucide-react";
import { carriedNote } from "@/lib/carry-fixes";
import { tvIdsNote } from "@/lib/tv-ids";
import Link from "next/link";
import { Ago, EVENT_LABEL, flag } from "@/components/ActivityBits";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { Avatar } from "@/components/Avatar";
import { Menu } from "@/components/Menu";
import { MessageBar } from "@/components/MessageBar";
import { PersonHead } from "@/components/PersonHead";
import { PlayerLoginDetails } from "@/components/PlayerLoginDetails";
import { SetupLink } from "@/components/SetupLink";
import { TvAppSetup } from "@/components/TvAppSetup";
import { TvCard } from "@/components/TvCard";
import { tvAppsOn } from "@/lib/tv-apps";
import { RowDisclosure } from "@/components/RowDisclosure";
import { Dot, SourceStatus, Status, type Tone } from "@/components/Status";
import { appName, deviceHint, ONLINE_MS } from "@/lib/activity";
import { alertSettings } from "@/lib/alerts";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { setupState } from "@/lib/setup-link";
import { serviceStatus, timeAgo } from "@/lib/status";
import { PLAYER_MIN, playerVersion } from "@/lib/player-app";
import { compareVersions } from "@/lib/updates";
import { problemOutcome, REASONS } from "@/lib/playback";
import { userLabel } from "@/lib/users";
import { setIdleAlerts } from "../alerts/actions";
import { assignSource } from "../sources/actions";
import { createPlayerLogin, movePlayerLogin, revokePlayerLogin } from "../sources/player-actions";
import { setUserGroup } from "./group-actions";
import { allowSignIn, createManagedUser, createUser, deleteUser, removeSignIn, resetPassword, setUserDisabled } from "./actions";
import { SubmitButton } from "@/components/SubmitButton";
import { streamsInUse } from "@/lib/streams";

export const metadata = { title: "People" };

const ERRORS: Record<string, string> = {
  email: "Enter a valid email address.",
  name: "Enter a name.",
  password: "Passwords must be at least 10 characters.",
  exists: "Someone with that email already exists.",
  self: "You can't do that to your own account.",
  managed: "That person has no website login. Use “Allow website login” to give them one.",
  adminLogin: "Admins always keep a website login.",
  move: "That playlist belongs to someone else now. Pick another one.",
  confirmDelete: "Tick the box to confirm deleting that person.",
  hasPlayers: "Players use that playlist, so it can't change owner. Move or revoke them first.",
  owner: "That person doesn't exist any more.",
  appsOff: "TV Tender apps are off. Turn them on in Settings → TV Tender apps first.",
};
const NOTICES: Record<string, string> = {
  created: "Person added.",
  deleted: "Person deleted. Their players stopped working and were removed.",
  createdManaged: "Person added. Add a player for their TV below and pick its playlist.",
  reset: "Password reset. They were signed out of all devices.",
  signIn: "They can now sign in to the website.",
  managed: "Website login removed and they were signed out. Their playlists and players are unchanged.",
  tv: "Player added. Type the server, username and password shown below into the TV app.",
  tvClaimed: "Playlist given to them and player added. Type the server, username and password shown below into the TV app.",
  unassigned: "Playlist moved back to the unassigned pool.",
  moved: "Playlist changed. The player keeps the same login and picks up the new channels the next time the app reloads its list; channel numbers may change.",
  movedClaimed: "Playlist given to them and the player switched to it. The player keeps the same login and picks up the new channels the next time the app reloads its list; channel numbers may change.",
  appCode: "Setup code created. Text the server address and code below to whoever sets up the TV; it works once, for 7 days.",
  appCodeCancelled: "Setup code canceled.",
  setupLink: "Setup link created. Scan the code below, or send the link to whoever is at the TV.",
  setupLinkCancelled: "Setup link canceled.",
};

const ACTIVE_STREAM_MS = 15 * 60_000;
const small = { fontSize: "13px" } as const;

export default async function PeoplePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string; tv?: string; n?: string; fixes?: string; ids?: string; group?: string; add?: string }>;
}) {
  const admin = await requireAdmin();
  const { error, ok, tv, n, fixes, ids, add, group: filter = "" } = await searchParams;
  const [unassigned, allUsers, { idleDays, expiryDays }, groups, tvApps] = await Promise.all([
    db.source.findMany({ where: { ownerUserId: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, enabled: true } }),
    db.user.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        disabled: true,
        groupId: true,
        lastLoginAt: true,
        passwordHash: true, // only checked for null below, never rendered
        _count: { select: { sessions: true } },
        sources: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            name: true,
            type: true,
            enabled: true,
            expiresAt: true,
            maxConnections: true,
            activeConnections: true,
            activeCheckedAt: true,
            lastError: true,
            lastCheckedAt: true,
            lastSyncAt: true,
            syncEveryHours: true,
            urls: { select: { lastOkAt: true, lastError: true } },
          },
        },
        playerLogins: {
          where: { revokedAt: null },
          orderBy: { createdAt: "asc" },
          include: { events: { orderBy: { at: "desc" }, take: 12 }, problems: { orderBy: { startedAt: "desc" }, take: 8 }, _count: { select: { channels: true } } },
        },
      },
    }),
    alertSettings(),
    db.userGroup.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    tvAppsOn(),
  ]);
  const now = Date.now();

  // Groups: filter tabs and one section per group. "none" = people without a group.
  const groupIds = new Set(groups.map((g) => g.id));
  const groupOf = (u: { groupId: string | null }) => (u.groupId && groupIds.has(u.groupId) ? u.groupId : "none");
  const active = filter === "none" || groupIds.has(filter) ? filter : "";
  // People with nothing set up yet go last.
  const empty = (u: { sources: unknown[]; playerLogins: unknown[] }) => u.sources.length === 0 && u.playerLogins.length === 0;
  const users = (active ? allUsers.filter((u) => groupOf(u) === active) : [...allUsers]).sort((a, b) => Number(empty(a)) - Number(empty(b)));
  const sections = groups.length
    ? [...groups.map((g) => ({ key: g.id, name: g.name })), { key: "none", name: "No group" }]
        .filter((sec) => !active || sec.key === active)
        .map((sec) => ({ ...sec, users: users.filter((u) => groupOf(u) === sec.key) }))
        .filter((sec) => sec.users.length > 0 || sec.key !== "none")
    : [{ key: "all", name: "", users }];
  const tabCount = (key: string) => (key ? allUsers.filter((u) => groupOf(u) === key).length : allUsers.length);
  const isOn = (l: { lastUsedAt: Date | null }) => l.lastUsedAt != null && now - l.lastUsedAt.getTime() < ONLINE_MS;
  const isIdle = (l: { idleAlerts: boolean; lastUsedAt: Date | null }) => l.idleAlerts && l.lastUsedAt != null && now - l.lastUsedAt.getTime() > idleDays * 86_400_000;
  const summary = (list: typeof users) => {
    const players = list.flatMap((u) => u.playerLogins);
    const idle = players.filter(isIdle).length;
    return [
      `${list.length} ${list.length === 1 ? "person" : "people"}`,
      players.length ? `${players.filter(isOn).length} of ${players.length} TV${players.length === 1 ? "" : "s"} on now` : "no TVs yet",
      idle ? `${idle} TV${idle === 1 ? "" : "s"} not seen for ${idleDays}+ days` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const groupOptions = [{ value: "", label: "No group" }, ...groups.map((g) => ({ value: g.id, label: g.name }))];

  return (
    <>
      <RowDisclosure
        className="people-head"
        toggleText="+ Add a person"
        toggleLabel="Add a person"
        defaultOpen={add === "1" || allUsers.length <= 1 || ["email", "name", "password", "exists"].includes(error ?? "")}
        head={
          <>
            <div className="page-title">
              <h1>People</h1>
              {!groups.length && allUsers.length > 0 && <p className="people-summary">{summary(allUsers)}</p>}
            </div>
            {groups.length > 0 && (
              <nav className="tabs" aria-label="Show a group">
                {[{ key: "", name: "All" }, ...groups.map((g) => ({ key: g.id, name: g.name })), { key: "none", name: "No group" }].map((t) => (
                  <Link
                    key={t.key || "all"}
                    href={t.key ? `/admin/users?group=${t.key}` : "/admin/users"}
                    className={active === t.key ? "active" : undefined}
                    aria-current={active === t.key ? "page" : undefined}
                  >
                    {t.name} <span className="n">{tabCount(t.key)}</span>
                  </Link>
                ))}
              </nav>
            )}
            <span className="spacer" />
          </>
        }
      >
        <div className="card add-person" id="add-person">
          <form action={createManagedUser} className="row-form">
            <span className="add-kind" title="You run their playlists and players; they never sign in. You can give them a website login later under Account.">
              Watches TV only
            </span>
            <input name="name" required maxLength={100} placeholder="Name, e.g. Mom" aria-label="Name" />
            <input name="email" type="email" placeholder="Email (optional)" aria-label="Email (optional)" />
            {groups.length > 0 && (
              <select key={active} name="groupId" defaultValue={active === "none" ? "" : active} aria-label="Group">
                {groupOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            )}
            <SubmitButton pendingText="Adding…">Add person</SubmitButton>
          </form>
          <form action={createUser} className="row-form">
            <span className="add-kind" title="Signs in to this website. A default profile is created automatically.">Can sign in</span>
            <input name="email" type="email" required placeholder="Email" aria-label="Email" />
            <input name="name" placeholder="Name" aria-label="Name" />
            <input name="password" type="password" minLength={10} required autoComplete="new-password" placeholder="Password (10+)" aria-label="Password" />
            <select name="role" defaultValue="USER" aria-label="Role">
              <option value="USER">User</option>
              <option value="ADMIN">Admin</option>
            </select>
            {groups.length > 0 && (
              <select key={active} name="groupId" defaultValue={active === "none" ? "" : active} aria-label="Group">
                {groupOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            )}
            <SubmitButton pendingText="Adding…">Add person</SubmitButton>
          </form>
          <p className="muted" style={{ fontSize: "12px", margin: 0 }}>
            Most people only watch TV: you manage their playlists and players. You can give them a website login later under Account.
          </p>
        </div>
      </RowDisclosure>
      {error && ERRORS[error] && <MessageBar tone="error">{ERRORS[error]}</MessageBar>}
      {ok && NOTICES[ok] && (
        <MessageBar tone="success">
          {NOTICES[ok]}
          {ok === "deleted" && Number(n) > 0 && ` ${n} playlist${n === "1" ? " is" : "s are"} back in the unassigned pool, ready to give to someone else.`}
          {carriedNote(fixes) && ` ${carriedNote(fixes)}`}
          {tvIdsNote(ids) && ` ${tvIdsNote(ids)}`}
        </MessageBar>
      )}

      {sections.map((sec) => (
      <section key={sec.key} className="people-group" aria-label={sec.name || undefined}>
        {sec.name && (
          <div className="people-group-head">
            <h2>{sec.name}</h2>
            <span className="meta">{summary(sec.users)}</span>
          </div>
        )}
      {sec.users.length === 0 && <p className="empty card">Nobody in {sec.name} yet. Pick it in the Group dropdown on a person's card.</p>}
      <div className="people-cards">
        {sec.users.map((u) => {
          const signIn = u.passwordHash != null;
          const isSelf = u.id === admin.userId;
          const label = userLabel(u);
          const playlistOptions = u.sources.map((s) => ({ value: s.id, label: s.enabled ? s.name : `${s.name} (paused)` }));
          // A player can use one of the person's playlists or take one from the unassigned pool.
          const playerOptions = [
            ...playlistOptions.map((o) => ({ ...o, group: unassigned.length ? `${label}'s playlists` : undefined })),
            ...unassigned.map((s) => ({ value: s.id, label: `${s.name} (unassigned${s.enabled ? "" : ", paused"})`, group: "Unassigned (gives it to them)" })),
          ];
          const playersOn = (sourceId: string) => u.playerLogins.filter((l) => l.sourceId === sourceId);
          return (
            <section key={u.id} id={`user-${u.id}`} className="card person-card">
              <PersonHead
                head={
                  <>
                    <Avatar name={label} active={!empty(u)} />
                    <div className="person-name">
                      <div className="person-title">
                        <h2>{label}</h2>
                        {u.name && u.email && <span className="muted" style={{ ...small, overflowWrap: "anywhere" }}>{u.email}</span>}
                        {u.role === "ADMIN" && <span className="badge admin">admin</span>}
                        {u.disabled && <Status tone="neutral" icon={CirclePause} label="Disabled" />}
                      </div>
                      <PersonStatus players={u.playerLogins} isOn={isOn} isIdle={isIdle} idleDays={idleDays}>
                        {!signIn
                          ? "managed by you, no website login"
                          : u.lastLoginAt
                            ? `website: signed in ${timeAgo(u.lastLoginAt)}`
                            : "website: never signed in"}
                      </PersonStatus>
                    </div>
                    {groups.length > 0 && (
                      <form action={setUserGroup} className="row-form group-pick">
                        <input type="hidden" name="userId" value={u.id} />
                        {active && <input type="hidden" name="back" value={active} />}
                        <AutoSubmitSelect name="groupId" value={groupIds.has(u.groupId ?? "") ? u.groupId! : ""} options={groupOptions} label={`Group for ${label}`} />
                      </form>
                    )}
                  </>
                }
                panels={[
                  {
                    key: "account",
                    text: `Account${u._count.sessions > 0 ? ` · ${u._count.sessions} session${u._count.sessions === 1 ? "" : "s"}` : ""}`,
                    label: `Account settings for ${label}`,
                    content: (
                <div className="account-panel">
                <div style={{ display: "flex", gap: "8px 12px", flexWrap: "wrap", alignItems: "center" }}>
                  {!isSelf && (
                    <form action={setUserDisabled}>
                      <input type="hidden" name="userId" value={u.id} />
                      <input type="hidden" name="disabled" value={String(!u.disabled)} />
                      <SubmitButton className={u.disabled ? "secondary" : "danger"} pendingText="Saving…">
                        {u.disabled ? "Enable" : "Disable"}
                      </SubmitButton>
                    </form>
                  )}
                  {signIn ? (
                    <>
                      <form action={resetPassword} className="inline">
                        <input type="hidden" name="userId" value={u.id} />
                        <input
                          name="password"
                          type="password"
                          placeholder="New password"
                          minLength={10}
                          required
                          autoComplete="new-password"
                          aria-label={`New password for ${label}`}
                        />
                        <SubmitButton className="secondary" pendingText="Saving…">Reset password</SubmitButton>
                      </form>
                      {!isSelf && u.role !== "ADMIN" && (
                        <form action={removeSignIn}>
                          <input type="hidden" name="userId" value={u.id} />
                          <SubmitButton className="link" title="Signs them out; playlists and players stay" pendingText="Saving…">
                            Remove website login
                          </SubmitButton>
                        </form>
                      )}
                    </>
                  ) : (
                    <form action={allowSignIn} className="inline">
                      <input type="hidden" name="userId" value={u.id} />
                      <input name="email" type="email" placeholder="Email" defaultValue={u.email ?? ""} required aria-label={`Email for ${label}`} />
                      <input
                        name="password"
                        type="password"
                        placeholder="Password"
                        minLength={10}
                        required
                        autoComplete="new-password"
                        aria-label={`Password for ${label}`}
                      />
                      <SubmitButton className="secondary" pendingText="Saving…">Allow website login</SubmitButton>
                    </form>
                  )}
                </div>
                {!isSelf && (
                  <form action={deleteUser} className="inline danger-zone">
                    <input type="hidden" name="userId" value={u.id} />
                    <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", margin: 0 }}>
                      <input type="checkbox" name="confirm" required />
                      Delete {label} for good
                    </label>
                    <SubmitButton className="danger" pendingText="Deleting…">Delete person</SubmitButton>
                    <span className="muted" style={small}>
                      {u.sources.length > 0
                        ? `${u.sources.length} playlist${u.sources.length === 1 ? " goes" : "s go"} back to unassigned`
                        : "No playlists"}
                      {u.playerLogins.length > 0
                        ? ` · ${u.playerLogins.length} player${u.playerLogins.length === 1 ? "" : "s"} stop${u.playerLogins.length === 1 ? "s" : ""} working and ${u.playerLogins.length === 1 ? "is" : "are"} deleted`
                        : " · no players"}
                      . Use Disable instead to pause them and keep everything.
                    </span>
                  </form>
                )}
                </div>
                    ),
                  },
                  ...(playerOptions.length > 0
                    ? [{
                        key: "new-player",
                        text: "+ New player",
                        label: `Add a player for ${label}`,
                        content: (
                  <form action={createPlayerLogin} className="row-form new-player-form">
                    <input type="hidden" name="back" value="users" />
                    <input type="hidden" name="userId" value={u.id} />
                    <input name="name" placeholder="e.g. Living room TV" maxLength={60} aria-label="Player name" />
                    {u.sources.length === 1 && unassigned.length === 0 ? (
                      <input type="hidden" name="sourceId" value={u.sources[0].id} />
                    ) : (
                      <select name="sourceId" defaultValue={u.sources.find((s) => s.enabled)?.id ?? playerOptions[0].value} aria-label="Playlist">
                        {[...new Set(playerOptions.map((o) => o.group))].map((g) => {
                          const opts = playerOptions.filter((o) => o.group === g).map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ));
                          return g ? <optgroup key={g} label={g}>{opts}</optgroup> : opts;
                        })}
                      </select>
                    )}
                    <SubmitButton className="secondary" pendingText="Adding…">Add player</SubmitButton>
                  </form>
                        ),
                      }]
                    : []),
                ]}
              />
              {playerOptions.length === 0 && (
                <p className="person-note">
                  No playlists to use: <Link href={`/admin/sources?add=1&owner=${u.id}#add-source`}>add one</Link> first.
                </p>
              )}

              {u.sources.length > 0 && (
                <div className="person-lists">
              {u.sources.map((s) => {
                const st = serviceStatus(s, null);
                const players = playersOn(s.id);
                const streaming = players.filter((l) => l.lastPlayAt && now - l.lastPlayAt.getTime() < ACTIVE_STREAM_MS).length;
                return (
                  <div key={s.id} className="list-row">
                    <Link href={`/admin/sources/${s.id}`} className="row-name">{s.name}</Link>
                    <SourceStatus st={st} expiresAt={s.expiresAt} enabled={s.enabled} warnDays={expiryDays} />
                    <span className="muted" style={small}>
                      {s.type === "M3U" ? "M3U" : "Xtream"}
                      {s.expiresAt && ` · expires ${s.expiresAt.toISOString().slice(0, 10)}`}
                      {` · ${players.length} player${players.length === 1 ? "" : "s"}`}
                      {streaming > 0 && ` · ${streaming} started a channel in the last 15 min`}
                    </span>
                    {(() => {
                      const inUse = streamsInUse(s);
                      if (!inUse) return null;
                      const full = s.maxConnections != null && inUse >= s.maxConnections;
                      return (
                        <Status
                          tone={full ? "warning" : "neutral"}
                          label={`${inUse}${s.maxConnections != null ? ` of ${s.maxConnections}` : ""} stream${inUse === 1 && s.maxConnections == null ? "" : "s"} in use`}
                          title={`The provider's count, ${Math.max(1, Math.round((Date.now() - s.activeCheckedAt!.getTime()) / 60_000))} min ago`}
                        />
                      );
                    })()}
                    {s.maxConnections != null && players.length > s.maxConnections && (
                      <Status tone="warning" label={`provider allows ${s.maxConnections} at once`} title="More players than the provider allows streams at once" />
                    )}
                    <span className="spacer" />
                    {players.length === 0 && (
                      <Menu label={`More actions for ${s.name}`}>
                        <form action={assignSource}>
                          <input type="hidden" name="id" value={s.id} />
                          <input type="hidden" name="ownerUserId" value="" />
                          <input type="hidden" name="back" value="users" />
                          <SubmitButton className="menu-item" pendingText="Saving…">Unassign (back to the pool)</SubmitButton>
                        </form>
                      </Menu>
                    )}
                  </div>
                );
              })}
                </div>
              )}

              {u.playerLogins.length > 0 && (
              <div className="tv-grid">
              {u.playerLogins.map((l) => {
                const seen = l.lastUsedAt ? now - l.lastUsedAt.getTime() : null;
                const online = seen != null && seen < ONLINE_MS;
                const idle = seen != null && seen > idleDays * 86_400_000;
                const [tone, state]: [Tone, string] =
                  seen == null ? ["neutral", "Never connected"] : online ? ["success", "Online"] : idle ? ["warning", `Not seen for ${idleDays}+ days`] : ["neutral", "Offline"];
                const app = appName(l.lastUserAgent);
                const player = appName(l.lastPlayerUa);
                const appVer = playerVersion(l.lastUserAgent);
                const oldApp = appVer != null && compareVersions(appVer, PLAYER_MIN) < 0;
                const device = deviceHint(l.lastPlayerUa) ?? deviceHint(l.lastUserAgent);
                const setup = setupState(l);
                return (
                  <TvCard
                    // A new setup link opens the card it was made on, also when the address stays the same.
                    key={`${l.id}:${tv === l.id ? (l.setupAt?.getTime() ?? "") : ""}`}
                    name={l.name}
                    defaultOpen={tv === l.id}
                    head={
                      <>
                        <div className="tv-head">
                          <Tv size={20} aria-hidden="true" />
                          <strong className="row-name">{l.name}</strong>
                          {oldApp && <span className="badge update" title={`TV Tender Player ${appVer} is out of date`}>app update</span>}
                          <span className={`pill ${tone}`}>{state}</span>
                      <Menu label={`More actions for ${l.name}`}>
                        <form action={setIdleAlerts}>
                          <input type="hidden" name="id" value={l.id} />
                          <input type="hidden" name="on" value={l.idleAlerts ? "0" : "1"} />
                          <SubmitButton className="menu-item" title={`Alert when this player hasn't connected for ${idleDays} days`} pendingText="Saving…">
                            {l.idleAlerts ? "Idle alerts: on (turn off for a spare player)" : "Idle alerts: off (turn on)"}
                          </SubmitButton>
                        </form>
                        <Link href={`/admin/sources/${l.sourceId}/players`} className="menu-item">Open its playlist</Link>
                        <form action={revokePlayerLogin}>
                          <input type="hidden" name="id" value={l.id} />
                          <SubmitButton className="menu-item danger" pendingText="Revoking…">Revoke (stops working now)</SubmitButton>
                        </form>
                      </Menu>
                        </div>
                        <p className="tv-line">
                          {app && `${app} · `}
                          {seen == null
                            ? "No app has signed in yet"
                            : online
                              ? l.lastChannel && l.lastPlayAt
                                ? <>on <b>{l.lastChannel}</b>, started {timeAgo(l.lastPlayAt)}</>
                                : "online now"
                              : <>{idle ? <span className="tone-warning">not seen for {timeAgo(l.lastUsedAt!).replace(" ago", "")}</span> : `seen ${timeAgo(l.lastUsedAt!)}`}{l.lastChannel && <> · last on <b>{l.lastChannel}</b></>}</>}
                          {!l.idleAlerts && " · spare (no idle alerts)"}
                          {setup === "live" && " · setup link ready under Show login"}
                        </p>
                        <div className="tv-field">
                          <span aria-hidden="true">Playlist on this TV</span>
                          {playerOptions.length > 1 ? (
                            <form action={movePlayerLogin}>
                              <input type="hidden" name="id" value={l.id} />
                              <input type="hidden" name="back" value="users" />
                              <AutoSubmitSelect name="sourceId" value={l.sourceId} options={playerOptions} label={`Playlist for ${l.name}`} />
                            </form>
                          ) : (
                            <span className="tv-only">{u.sources.find((s) => s.id === l.sourceId)?.name}</span>
                          )}
                        </div>
                      </>
                    }
                    actions={
                      <>
                        <Link
                          href={`/admin/players/${l.id}/channels`}
                          className="button-link secondary player-channels"
                          title={l.customList ? "This player has its own channel list" : "This player gets the playlist's channels"}
                        >
                          <ListVideo size={14} aria-hidden="true" />
                          {l.customList ? `Own list · ${l._count.channels}` : "Channels"}
                        </Link>
                        {setup !== "live" && <SetupLink login={l} back="users" />}
                      </>
                    }
                  >
                    <div className="tv-details">
                        <PlayerLoginDetails login={l} />
                        {setup === "live" && <SetupLink login={l} back="users" />}
                        {tvApps && <TvAppSetup login={l} />}
                        <table>
                          <tbody>
                            <tr>
                              <td className="muted" style={{ width: 170 }}>App / device</td>
                              <td>
                                {app ?? <span className="muted">unknown</span>}{appVer && ` ${appVer}`}
                                {player && player !== app && <span className="muted"> · plays with {player}</span>}
                                {device && <span className="muted"> · {device}</span>}
                                {oldApp && (
                                  <div className="warn-text" style={small}>
                                    Out of date: this server works best with {PLAYER_MIN} or later. On the TV: Settings → About → Install update.
                                  </div>
                                )}
                              </td>
                            </tr>
                            <tr>
                              <td className="muted">Channel list / guide</td>
                              <td>
                                list <Ago at={l.lastListAt} warnAfterDays={2} /> · guide <Ago at={l.lastGuideAt} warnAfterDays={2} />
                              </td>
                            </tr>
                            <tr>
                              <td className="muted">Last address</td>
                              <td>{l.lastIp ? <>{l.lastIp} {flag(l.lastCountry)}</> : <span className="muted">—</span>}</td>
                            </tr>
                            {l.problems.length > 0 && (
                              <tr>
                                <td className="muted" style={{ verticalAlign: "top" }}>Playback problems</td>
                                <td>
                                  {l.problems.map((p) => (
                                    <div key={p.id} className={p.recovered ? "muted" : undefined}>
                                      <span className="muted" title={p.startedAt.toISOString()}>{timeAgo(p.startedAt)}</span> · <strong>{p.channel}</strong> · {REASONS[p.reason] ?? p.reason}{" "}
                                      <span className="muted">({problemOutcome(p, now)})</span>
                                    </div>
                                  ))}
                                </td>
                              </tr>
                            )}
                            {l.events.length > 0 && (
                              <tr>
                                <td className="muted" style={{ verticalAlign: "top" }}>Recent activity</td>
                                <td>
                                  {l.events.map((e) => (
                                    <div key={e.id}>
                                      <span className="muted" title={e.at.toISOString()}>{timeAgo(e.at)}</span> · {EVENT_LABEL[e.kind]}
                                      {e.channel ? ` ${e.channel}` : ""}
                                      {e.country && <span className="muted"> · {flag(e.country)}</span>}
                                    </div>
                                  ))}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                        <p className="muted" style={{ margin: 0, fontSize: "12px" }}>
                          The server only hands out redirects, so it knows when a channel was started, not how long it was watched.
                          Only TV Tender Player says when a channel won&apos;t play.
                        </p>
                    </div>
                  </TvCard>
                );
              })}
              </div>
              )}
            </section>
          );
        })}
      </div>
      </section>
      ))}


    </>
  );
}

/** The line under a person's name: how many of their TVs are on, and which have gone quiet. */
function PersonStatus<L extends { name: string; idleAlerts: boolean; lastUsedAt: Date | null }>({
  players,
  isOn,
  isIdle,
  idleDays,
  children,
}: {
  players: L[];
  isOn: (l: L) => boolean;
  isIdle: (l: L) => boolean;
  idleDays: number;
  children: React.ReactNode;
}) {
  if (players.length === 0) return <div className="person-status muted">No TVs yet · {children}</div>;
  const on = players.filter(isOn).length;
  const idle = players.filter(isIdle).map((l) => l.name);
  const never = players.filter((l) => l.lastUsedAt == null).map((l) => l.name);
  const list = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names.length} TVs`);
  return (
    <div className="person-status">
      <Dot tone={on > 0 ? "success" : "neutral"} label={on > 0 ? "On" : "None on"} />
      <span>
        {on} of {players.length} TV{players.length === 1 ? "" : "s"} on
      </span>
      {idle.length > 0 && <span className="tone-warning"> · {list(idle)} not seen for {idleDays}+ days</span>}
      {never.length > 0 && <span className="muted"> · {list(never)} never connected</span>}
      <span className="muted"> · {children}</span>
    </div>
  );
}

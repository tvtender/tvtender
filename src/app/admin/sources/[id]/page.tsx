import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { decryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { describePlaylistUrl } from "@/lib/m3u";
import { visibleChannelWhere } from "@/lib/player";
import { WATCHED_DAYS, watchedWithoutGuide } from "@/lib/epg/watched";
import { Check, RefreshCw, StickyNote } from "lucide-react";
import { Status } from "@/components/Status";
import { appName, ONLINE_MS } from "@/lib/activity";
import { alertSettings } from "@/lib/alerts";
import { timeAgo } from "@/lib/status";
import { nextSyncText } from "@/lib/sync-interval";
import { assignSource } from "../actions";
import { SourceHeader } from "./SourceHeader";
import { FeedTable } from "@/components/FeedTable";
import { GuideCoverage, type GuideStats } from "@/components/GuideCoverage";
import { addFeed, previewFeed, refreshGuideNow } from "@/app/admin/guides/actions";
import { previewState } from "@/lib/epg/preview";
import { FeedPreviewCard } from "@/components/FeedPreview";
import { userLabel } from "@/lib/users";
import { SubmitButton } from "@/components/SubmitButton";
import { streamsInUse } from "@/lib/streams";
import { setAllPlayersVod, setVodEnabled } from "../vod-actions";

function StepIcon({ done }: { done: boolean }) {
  return (
    <span className="step-icon">
      {done && <Check size={14} aria-hidden="true" />}
      <span className="sr-only">{done ? "Done" : "To do"}</span>
    </span>
  );
}

/** One number at the top; with `href` the whole tile opens the page it's about. */
function Tile({ label, value, of, href, id, children }: { label: string; value: React.ReactNode; of?: React.ReactNode; href?: string; id?: string; children?: React.ReactNode }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        {of != null && <span className="of"> {of}</span>}
      </span>
      {children}
    </>
  );
  return href ? <Link href={href} className="stat-tile" id={id}>{body}</Link> : <div className="stat-tile" id={id}>{body}</div>;
}

function maskUser(u: string) {
  return u.length <= 4 ? "••••" : `${u.slice(0, 4)}${"•".repeat(Math.min(8, u.length - 4))}`;
}

export default async function SourceDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string; fixes?: string; ids?: string; feed?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const { error, ok, fixes, ids, feed } = await searchParams;

  const source = await db.source.findUnique({
    where: { id },
    include: {
      owner: { select: { email: true, name: true, passwordHash: true, disabled: true } },
      urls: { orderBy: { priority: "asc" } },
      syncLogs: { orderBy: { startedAt: "desc" }, where: { type: "CHANNELS" }, take: 10 },
      playerLogins: { orderBy: { createdAt: "asc" } },
      epgSources: { orderBy: { priority: "asc" } },
      _count: { select: { channels: true, categories: true } },
    },
  });
  if (!source) notFound();

  // People, for the owner picker.
  const people = await db.user.findMany({ orderBy: [{ name: "asc" }, { email: "asc" }], select: { id: true, name: true, email: true } });
  const players = source.playerLogins.filter((l) => !l.revokedAt);
  const activePlayers = players.length;
  const { expiryDays } = await alertSettings();
  const now = Date.now();
  const daysLeft = source.expiresAt ? Math.ceil((source.expiresAt.getTime() - now) / 86_400_000) : null;
  const inUse = streamsInUse(source);

  const [visibleCategories, visibleChannels] = await Promise.all([
    db.category.count({ where: { sourceId: id, hidden: false } }),
    db.channel.count({
      where: { sourceId: id, hidden: false, OR: [{ categoryId: null }, { category: { is: { hidden: false } } }] },
    }),
  ]);
  const guideLog = await db.syncLog.findFirst({ where: { sourceId: id, type: "EPG" }, orderBy: { startedAt: "desc" } });
  const isM3u = source.type === "M3U";
  let playlistShown: string | null = null;
  if (isM3u && source.playlistUrlEnc) {
    try {
      playlistShown = describePlaylistUrl(decryptSecret(source.playlistUrlEnc));
    } catch {
      playlistShown = "(can't decrypt: APP_SECRET changed?)";
    }
  }
  const guideStats = (guideLog?.stats ?? {}) as GuideStats;
  const guideKnown = guideLog?.status === "OK" && guideStats.visible != null;
  const guidePct = guideKnown && guideStats.visible ? Math.round(((guideStats.matched ?? 0) / guideStats.visible) * 100) : null;
  const watchedNoGuide = await watchedWithoutGuide(id, visibleChannelWhere(id));
  // Films & series (Xtream only): how many categories are shown, per kind.
  const vodCounts = isM3u ? [] : await db.vodCategory.groupBy({ by: ["kind", "hidden"], where: { sourceId: id }, _count: { _all: true } });
  const vodTally = (kind: "FILM" | "SERIES") => {
    const of = (hidden: boolean) => vodCounts.find((c) => c.kind === kind && c.hidden === hidden)?._count._all ?? 0;
    return { shown: of(false), total: of(false) + of(true) };
  };
  const films = vodTally("FILM");
  const series = vodTally("SERIES");
  const vodShown = films.shown + series.shown;
  const vodPlayers = activePlayers;
  const vodPlayersOn = players.filter((l) => l.vodEnabled).length;
  const vodReady = source.vodEnabled && vodShown > 0 && vodPlayersOn > 0;

  const lastLog = source.syncLogs[0];
  const syncTone = (s: string) => (s === "ERROR" ? "error" : s === "RUNNING" ? "info" : "success");
  const syncLabel = (s: string) => (s === "OK" ? "OK" : s.toLowerCase());

  return (
    <>
      <SourceHeader id={id} tab="overview" messages={{ error, ok, fixes, ids }} />
      <div className="stat-tiles fit">
        <Tile href={`/admin/sources/${id}/categories`} label="Visible channels" value={visibleChannels.toLocaleString("en-US")} of={`of ${source._count.channels.toLocaleString("en-US")}`}>
          <span className="stat-note">{visibleCategories} of {source._count.categories} categories</span>
        </Tile>
        <Tile href={`/admin/sources/${id}/guide`} label="With a guide" value={guidePct == null ? "–" : `${guidePct}%`}>
          <span className="stat-note">
            {guideKnown ? `${(guideStats.matched ?? 0).toLocaleString("en-US")} of ${guideStats.visible!.toLocaleString("en-US")} channels` : "Not matched yet"}
          </span>
        </Tile>
        {inUse != null ? (
          <Tile label="Streams in use" value={inUse} of={`of ${source.maxConnections ?? "?"}`}>
            <span className="stat-note">Checked {Math.max(1, Math.round((now - source.activeCheckedAt!.getTime()) / 60_000))} min ago</span>
          </Tile>
        ) : (
          <Tile label="Streams at once" value={source.maxConnections ?? "–"}>
            <span className="stat-note">{source.maxConnections ? "The provider's limit" : "The provider doesn't say"}</span>
          </Tile>
        )}
        <Tile
          label="Expires"
          value={source.expiresAt ? source.expiresAt.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "–"}
          of={source.expiresAt?.getFullYear()}
        >
          {daysLeft == null ? (
            <span className="stat-note">No expiry date</span>
          ) : (
            <span className={`stat-note${daysLeft <= 0 ? " tone-error" : daysLeft <= expiryDays ? " tone-warning" : ""}`}>
              {daysLeft <= 0 ? "Expired" : `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`}
            </span>
          )}
        </Tile>
        <Tile
          id="owner"
          label="Owner"
          value={
            activePlayers > 0 ? (
              <span className="stat-name">{source.owner ? userLabel(source.owner) : "Unassigned"}</span>
            ) : (
              <form action={assignSource} className="owner-form">
                <input type="hidden" name="id" value={id} />
                <select name="ownerUserId" defaultValue={source.ownerUserId ?? ""} aria-label="Owner">
                  <option value="">Unassigned</option>
                  {people.map((u) => (
                    <option key={u.id} value={u.id}>{userLabel(u)}</option>
                  ))}
                </select>
                <SubmitButton className="secondary" pendingText="">{source.owner ? "Change" : "Assign"}</SubmitButton>
              </form>
            )
          }
        >
          {activePlayers > 0 && (
            <span className="stat-note" title="The owner can't change while players use the playlist">
              {activePlayers} player{activePlayers === 1 ? " uses" : "s use"} it
            </span>
          )}
        </Tile>
      </div>

      {source.notes && (
        <section className="card list-card">
          <div className="list-card-head">
            <h2><StickyNote size={14} aria-hidden="true" /> Notes</h2>
            <Link href={`/admin/sources/${id}/settings`}>Edit</Link>
          </div>
          <p className="list-card-foot notes">{source.notes}</p>
        </section>
      )}

      <div className="home-lists pair">
        <section className="card list-card">
          <div className="list-card-head">
            <h2>Players</h2>
            {activePlayers > 0 && <Link href={`/admin/sources/${id}/players`}>Logins and switching</Link>}
          </div>
          {activePlayers === 0 && (
            <p className="empty">
              No players yet.{" "}
              {source.owner ? <Link href={`/admin/sources/${id}/players`}>Add one</Link> : <>This playlist is <strong>unassigned</strong>: pick an owner above first.</>}
            </p>
          )}
          {players.map((l) => {
            const online = l.lastUsedAt != null && now - l.lastUsedAt.getTime() < ONLINE_MS;
            const app = l.lastUserAgent ? appName(l.lastUserAgent) ?? l.lastUserAgent.slice(0, 40) : null;
            return (
              <div key={l.id} className="home-row">
                <div className="home-row-main">
                  <span className="home-row-name">{l.name}</span>
                  <span className="muted">
                    {l.lastPlayAt && l.lastChannel ? `${l.lastChannel} · ${timeAgo(l.lastPlayAt)}` : l.lastUsedAt ? "Nothing played yet" : "No app has signed in yet"}
                    {app && ` · ${app}`}
                  </span>
                </div>
                <span className={`pill${online ? " success" : ""}`}>{online ? "Online" : l.lastUsedAt ? `Seen ${timeAgo(l.lastUsedAt)}` : "Never connected"}</span>
              </div>
            );
          })}
        </section>

        <section className="card list-card">
          <div className="list-card-head">
            <h2>Connection</h2>
            <span className="meta">{isM3u ? "M3U playlist" : `Login ${maskUser(source.username)}`}</span>
          </div>
          {isM3u ? (
            <div className="home-row">
              <div className="home-row-main">
                <span className="home-row-name">{playlistShown}</span>
                <span className="muted">Login hidden. Downloaded on every sync; groups become categories; no movies, series or catch-up.</span>
              </div>
            </div>
          ) : (
            source.urls.map((u, i) => (
              <div key={u.id} className="home-row">
                <div className="home-row-main">
                  <span className="home-row-name">{u.url}</span>
                  <span className="muted" title={u.lastOkAt?.toLocaleString()}>
                    {i === 0 && source.urls.length > 1 && "First choice · "}
                    {u.lastOkAt ? `worked ${timeAgo(u.lastOkAt)}` : "never worked"}
                  </span>
                  {u.lastError && <span className="error">{u.lastError}</span>}
                </div>
                <span className="as-pill">
                  {u.lastError ? (
                    <Status tone="error" label="Failing" title={u.lastError} />
                  ) : u.lastOkAt ? (
                    <Status tone="success" label="Working" />
                  ) : (
                    <Status tone="neutral" label="Not tried yet" />
                  )}
                </span>
              </div>
            ))
          )}
          {!lastLog ? (
            <p className="empty">No syncs yet.</p>
          ) : (
            <details className="sync-log">
              <summary>
                <span className="home-row-main">
                  <span className="home-row-name">Last sync, {timeAgo(lastLog.startedAt)}</span>
                  {lastLog.message && <span className="muted">{lastLog.message}</span>}
                  {lastLog.status !== "RUNNING" && (
                    <span className="muted">{source.enabled && !source.owner?.disabled ? nextSyncText(source) : "Paused: no syncs are scheduled"}</span>
                  )}
                </span>
                <span className="as-pill"><Status tone={syncTone(lastLog.status)} label={syncLabel(lastLog.status)} /></span>
                <span className="as-link">History</span>
              </summary>
              <table className="dense">
                <thead>
                  <tr><th>Started</th><th>Type</th><th>Status</th><th>Details</th></tr>
                </thead>
                <tbody>
                  {source.syncLogs.map((l) => (
                    <tr key={l.id}>
                      <td style={{ whiteSpace: "nowrap" }} title={l.startedAt.toLocaleString()}>{timeAgo(l.startedAt)}</td>
                      <td>{l.type.toLowerCase()}</td>
                      <td><Status tone={syncTone(l.status)} label={syncLabel(l.status)} /></td>
                      <td style={{ wordBreak: "break-word" }}>{l.message ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </section>
      </div>

      {!isM3u && (
          <section className="card list-card" id="films">
            <div className="list-card-head">
              <div>
                <h2>Movies &amp; series</h2>
                <p className="meta">
                  {vodReady
                    ? `${vodPlayersOn === 1 ? "1 player gets" : `${vodPlayersOn} players get`} movies and series. Titles play straight from the provider.`
                    : "A TV gets movies and series after these three steps. Titles play straight from the provider."}
                </p>
              </div>
            </div>
            <ol className="vod-steps">
              <li className={source.vodEnabled ? "done" : "now"}>
                <StepIcon done={source.vodEnabled} />
                <span className="vod-step-text">
                  <strong>Turn on for this playlist</strong>
                  <span className="muted">{source.vodEnabled ? "On for this playlist" : "Off"}</span>
                </span>
                <form action={setVodEnabled}>
                  <input type="hidden" name="sourceId" value={id} />
                  <input type="hidden" name="on" value={source.vodEnabled ? "0" : "1"} />
                  <SubmitButton className={source.vodEnabled ? "secondary" : undefined} pendingText="Saving…">
                    {source.vodEnabled ? "Turn off" : "Turn on"}
                  </SubmitButton>
                </form>
              </li>
              <li className={vodShown > 0 ? "done" : source.vodEnabled ? "now" : "todo"}>
                <StepIcon done={vodShown > 0} />
                <span className="vod-step-text">
                  <strong>Show the categories you want</strong>
                  <span className="muted">
                    {films.total + series.total === 0
                      ? "The provider's categories appear after the next sync."
                      : `Movies: ${films.shown} of ${films.total} shown · Series: ${series.shown} of ${series.total} shown`}
                  </span>
                </span>
                <Link href={`/admin/sources/${id}/vod?kind=films`} className={`button-link${source.vodEnabled && vodShown === 0 ? "" : " secondary"}`}>
                  Choose movies and series
                </Link>
              </li>
              <li className={vodPlayers > 0 && vodPlayersOn === vodPlayers ? "done" : source.vodEnabled && vodShown > 0 ? "now" : "todo"}>
                <StepIcon done={vodPlayers > 0 && vodPlayersOn === vodPlayers} />
                <span className="vod-step-text">
                  <strong>Turn on for the players</strong>
                  <span className="muted">
                    {vodPlayers === 0
                      ? "No players yet. New players get movies and series when this playlist has them on."
                      : `${vodPlayersOn} of ${vodPlayers} player${vodPlayers === 1 ? "" : "s"} on`}
                  </span>
                </span>
                {vodPlayersOn < vodPlayers ? (
                  <form action={setAllPlayersVod}>
                    <input type="hidden" name="sourceId" value={id} />
                    <SubmitButton className={source.vodEnabled && vodShown > 0 ? undefined : "secondary"} pendingText="Saving…">
                      Turn on for all players
                    </SubmitButton>
                  </form>
                ) : (
                  <Link href={`/admin/sources/${id}/players`} className="button-link secondary">
                    Players
                  </Link>
                )}
              </li>
            </ol>
          </section>
      )}

      <section className="card list-card" id="guide">
        <div className="list-card-head"><h2>Guide feeds</h2></div>
        <div className="list-row guide-head">
          <span>
            {guideKnown ? (
              <GuideCoverage stats={{ ...guideStats, visible: guideStats.visible! }} stacked />
            ) : (
              <span className="muted">Not matched to a guide yet</span>
            )}
          </span>
          {watchedNoGuide > 0 && (
            <Link href={`/admin/sources/${id}/guide`} title={`Started on this playlist's players in the last ${WATCHED_DAYS} days`}>
              <Status tone="warning" label={`${watchedNoGuide} watched without a guide`} />
            </Link>
          )}
          <span className="spacer" />
          <form action={refreshGuideNow}>
            <input type="hidden" name="back" value={`/admin/sources/${id}?ok=guide#guide`} />
            <SubmitButton className="icon-btn" pendingText="" title="Refresh guide now">
              <RefreshCw size={16} aria-hidden="true" />
              <span className="sr-only">Refresh guide now</span>
            </SubmitButton>
          </form>
        </div>
        <FeedTable feeds={source.epgSources} editing={feed} page={`/admin/sources/${source.id}`} />
        <form action={addFeed} className="inline feed-add">
          <input type="hidden" name="sourceId" value={id} />
          <input name="name" placeholder="Name (optional)" maxLength={80} aria-label="Feed name" />
          <input name="url" type="url" required placeholder="XMLTV URL (.xml or .xml.gz)" aria-label="XMLTV URL" style={{ flex: 1, minWidth: 260 }} />
          <SubmitButton className="secondary" formAction={previewFeed} pendingText="Starting…" title="See what this feed would add before adding it">Preview</SubmitButton>
          <SubmitButton className="secondary" shared pendingText="Adding…">Add feed</SubmitButton>
        </form>
        <p className="list-card-foot">
          This playlist&apos;s feeds are tried first, then the <Link href="/admin/guides">shared feeds</Link>; earlier feeds win.
        </p>
      </section>
      {(() => {
        const preview = previewState(id);
        return preview ? <FeedPreviewCard preview={preview} /> : null;
      })()}

    </>
  );
}

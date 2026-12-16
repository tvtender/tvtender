import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { decryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { describePlaylistUrl } from "@/lib/m3u";
import { visibleChannelWhere } from "@/lib/player";
import { WATCHED_DAYS, watchedWithoutGuide } from "@/lib/epg/watched";
import { Circle, CircleCheck, RefreshCw, StickyNote } from "lucide-react";
import { Status } from "@/components/Status";
import { appName } from "@/lib/activity";
import { timeAgo } from "@/lib/status";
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
  return done ? <CircleCheck className="tone-success" size={18} aria-label="Done" /> : <Circle size={18} aria-label="To do" />;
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
      owner: { select: { email: true, name: true, passwordHash: true } },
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
  const activePlayers = source.playerLogins.filter((l) => !l.revokedAt).length;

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
  const vodPlayers = source.playerLogins.filter((l) => !l.revokedAt).length;
  const vodPlayersOn = source.playerLogins.filter((l) => !l.revokedAt && l.vodEnabled).length;
  const vodReady = source.vodEnabled && vodShown > 0 && vodPlayersOn > 0;

  const lastLog = source.syncLogs[0];
  const syncTone = (s: string) => (s === "ERROR" ? "error" : s === "RUNNING" ? "info" : "success");
  const syncLabel = (s: string) => (s === "OK" ? "OK" : s.toLowerCase());

  return (
    <>
      <SourceHeader id={id} tab="overview" messages={{ error, ok, fixes, ids }} />
      {source.notes && (
        <div className="card" style={{ marginBottom: "12px", whiteSpace: "pre-wrap" }}>
          <span className="muted"><StickyNote size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Notes </span>
          <Link href={`/admin/sources/${id}/settings`} style={{ fontSize: "13px" }}>edit</Link>
          <div style={{ marginTop: "4px" }}>{source.notes}</div>
        </div>
      )}

      <div className="card statstrip">
        <div className="stat">
          <div className="value">{source._count.channels.toLocaleString()}</div>
          <div className="label">Channels · {source._count.categories} categories</div>
        </div>
        <div className="stat">
          <div className="value">{visibleChannels.toLocaleString()} <span className="of">of {source._count.channels.toLocaleString()}</span></div>
          <div className="label">
            Visible · {visibleCategories}/{source._count.categories} categories ·{" "}
            <Link href={`/admin/sources/${id}/categories`}>Choose</Link>
          </div>
        </div>
        <div className="stat">
          <div className="value">{source.expiresAt ? source.expiresAt.toLocaleDateString() : "—"}</div>
          <div className="label">Subscription expires</div>
        </div>
        <div className="stat">
          <div className="value">
            {streamsInUse(source) != null ? (
              <>{streamsInUse(source)} <span className="of">of {source.maxConnections ?? "?"} in use</span></>
            ) : (
              source.maxConnections ?? "—"
            )}
          </div>
          <div className="label">
            Streams at once
            {streamsInUse(source) != null && ` · checked ${Math.max(1, Math.round((Date.now() - source.activeCheckedAt!.getTime()) / 60_000))} min ago`}
          </div>
        </div>
        <div className="stat owner" id="owner">
          {activePlayers === 0 ? (
            <form action={assignSource} className="row-form">
              <input type="hidden" name="id" value={id} />
              <select name="ownerUserId" defaultValue={source.ownerUserId ?? ""} aria-label="Owner">
                <option value="">Unassigned</option>
                {people.map((u) => (
                  <option key={u.id} value={u.id}>{userLabel(u)}</option>
                ))}
              </select>
              <SubmitButton className="secondary" pendingText="Saving…">{source.owner ? "Change" : "Assign"}</SubmitButton>
            </form>
          ) : (
            <div className="value">{source.owner ? userLabel(source.owner) : "unassigned"}</div>
          )}
          <div className="label">
            Owner · {isM3u ? "M3U playlist" : `login ${maskUser(source.username)}`}
            {activePlayers > 0 && ` · fixed while ${activePlayers} player${activePlayers === 1 ? " uses" : "s use"} it`}
          </div>
        </div>
      </div>

      <h2>Connection</h2>
      <div className="card">
        {isM3u ? (
          <p style={{ margin: 0 }}>
            <code style={{ wordBreak: "break-all" }}>{playlistShown}</code>
            <span className="muted" style={{ fontSize: "12px" }}>
              {" "}· M3U playlist, login hidden. Downloaded on every sync; groups become categories; no movies, series or catch-up.
            </span>
          </p>
        ) : (
          <div>
            {source.urls.map((u, i) => (
              <div key={u.id} className="list-row" style={i === 0 ? { paddingTop: 0 } : undefined}>
                {u.lastError ? (
                  <Status tone="error" label="Failing" title={u.lastError} iconOnly />
                ) : u.lastOkAt ? (
                  <Status tone="success" label="Working" iconOnly />
                ) : (
                  <Status tone="neutral" label="Not tried yet" iconOnly />
                )}
                <span style={{ wordBreak: "break-all" }}>{u.url}</span>
                {i === 0 && source.urls.length > 1 && <span className="badge">first choice</span>}
                <span className="spacer" />
                <span className="meta" title={u.lastOkAt?.toLocaleString()}>
                  {u.lastOkAt ? `worked ${timeAgo(u.lastOkAt)}` : "never worked"}
                </span>
                {u.lastError && (
                  <span className="error" style={{ flexBasis: "100%", fontSize: 12, paddingLeft: 24 }}>{u.lastError}</span>
                )}
              </div>
            ))}
          </div>
        )}
        {source.syncLogs.length === 0 ? (
          <p className="empty" style={{ marginTop: "8px" }}>No syncs yet.</p>
        ) : (
          <details style={{ marginTop: "8px" }}>
            <summary className="sync-summary">
              Last sync <Status tone={syncTone(lastLog.status)} label={syncLabel(lastLog.status)} />{" "}
              <span className="muted">{timeAgo(lastLog.startedAt)}</span>
              {lastLog.message && <span style={{ color: "var(--text)", wordBreak: "break-word" }}> · {lastLog.message}</span>}
            </summary>
            <div className="table-wrap">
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
            </div>
          </details>
        )}
      </div>

      <h2>Players</h2>
      <div className="card">
        {source.playerLogins.filter((l) => !l.revokedAt).length === 0 ? (
          <p className="empty" style={{ margin: 0 }}>
            No players yet.{" "}
            {source.owner ? <Link href={`/admin/sources/${id}/players`}>Add one</Link> : <>This playlist is <strong>unassigned</strong>: give it to someone first (Owner, above).</>}
          </p>
        ) : (
          source.playerLogins
            .filter((l) => !l.revokedAt)
            .map((l) => (
              <div key={l.id} className="list-row">
                <strong className="row-name">{l.name}</strong>
                <span className="muted" style={{ fontSize: "13px" }}>
                  {l.lastPlayAt && l.lastChannel ? `${l.lastChannel} · ${timeAgo(l.lastPlayAt)}` : l.lastUsedAt ? `last used ${timeAgo(l.lastUsedAt)}` : "not used yet"}
                  {l.lastUserAgent ? ` · ${appName(l.lastUserAgent) ?? l.lastUserAgent.slice(0, 40)}` : ""}
                </span>
              </div>
            ))
        )}
        {source.playerLogins.some((l) => !l.revokedAt) && (
          <p style={{ margin: "8px 0 0" }}><Link href={`/admin/sources/${id}/players`}>Logins, switching and more →</Link></p>
        )}
      </div>

      {!isM3u && (
        <>
          <h2 id="films">Movies &amp; series</h2>
          <div className="card">
            <p className="muted" style={{ margin: "0 0 10px", fontSize: "13px" }}>
              {vodReady
                ? `${vodPlayersOn === 1 ? "1 player gets" : `${vodPlayersOn} players get`} movies and series. Titles play straight from the provider.`
                : "A TV gets movies and series after these three steps. Titles play straight from the provider."}
            </p>
            <ol className="vod-steps">
              <li className={source.vodEnabled ? "done" : "now"}>
                <StepIcon done={source.vodEnabled} />
                <span className="vod-step-text">
                  <strong>Turn on for this playlist</strong>
                  {source.vodEnabled ? <Status tone="success" label="On for this playlist" /> : <Status tone="neutral" label="Off" />}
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
          </div>
        </>
      )}

      <h2 id="guide">Guide (EPG)</h2>
      <div className="card">
        <div className="list-row guide-head" style={{ paddingTop: 0 }}>
          <span>
            {guideLog?.status === "OK" && guideStats.visible != null ? (
              <>
                <GuideCoverage stats={{ ...guideStats, visible: guideStats.visible }} stacked />
              </>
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
        <form action={addFeed} className="inline" style={{ marginTop: "8px" }}>
          <input type="hidden" name="sourceId" value={id} />
          <input name="name" placeholder="Name (optional)" maxLength={80} aria-label="Feed name" />
          <input name="url" type="url" required placeholder="XMLTV URL (.xml or .xml.gz)" aria-label="XMLTV URL" style={{ flex: 1, minWidth: 260 }} />
          <SubmitButton className="secondary" formAction={previewFeed} pendingText="Starting…" title="See what this feed would add before adding it">Preview</SubmitButton>
          <SubmitButton className="secondary" shared pendingText="Adding…">Add feed</SubmitButton>
        </form>
        <p className="muted" style={{ margin: "6px 0 0", fontSize: "12px" }}>
          This playlist&apos;s feeds are tried first, then the <Link href="/admin/guides">shared feeds</Link>; earlier feeds win.
        </p>
      </div>
      {(() => {
        const preview = previewState(id);
        return preview ? <FeedPreviewCard preview={preview} /> : null;
      })()}

    </>
  );
}

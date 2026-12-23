// Playlist → Players: the TV app logins on this playlist, adding, switching, revoking.
import Link from "next/link";
import { ListVideo, Tv } from "lucide-react";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { Menu } from "@/components/Menu";
import { PlayerLoginDetails } from "@/components/PlayerLoginDetails";
import { Status } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import { TvCard } from "@/components/TvCard";
import { appName, ONLINE_MS } from "@/lib/activity";
import { timeAgo } from "@/lib/status";
import { possessive, userLabel } from "@/lib/users";
import { createPlayerLogin, deletePlayerLogin, movePlayerLogin, revokePlayerLogin } from "../../player-actions";
import { setAllPlayersVod, setPlayerVod } from "../../vod-actions";
import { MessageBar } from "@/components/MessageBar";
import { SourceHeader } from "../SourceHeader";

export default async function SourcePlayers({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string; fixes?: string; ids?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const { error, ok, fixes, ids } = await searchParams;

  const source = await db.source.findUnique({
    where: { id },
    include: {
      owner: { select: { email: true, name: true, passwordHash: true } },
      playerLogins: { orderBy: { createdAt: "asc" }, include: { _count: { select: { channels: true } } } },
    },
  });
  if (!source) notFound();
  // The owner's other playlists (and their players), and the unassigned pool.
  const otherSources = !source.ownerUserId ? [] : await db.source.findMany({
    where: { ownerUserId: source.ownerUserId, id: { not: id } },
    orderBy: [{ enabled: "desc" }, { createdAt: "desc" }], // same order deleteSource picks from
    select: { id: true, name: true, playerLogins: { where: { revokedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, username: true } } },
  });
  const pool = !source.ownerUserId ? [] : await db.source.findMany({
    where: { ownerUserId: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });
  const otherLogins = otherSources.flatMap((o) => o.playerLogins.map((l) => ({ ...l, sourceName: o.name })));
  // After "Add player", open the new player's login so it can be typed into the TV.
  const active = source.playerLogins.filter((l) => !l.revokedAt);
  const revoked = source.playerLogins.filter((l) => l.revokedAt);
  const now = Date.now();
  const vodOffNames = source.type === "XTREAM" && source.vodEnabled ? active.filter((l) => !l.vodEnabled).map((l) => l.name) : [];
  const vodOff = vodOffNames.length;
  // "Kitchen doesn't …", "Kitchen and Bedroom don't …"; with more, a count.
  const vodOffWho =
    vodOff === 1 ? `${vodOffNames[0]} doesn't` : vodOff <= 3 ? `${vodOffNames.slice(0, -1).join(", ")} and ${vodOffNames[vodOff - 1]} don't` : `${vodOff} of ${active.length} players don't`;
  const newest = ok === "login" ? [...source.playerLogins].reverse().find((l) => !l.revokedAt)?.id : undefined;

  return (
    <>
      <SourceHeader id={id} tab="players" messages={{ error, ok, fixes, ids }} />
      {vodOff > 0 && (
        <MessageBar
          tone="info"
          dismissible={false}
          title={`${vodOffWho} get movies & series yet.`}
          action={
            <form action={setAllPlayersVod}>
              <input type="hidden" name="sourceId" value={id} />
              <input type="hidden" name="back" value="players" />
              <SubmitButton pendingText="Saving…">Turn on for all players</SubmitButton>
            </form>
          }
        >
          They&apos;re on for this playlist, but each player has its own switch.
        </MessageBar>
      )}
      <section className="card list-card">
        <div className="list-card-head">
          <div>
            <h2>{source.owner ? `${possessive(userLabel(source.owner))} players` : "Players"}</h2>
            <p className="meta">
              In TiviMate / IPTV Smarters choose <strong>Xtream Codes</strong>. Players get only the visible channels; streams play
              straight from the provider.
              {source.owner && (
                <>
                  {" "}The provider allows {source.maxConnections ?? "?"} {source.maxConnections === 1 ? "stream" : "streams"} at once.
                  {source.owner.passwordHash ? " The owner sees these players on their Account page too." : ""}
                </>
              )}
            </p>
          </div>
        </div>
        {active.length === 0 && <p className="empty">No players yet.</p>}
        {active.length > 0 && (
          <div className="tv-grid">
            {active.map((l) => {
              const online = l.lastUsedAt != null && now - l.lastUsedAt.getTime() < ONLINE_MS;
              const app = l.lastUserAgent ? appName(l.lastUserAgent) ?? l.lastUserAgent.slice(0, 40) : null;
              return (
              <TvCard
                key={l.id}
                name={l.name}
                defaultOpen={l.id === newest}
                head={
                  <>
                    <div className="tv-head">
                      <Tv size={20} aria-hidden="true" />
                      <strong className="row-name">{l.name}</strong>
                      <span className={`pill${online ? " success" : ""}`}>{online ? "Online" : l.lastUsedAt ? `Seen ${timeAgo(l.lastUsedAt)}` : "Never connected"}</span>
                      <Menu label={`More actions for ${l.name}`}>
                        <form action={revokePlayerLogin}>
                          <input type="hidden" name="id" value={l.id} />
                          <SubmitButton className="menu-item danger" pendingText="Revoking…">Revoke (stops working now)</SubmitButton>
                        </form>
                      </Menu>
                    </div>
                    <p className="tv-line">
                      {l.username}
                      {app && ` · ${app}`}
                      {l.lastChannel && l.lastPlayAt && <> · <b>{l.lastChannel}</b> {timeAgo(l.lastPlayAt)}</>}
                    </p>
                    {source.type === "XTREAM" && source.vodEnabled && l.vodEnabled && (
                      <span className="badge" title="This player gets the movies and series you show">Movies &amp; series</span>
                    )}
                  </>
                }
                actions={
                  <Link href={`/admin/players/${l.id}/channels`} className="button-link secondary player-channels" title={l.customList ? "This player has its own channel list" : "This player gets the playlist's channels"}>
                    <ListVideo size={14} aria-hidden="true" />
                    {l.customList ? `Own list · ${l._count.channels}` : "Channels"}
                  </Link>
                }
              >
                <div className="tv-details">
                  <PlayerLoginDetails login={l} />
                  {source.type === "XTREAM" && (
                    <form action={setPlayerVod} className="inline">
                      <input type="hidden" name="id" value={l.id} />
                      <input type="hidden" name="sourceId" value={id} />
                      <input type="hidden" name="on" value={l.vodEnabled ? "0" : "1"} />
                      <span>
                        Movies &amp; series on this player:{" "}
                        {l.vodEnabled ? <span className="badge">on</span> : <span className="muted">off</span>}
                        {!source.vodEnabled && (
                          <span className="muted">
                            {" "}· the playlist has them off, so this player gets none.{" "}
                            <Link href={`/admin/sources/${id}#films`}>Turn on for the playlist</Link>
                          </span>
                        )}
                      </span>
                      <SubmitButton className="secondary" pendingText="Saving…">
                        {l.vodEnabled ? "Turn off for this player" : "Turn on for this player"}
                      </SubmitButton>
                    </form>
                  )}
                  {otherSources.length + pool.length > 0 && (
                    <form action={movePlayerLogin} className="inline">
                      <input type="hidden" name="id" value={l.id} />
                      <input type="hidden" name="back" value="from" />
                      <label>
                        Switch this player to another playlist (same username and password)
                        <select name="sourceId" defaultValue={(otherSources[0] ?? pool[0]).id}>
                          {pool.length === 0 ? (
                            otherSources.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)
                          ) : (
                            <>
                              {otherSources.length > 0 && (
                                <optgroup label={`${source.owner ? userLabel(source.owner) : ""}'s playlists`}>
                                  {otherSources.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                                </optgroup>
                              )}
                              <optgroup label="Unassigned (gives it to them)">
                                {pool.map((o) => <option key={o.id} value={o.id}>{o.name} (unassigned)</option>)}
                              </optgroup>
                            </>
                          )}
                        </select>
                      </label>
                      <SubmitButton className="secondary" pendingText="Moving…">Switch</SubmitButton>
                    </form>
                  )}
                </div>
              </TvCard>
              );
            })}
          </div>
        )}
        {revoked.map((l) => (
          <div key={l.id} className="home-row player-row revoked">
            <div className="home-row-main">
              <strong className="home-row-name">{l.name}</strong>
              <span className="muted">Revoked {l.revokedAt!.toLocaleString()}: this login no longer works.</span>
            </div>
            <span className="as-pill"><Status tone="error" label="Revoked" /></span>
            <Menu label={`More actions for ${l.name}`}>
              <form action={deletePlayerLogin}>
                <input type="hidden" name="id" value={l.id} />
                <SubmitButton className="menu-item" pendingText="Deleting…">Delete</SubmitButton>
              </form>
            </Menu>
          </div>
        ))}
        {!source.owner ? (
          <p className="list-card-foot">
            This playlist is <strong>unassigned</strong>. <Link href={`/admin/sources/${id}#owner`}>Give it to someone</Link>, or pick it when adding a
            player on People.
          </p>
        ) : (
          <form action={createPlayerLogin} className="inline feed-add">
            <input type="hidden" name="sourceId" value={id} />
            <input name="name" placeholder="e.g. Living room TV" maxLength={60} aria-label="Player name" />
            <SubmitButton className="secondary" pendingText="Adding…">+ Add player</SubmitButton>
          </form>
        )}
      </section>

      {otherLogins.length > 0 && (
        <section className="card list-card">
          <div className="list-card-head">
            <div>
              <h2>{source.owner && possessive(userLabel(source.owner))} players on other playlists</h2>
              <p className="meta">Moving one here keeps its username and password.</p>
            </div>
          </div>
          {otherLogins.map((l) => (
            <div key={l.id} className="home-row">
              <div className="home-row-main">
                <span className="home-row-name">{l.name}</span>
                <span className="muted">{l.username} · on {l.sourceName}</span>
              </div>
              <form action={movePlayerLogin}>
                <input type="hidden" name="id" value={l.id} />
                <input type="hidden" name="sourceId" value={id} />
                <SubmitButton className="secondary" pendingText="Moving…">Move here</SubmitButton>
              </form>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

import { Radio, Star } from "lucide-react";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { LocalTime } from "@/components/LocalTime";
import { MessageBar } from "@/components/MessageBar";
import { Status } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { SPORTS_HOURS, loadGames, type Game } from "@/lib/sports";
import { sportsSettings } from "@/lib/sports-guide";
import { LEAGUES, LEAGUE_NAME, PRO } from "@/lib/sports-schedule";
import { PRO_TEAM_LEAGUES, teamId, teamOptions, type ProTeamLeague } from "@/lib/team-logos";
import { saveSportsSettings } from "./actions";

export const metadata = { title: "Sports" };

export const dynamic = "force-dynamic";

const SHOWN_CHANNELS = 3;

function Channels({ game }: { game: Game }) {
  if (!game.channels.length) return <span className="sub">Not found on this playlist&apos;s channels</span>;
  const first = game.channels.slice(0, SHOWN_CHANNELS);
  const rest = game.channels.slice(SHOWN_CHANNELS);
  const item = (c: Game["channels"][number]) => (
    <li key={c.id}>
      {c.name}
      <span className="sub">
        {c.category}
        {c.event && " · event slot"}
      </span>
    </li>
  );
  return (
    <ul className="game-channels">
      {first.map(item)}
      {rest.length > 0 && (
        <li>
          <details>
            <summary>
              {rest.length} more channel{rest.length === 1 ? "" : "s"}
            </summary>
            <ul className="game-channels">{rest.map(item)}</ul>
          </details>
        </li>
      )}
    </ul>
  );
}

function GameTable({ games, showLeague }: { games: Game[]; showLeague?: boolean }) {
  return (
    <div className="card">
      <div className="table-wrap">
        <table className="dense games">
          <thead>
            <tr>
              <th style={{ width: 110 }}>When</th>
              <th>Game</th>
              <th>Watch on</th>
            </tr>
          </thead>
          <tbody>
            {games.map((g) => (
              <tr key={g.id}>
                <td>
                  {g.live ? (
                    <>
                      <Status tone="success" icon={Radio} label="Live" />
                      {g.status && <span className="sub">{g.status}</span>}
                    </>
                  ) : (
                    <LocalTime iso={g.start.toISOString()} />
                  )}
                </td>
                <td style={{ minWidth: 220 }}>
                  <div className="game-title">
                    {g.teams.length === 2 && g.teams.every((t) => t.logo) && (
                      <span className="game-logos" aria-hidden="true">
                        {g.teams.map((t) => (
                          // eslint-disable-next-line @next/next/no-img-element -- hotlinked team logo, by design
                          <img key={t.abbr} src={t.logo!} alt="" loading="lazy" referrerPolicy="no-referrer" />
                        ))}
                      </span>
                    )}
                    <span>{g.name}</span>
                  </div>
                  {g.live && g.teams.length === 2 && g.teams.every((t) => t.score !== null) && (
                    <span className="sub">{g.teams.map((t) => `${t.abbr} ${t.score}`).join(" · ")}</span>
                  )}
                  <span className="sub">
                    {showLeague && `${LEAGUE_NAME[g.league]} · `}
                    {g.tv.length > 0 && `TV: ${g.tv.join(", ")}`}
                  </span>
                </td>
                <td style={{ minWidth: 180 }}>
                  <Channels game={g} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default async function SportsPage({ searchParams }: { searchParams: Promise<{ source?: string; ok?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const [sources, settings] = await Promise.all([
    db.source.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, _count: { select: { playerLogins: true } } } }),
    sportsSettings(),
  ]);
  // Default: the playlist most TVs use.
  const source =
    sources.find((s) => s.id === sp.source) ?? [...sources].sort((a, b) => b._count.playerLogins - a._count.playerLogins)[0] ?? null;
  const { games, failed } = source ? await loadGames(source.id) : { games: [], failed: [] };
  const live = games.filter((g) => g.live).length;

  const fav = new Set(settings.favoriteTeams);
  const isFavorite = (g: Game) => PRO.has(g.league) && g.teams.some((t) => fav.has(teamId(g.league as ProTeamLeague, t.name) ?? ""));
  const favorites = games.filter(isFavorite);
  const others = games.filter((g) => !isFavorite(g));

  return (
    <>
      <div className="page-head">
        <h1>Sports</h1>
        <span className="meta">
          {live ? `${live} on now · ` : ""}
          {(games.length - live).toLocaleString()} in the next {SPORTS_HOURS} hours
        </span>
        {sources.length > 1 && source && (
          <form method="get" style={{ marginLeft: "auto", minWidth: 0, maxWidth: "100%" }}>
            <AutoSubmitSelect
              name="source"
              value={source.id}
              label="Playlist"
              options={sources.map((s) => ({ value: s.id, label: s.name }))}
            />
          </form>
        )}
      </div>
      <p className="hint" style={{ marginBottom: 12 }}>
        Games from ESPN&apos;s schedule, with the channels on {source ? <strong>{source.name}</strong> : "this playlist"} that show them
        (from the TV guide and event channel names). College games are listed only when a channel shows them. Times are in your
        time zone.
      </p>
      {sp.ok === "saved" && <MessageBar tone="success">Sports settings saved.</MessageBar>}
      {failed.length > 0 && (
        <MessageBar tone="warning">Couldn&apos;t read the {failed.map((l) => LEAGUE_NAME[l]).join(", ")} schedule from ESPN. Try again later.</MessageBar>
      )}

      <details className="card sports-settings" id="settings">
        <summary>
          Settings
          <span className="meta">
            {" "}
            · Event guide {settings.eventGuide ? "on" : "off"} · {fav.size} favorite team{fav.size === 1 ? "" : "s"}
          </span>
        </summary>
        <form action={saveSportsSettings}>
          <input type="hidden" name="source" value={source?.id ?? ""} />
          <div className="rules">
            <label className="list-row rule">
              <input type="checkbox" className="switch" role="switch" name="eventGuide" defaultChecked={settings.eventGuide} />
              <span>
                Event guide from the schedule
                <span className="sub">
                  When an event channel&apos;s name matches a game on ESPN&apos;s schedule, the TV guide shows the real start time,
                  full team names and TV network. The guide reads ESPN&apos;s schedule at most every 10 minutes while TVs load it.
                </span>
              </span>
            </label>
          </div>
          <h3>Favorite teams</h3>
          <p className="hint">Their games are listed first on this page, and TV Tender Player shows them as team cards on its Sports screen.</p>
          {PRO_TEAM_LEAGUES.map((league) => {
            const teams = teamOptions(league);
            const picked = teams.filter((t) => fav.has(t.id)).length;
            return (
              <details key={league} className="team-league">
                <summary>
                  {league}
                  {picked > 0 && <span className="meta"> · {picked} picked</span>}
                </summary>
                <div className="team-grid">
                  {teams.map((t) => (
                    <label key={t.id}>
                      <input type="checkbox" name="team" value={t.id} defaultChecked={fav.has(t.id)} />
                      {/* eslint-disable-next-line @next/next/no-img-element -- hotlinked team logo, by design */}
                      <img src={t.logo} alt="" loading="lazy" referrerPolicy="no-referrer" />
                      {t.name}
                    </label>
                  ))}
                </div>
              </details>
            );
          })}
          <div className="actions">
            <SubmitButton pendingText="Saving…">Save</SubmitButton>
          </div>
        </form>
      </details>

      {!source && <p className="empty">Add a playlist first.</p>}
      {source && games.length === 0 && (
        <div className="card">
          <p className="empty">No NFL, NBA, NHL, MLB, college, F1 or NASCAR games in the next {SPORTS_HOURS} hours.</p>
        </div>
      )}

      {favorites.length > 0 && (
        <section>
          <h2>
            <Star size={16} aria-hidden="true" /> Your teams <span className="meta">{favorites.length}</span>
          </h2>
          <GameTable games={favorites} showLeague />
        </section>
      )}

      {LEAGUES.map((league) => {
        const list = others.filter((g) => g.league === league);
        if (!list.length) return null;
        return (
          <section key={league}>
            <h2>
              {LEAGUE_NAME[league]} <span className="meta">{list.length}</span>
            </h2>
            <GameTable games={list} />
          </section>
        );
      })}
    </>
  );
}

// player_api.php?action=get_sports: the TV app's Sports screen. Games live now or coming up, each with
// this TV's channels that show it (by the ids the TV knows them by), plus cards for the favorite teams.
// Other Xtream players never ask for it.
import { playerChannelWhere, type PlayerContext } from "./player";
import { loadGames } from "./sports";
import { sportsSettings } from "./sports-guide";
import { LEAGUE_NAME } from "./sports-schedule";
import { teamCards, type TeamGame } from "./sports-teams";
import { PRO_TEAM_LEAGUES, teamOptions } from "./team-logos";
import { tvIdOverrides } from "./tv-ids";

const DEFAULT_HOURS = 36;
const MAX_HOURS = 72;
const MAX_TEAMS = 40;

/** A TV's own favorite teams ("teams=NHL|det,NFL|det"), or null when it sends none and uses the household's. */
function ownTeams(params: URLSearchParams): string[] | null {
  const raw = params.get("teams");
  if (!raw) return null;
  const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, MAX_TEAMS);
  return ids.length ? ids : null;
}

const ms = (d: Date) => d.getTime();
const teamGameJson = (g: TeamGame | null) => g && { ...g, start: ms(g.start) };

export async function sportsJson(ctx: PlayerContext, params: URLSearchParams) {
  const asked = Number(params.get("hours"));
  const hours = Number.isFinite(asked) && asked > 0 ? Math.min(Math.round(asked), MAX_HOURS) : DEFAULT_HOURS;
  const [{ games, failed }, settings, ids] = await Promise.all([
    loadGames(ctx.source.id, {
      hours,
      channels: playerChannelWhere(ctx),
      // TVs on the playlist's visible channels share one lookup; a TV with its own list has its own.
      key: ctx.login.customList ? `login:${ctx.login.id}` : ctx.source.id,
    }),
    sportsSettings(),
    tvIdOverrides(ctx.login.id, ctx.source.id),
  ]);
  const teams = await teamCards(ownTeams(params) ?? settings.favoriteTeams);
  return {
    now: Date.now(),
    failed: failed.map((l) => ({ league: l, name: LEAGUE_NAME[l] })),
    teams: teams.map((t) => ({ ...t, last: teamGameJson(t.last), next: teamGameJson(t.next) })),
    games: games.map((g) => ({
      id: g.id,
      league: g.league,
      league_name: LEAGUE_NAME[g.league],
      name: g.name,
      start: ms(g.start),
      live: g.live,
      status: g.status,
      tv: g.tv,
      teams: g.teams,
      venue: g.venue,
      note: g.note,
      leaders: g.leaders,
      situation: g.situation,
      channels: g.channels.map((c) => ({ stream_id: ids.get(c.id) ?? c.hubId, name: c.name, event: c.event })),
    })),
  };
}

/**
 * player_api.php?action=get_sports_teams: every team the TV app can pick as a favorite, by league, and the
 * household's favorites (Admin → Sports), which a TV with no picks of its own uses.
 */
export async function sportsTeamsJson() {
  const settings = await sportsSettings();
  return {
    household: settings.favoriteTeams,
    leagues: PRO_TEAM_LEAGUES.map((league) => ({
      league,
      teams: teamOptions(league)
        .map((t) => ({ id: t.id, name: t.name, short: t.short, logo: t.logo }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    })),
  };
}

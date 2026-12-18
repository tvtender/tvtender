// The real game schedule, from ESPN's public scoreboard (no key, no account). Only what the Sports page
// and the TV app's Sports screen show is kept: teams, start, live state and score, TV networks, the game
// situation and top players. Nothing about the hub's users is sent.

export type League = "MLB" | "NFL" | "NBA" | "NHL" | "NCAAF" | "NCAAB" | "F1" | "NASCAR";
export const LEAGUES: League[] = ["NFL", "NBA", "NHL", "MLB", "NCAAF", "NCAAB", "F1", "NASCAR"];
export const LEAGUE_NAME: Record<League, string> = {
  MLB: "MLB",
  NFL: "NFL",
  NBA: "NBA",
  NHL: "NHL",
  NCAAF: "College football",
  NCAAB: "College basketball",
  F1: "Formula 1",
  NASCAR: "NASCAR",
};
export const PRO: ReadonlySet<League> = new Set<League>(["NFL", "NBA", "NHL", "MLB"]);
/** Races: no teams, always listed. */
export const RACING: ReadonlySet<League> = new Set<League>(["F1", "NASCAR"]);
const COLLEGE: ReadonlySet<League> = new Set<League>(["NCAAF", "NCAAB"]);

// Scoreboard path and query per league. College: FBS football (group 80) and Division I men's basketball (group 50).
const PATH: Record<League, string> = {
  NFL: "football/nfl/scoreboard?",
  NHL: "hockey/nhl/scoreboard?",
  NBA: "basketball/nba/scoreboard?",
  MLB: "baseball/mlb/scoreboard?",
  NCAAF: "football/college-football/scoreboard?groups=80&limit=300&",
  NCAAB: "basketball/mens-college-basketball/scoreboard?groups=50&limit=400&",
  F1: "racing/f1/scoreboard?",
  NASCAR: "racing/nascar-premier/scoreboard?",
};
/** The league's part of ESPN's paths ("football/nfl"), for its team pages. */
export const SPORT_PATH = Object.fromEntries(Object.entries(PATH).map(([k, v]) => [k, v.slice(0, v.indexOf("/scoreboard"))])) as Record<League, string>;

export const SCHEDULE_BASE = process.env.SPORTS_SCHEDULE_URL || "https://site.api.espn.com/apis/site/v2/sports";
const CACHE_MS = 10 * 60_000;
/** While a game of the day is on (or about to start): scores move. */
const LIVE_CACHE_MS = 30_000;

export type Team = {
  name: string;
  location: string;
  short: string;
  abbr: string;
  logo: string | null;
  score: string | null;
  /** Hex without "#", e.g. "06424d". */
  color: string | null;
  /** Season record, "11-3". */
  record: string | null;
  /** College poll rank, 1–25. */
  rank: number | null;
};
/** A top player: this game's when it's on, else the season's. */
export type Leader = { team: string | null; stat: string; name: string; value: string; headshot: string | null };
/** Live game state: football down and distance, baseball count and bases. */
export type Situation = {
  down?: string;
  /** Abbreviation of the team with the ball. */
  possession?: string;
  redZone?: boolean;
  balls?: number;
  strikes?: number;
  outs?: number;
  /** First, second, third. */
  bases?: [boolean, boolean, boolean];
  lastPlay?: string;
};
export type ScheduledGame = {
  id: string;
  league: League;
  name: string;
  start: Date;
  live: boolean;
  /** ESPN's status line: "Q3 5:12", "Halftime", "End 2nd" while live. */
  status: string;
  tv: string[];
  /** Away team first. Empty for races. */
  teams: Team[];
  venue: string | null;
  /** "CBS Sports Classic", "Qualifying". */
  note: string | null;
  leaders: Leader[];
  situation: Situation | null;
};

type Athlete = { shortName?: string; displayName?: string; headshot?: string | { href?: string }; team?: { id?: string } };
type LeaderCat = { name?: string; abbreviation?: string; shortDisplayName?: string; leaders?: { displayValue?: string; athlete?: Athlete }[] };
type Competition = {
  date?: string;
  type?: { abbreviation?: string };
  status?: { type?: { state?: string; shortDetail?: string } };
  broadcasts?: { names?: string[] }[];
  venue?: { fullName?: string };
  notes?: { headline?: string }[];
  leaders?: LeaderCat[];
  situation?: {
    downDistanceText?: string;
    shortDownDistanceText?: string;
    possession?: string;
    isRedZone?: boolean;
    balls?: number;
    strikes?: number;
    outs?: number;
    onFirst?: unknown;
    onSecond?: unknown;
    onThird?: unknown;
    lastPlay?: { text?: string };
  };
  competitors?: {
    id?: string;
    homeAway?: string;
    score?: string;
    curatedRank?: { current?: number };
    records?: { summary?: string }[];
    leaders?: LeaderCat[];
    team?: { id?: string; name?: string; location?: string; shortDisplayName?: string; abbreviation?: string; logo?: string; color?: string };
  }[];
};
type Espn = {
  events?: {
    id: string;
    name: string;
    date: string;
    status?: { type?: { state?: string; shortDetail?: string } };
    circuit?: { fullName?: string };
    competitions?: Competition[];
  }[];
};

// Dark-background versions of ESPN's team logos (the admin pages are dark).
const darkLogo = (url: string | undefined) => (url ? url.replace(/\/500\/(?:scoreboard\/)?/, "/500-dark/") : null);

const headshot = (a?: Athlete) => (typeof a?.headshot === "string" ? a.headshot : (a?.headshot?.href ?? null));
const hex = (c?: string) => (c && /^[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : null);

/** Game leaders when ESPN gives them for the game (football, baseball), else each team's first category. */
function leaders(c: Competition, abbrById: Map<string, string>): Leader[] {
  const one = (cat: LeaderCat, team: string | null): Leader | null => {
    const l = cat.leaders?.[0];
    const name = l?.athlete?.shortName ?? l?.athlete?.displayName;
    if (!l?.displayValue || !name) return null;
    return { team: team ?? abbrById.get(l.athlete?.team?.id ?? "") ?? null, stat: cat.abbreviation ?? cat.shortDisplayName ?? cat.name ?? "", name, value: l.displayValue, headshot: headshot(l.athlete) };
  };
  const out = c.leaders?.length
    ? c.leaders.slice(0, 3).map((cat) => one(cat, null))
    : (c.competitors ?? []).map((x) => (x.leaders?.[0] ? one(x.leaders[0], x.team?.abbreviation ?? null) : null));
  return out.filter((l): l is Leader => l !== null);
}

function situation(c: Competition, abbrById: Map<string, string>): Situation | null {
  const s = c.situation;
  if (!s) return null;
  const out: Situation = {};
  if (s.downDistanceText || s.shortDownDistanceText) out.down = s.shortDownDistanceText ?? s.downDistanceText;
  if (s.possession) out.possession = abbrById.get(s.possession);
  if (s.isRedZone) out.redZone = true;
  if (typeof s.outs === "number") {
    out.balls = s.balls ?? 0;
    out.strikes = s.strikes ?? 0;
    out.outs = s.outs;
    out.bases = [!!s.onFirst, !!s.onSecond, !!s.onThird];
  }
  if (s.lastPlay?.text) out.lastPlay = s.lastPlay.text;
  return Object.keys(out).length ? out : null;
}

// F1 sessions worth watching live; practice is left out.
const F1_SESSIONS: Record<string, string> = { Race: "Race", Qual: "Qualifying", SR: "Sprint", Sprint: "Sprint", SQ: "Sprint qualifying", SS: "Sprint qualifying" };

function games(league: League, data: Espn): ScheduledGame[] {
  const out: ScheduledGame[] = [];
  for (const e of data.events ?? []) {
    // F1: one entry per session (each with its own time); other sports: the event's first competition.
    const parts =
      league === "F1"
        ? (e.competitions ?? []).filter((c) => F1_SESSIONS[c.type?.abbreviation ?? ""]).map((c) => ({ c, key: `${e.id}-${c.type!.abbreviation}`, note: F1_SESSIONS[c.type!.abbreviation!], date: c.date ?? e.date, st: c.status }))
        : [{ c: e.competitions?.[0] ?? {}, key: e.id, note: null as string | null, date: e.date, st: e.status }];
    for (const { c, key, note, date, st } of parts) {
      // Finished games are left out.
      const state = st?.type?.state;
      if (state === "post") continue;
      const abbrById = new Map((c.competitors ?? []).map((x) => [x.team?.id ?? x.id ?? "", x.team?.abbreviation ?? ""]));
      const teams = RACING.has(league)
        ? []
        : (c.competitors ?? [])
            .slice()
            .sort((a) => (a.homeAway === "away" ? -1 : 1))
            .map((x) => {
              const rank = x.curatedRank?.current;
              return {
                name: x.team?.name ?? "",
                location: x.team?.location ?? "",
                short: x.team?.shortDisplayName ?? "",
                abbr: x.team?.abbreviation ?? "",
                logo: darkLogo(x.team?.logo),
                score: state === "in" ? (x.score ?? null) : null,
                color: hex(x.team?.color),
                record: x.records?.[0]?.summary ?? null,
                rank: COLLEGE.has(league) && rank && rank <= 25 ? rank : null,
              };
            });
      out.push({
        id: `${league}-${key}`,
        league,
        name: note ? `${e.name} · ${note}` : e.name,
        start: new Date(date),
        live: state === "in",
        status: st?.type?.shortDetail ?? "",
        tv: [...new Set((c.broadcasts ?? []).flatMap((b) => b.names ?? []))],
        teams,
        venue: c.venue?.fullName ?? e.circuit?.fullName ?? null,
        note: note ?? c.notes?.[0]?.headline ?? null,
        leaders: RACING.has(league) ? [] : leaders(c, abbrById),
        situation: state === "in" ? situation(c, abbrById) : null,
      });
    }
  }
  return out;
}

// Per league and Eastern day: the last scoreboard read (kept up to STALE_MS for the TV guide, which
// never waits on ESPN) and the read in progress.
const STALE_MS = 6 * 3_600_000;
type Day = { at: number; games: ScheduledGame[] | null; pending: Promise<ScheduledGame[]> | null };
const store = new Map<string, Day>();
/** How long a day's read is kept: short while one of its games is on or about to start. */
const ttl = (games: ScheduledGame[]) => (games.some((g) => g.live || g.start.getTime() - Date.now() < 15 * 60_000) ? LIVE_CACHE_MS : CACHE_MS);

function day(league: League, date: string): Promise<ScheduledGame[]> {
  const key = `${league}|${date}`;
  const d = store.get(key) ?? { at: 0, games: null, pending: null };
  store.set(key, d);
  if (d.games && Date.now() - d.at < ttl(d.games)) return Promise.resolve(d.games);
  if (d.pending) return d.pending;
  for (const [k, v] of store) if (Date.now() - v.at >= STALE_MS && !v.pending && k !== key) store.delete(k);
  d.pending = fetch(`${SCHEDULE_BASE}/${PATH[league]}dates=${date}`, { signal: AbortSignal.timeout(8000), cache: "no-store" })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<Espn>;
    })
    .then((j) => {
      d.games = games(league, j);
      d.at = Date.now();
      return d.games;
    })
    .finally(() => (d.pending = null));
  return d.pending;
}

// ESPN's dates are US Eastern days.
const etDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d).replace(/-/g, "");
const etHour = (d: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(d));

/** Eastern days from `now` to `end`, plus yesterday after midnight (late games can still be on). */
function dates(now: Date, end: Date): string[] {
  const out = new Set<string>();
  for (let t = now.getTime(); t < end.getTime() + 86_400_000; t += 86_400_000) out.add(etDate(new Date(Math.min(t, end.getTime()))));
  if (etHour(now) < 6) out.add(etDate(new Date(now.getTime() - 86_400_000)));
  return [...out];
}

const unique = (list: ScheduledGame[]) => {
  const seen = new Set<string>();
  return list.filter((g) => !seen.has(g.id) && seen.add(g.id));
};

/** Games live now or starting before `end`, plus the leagues whose schedule couldn't be read. */
export async function loadSchedule(now: Date, end: Date): Promise<{ games: ScheduledGame[]; failed: League[] }> {
  const ds = dates(now, end);
  const failed: League[] = [];
  const all = await Promise.all(
    LEAGUES.map(async (league) => {
      try {
        return (await Promise.all(ds.map((d) => day(league, d)))).flat();
      } catch (e) {
        console.warn(`[sports] ${league} schedule: ${e instanceof Error ? e.message : e}`);
        failed.push(league);
        return [];
      }
    }),
  );
  const list = all.flat().filter((g) => g.live || (g.start >= new Date(now.getTime() - 15 * 60_000) && g.start < end));
  return { games: unique(list), failed };
}

/**
 * Whatever schedule is at hand, without waiting: for the TV guide, which must not hang on ESPN.
 * Starts a read in the background when the stored one is old; uses up to 6-hour-old data meanwhile.
 */
export function peekSchedule(now: Date, end: Date): ScheduledGame[] {
  const out: ScheduledGame[] = [];
  for (const league of LEAGUES)
    for (const date of dates(now, end)) {
      const d = store.get(`${league}|${date}`);
      if (!d?.games || Date.now() - d.at >= ttl(d.games)) day(league, date).catch((e) => console.warn(`[sports] ${league} schedule: ${e instanceof Error ? e.message : e}`));
      if (d?.games && Date.now() - d.at < STALE_MS) out.push(...d.games);
    }
  return unique(out);
}

// ---- Naming a game: shared by the Sports page and the event guide ----

// Words in a text, lower case without accents or punctuation, padded so " blue jackets " is found as a phrase.
export const words = (s: string) =>
  ` ${s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/** How a team is named in guides: pros by nickname ("Buccaneers"), colleges by school ("Kentucky", "Kennesaw St"). */
export function teamTerms(league: League, t: Team): string[] {
  const raw = PRO.has(league) ? [t.name] : [t.location, t.short];
  const out = new Set<string>();
  for (const r of raw) {
    const w = words(r).trim();
    if (w.length < 3) continue;
    out.add(w);
    if (/ st$/.test(w)) out.add(w.replace(/ st$/, " state"));
    if (/ state$/.test(w)) out.add(w.replace(/ state$/, " st"));
  }
  return [...out];
}

/** True when a text names this game: both teams, or the series for a race. */
export function namesGame(g: ScheduledGame, text: string, terms = g.teams.map((t) => teamTerms(g.league, t))): boolean {
  const t = words(text);
  if (g.league === "NASCAR") return / nascar | cup series /.test(t);
  if (g.league === "F1") return / f1 | formula 1 | formula one /.test(t) && !/ practice | fp[123] /.test(t) && sessionWords(g).test(t);
  return terms.length === 2 && terms.every((team) => team.some((n) => t.includes(` ${n} `)));
}

// An F1 programme names the session: "Qualifying" isn't the race.
const sessionWords = (g: ScheduledGame) =>
  g.note === "Race" ? /^(?!.* (?:qualifying|sprint|quali) ).*$/ : g.note === "Qualifying" ? / qualifying | quali / : g.note?.startsWith("Sprint q") ? / sprint (?:qualifying|shootout) / : / sprint /;

/** Studio shows, highlights and replays that name both teams but aren't the game. */
export const NOT_A_GAME = /\b(?:classics?|replay|rewind|encore|highlights?|hlts|full race|countdown|pre-?game|post-?game|pre-?race|post-?race|preview|recap|in \d+|show|talk|podcast|magazine|breakdown|mic'?d up|avant-match|après-match)\b/i;

/** Typical length, for guide entries (ESPN gives no end time). */
export const GAME_HOURS: Record<League, number> = { NFL: 3.5, NCAAF: 3.5, NBA: 2.5, NHL: 2.75, MLB: 3, NCAAB: 2.25, F1: 2, NASCAR: 3.5 };

/** The scheduled game an event channel's parsed event is, when its time is within 90 minutes. */
export function gameForEvent(ev: { title: string; description: string | null; start: Date }, games: ScheduledGame[]): ScheduledGame | null {
  if (NOT_A_GAME.test(ev.title)) return null;
  const text = `${ev.title} ${ev.description ?? ""}`;
  return games.find((g) => Math.abs(ev.start.getTime() - g.start.getTime()) <= 90 * 60_000 && namesGame(g, text)) ?? null;
}

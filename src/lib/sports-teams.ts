// Team cards for the TV app's Sports screen: each favorite team's record, last result and next game,
// from ESPN's public team pages (no key, no account; nothing about the hub's users is sent).
import { SCHEDULE_BASE, SPORT_PATH, type League } from "./sports-schedule";
import { PRO_TEAM_LEAGUES, teamOptions, type ProTeamLeague } from "./team-logos";

export type TeamGame = {
  start: Date;
  /** The other team. */
  opponent: { abbr: string; name: string; logo: string | null };
  home: boolean;
  /** Finished games: this team's score, the other's, and whether it won. */
  score: string | null;
  opponentScore: string | null;
  won: boolean | null;
  tv: string[];
};
export type TeamCard = {
  /** Favorite id, "NFL|phi". */
  id: string;
  league: League;
  name: string;
  short: string;
  abbr: string;
  logo: string;
  color: string | null;
  record: string | null;
  /** "2nd in NFC East". */
  standing: string | null;
  last: TeamGame | null;
  next: TeamGame | null;
};

type Competitor = {
  homeAway?: string;
  winner?: boolean;
  score?: string | { displayValue?: string };
  team?: { id?: string; abbreviation?: string; displayName?: string; shortDisplayName?: string; logos?: { href?: string }[]; logo?: string };
};
type Stat = { name?: string; value?: number };
type TeamPage = {
  team?: {
    id?: string;
    displayName?: string;
    shortDisplayName?: string;
    abbreviation?: string;
    color?: string;
    standingSummary?: string;
    record?: { items?: { type?: string; summary?: string; stats?: Stat[] }[] };
  };
};
type StandingsNode = {
  name?: string;
  children?: StandingsNode[];
  standings?: { entries?: { team?: { id?: string }; stats?: (Stat & { displayValue?: string })[] }[] };
};
type SchedulePage = {
  events?: {
    date: string;
    competitions?: { status?: { type?: { state?: string } }; broadcasts?: { media?: { shortName?: string } }[]; competitors?: Competitor[] }[];
  }[];
};

const CACHE_MS = 30 * 60_000;
const STALE_MS = 24 * 3_600_000;
const store = new Map<string, { at: number; card: TeamCard | null; pending: Promise<TeamCard> | null }>();

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

// ESPN's team page stopped sending standingSummary, so each league's division table is read once per half
// hour and the team's place worked out from it.
const STANDINGS_BASE = SCHEDULE_BASE.replace("/apis/site/v2/", "/apis/v2/");
const standingsStore = new Map<ProTeamLeague, { at: number; places: Map<string, string> | null; pending: Promise<Map<string, string>> | null }>();

const ordinal = (n: number) => {
  const tens = n % 100;
  const s = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
};
/** "American League Central" → "AL Central", "Atlantic Division" → "Atlantic". */
const divisionName = (name: string) =>
  name.replace(/^American League /, "AL ").replace(/^National League /, "NL ").replace(/ Division$/, "");

/** Team id → "3rd in Atlantic". Hockey ranks by points; the rest by games behind, then winning percentage. */
export function divisionPlaces(league: ProTeamLeague, root: StandingsNode): Map<string, string> {
  const places = new Map<string, string>();
  const num = (stats: (Stat & { displayValue?: string })[] | undefined, name: string) => {
    const s = stats?.find((x) => x.name === name);
    return typeof s?.value === "number" ? s.value : 0;
  };
  const walk = (n: StandingsNode) => {
    const entries = n.standings?.entries ?? [];
    if (entries.length && n.name) {
      const sorted = entries.slice().sort((a, b) =>
        league === "NHL"
          ? num(b.stats, "points") - num(a.stats, "points") || num(b.stats, "wins") - num(a.stats, "wins")
          : num(a.stats, "gamesBehind") - num(b.stats, "gamesBehind") || num(b.stats, "winPercent") - num(a.stats, "winPercent"),
      );
      sorted.forEach((e, i) => e.team?.id && places.set(e.team.id, `${ordinal(i + 1)} in ${divisionName(n.name!)}`));
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(root);
  return places;
}

async function standings(league: ProTeamLeague): Promise<Map<string, string>> {
  const s = standingsStore.get(league) ?? { at: 0, places: null, pending: null };
  standingsStore.set(league, s);
  if (s.places && Date.now() - s.at < CACHE_MS) return s.places;
  s.pending ??= get<StandingsNode>(`${STANDINGS_BASE}/${SPORT_PATH[league]}/standings?level=3`)
    .then((root) => {
      s.places = divisionPlaces(league, root);
      s.at = Date.now();
      return s.places;
    })
    .finally(() => (s.pending = null));
  try {
    return await s.pending;
  } catch (e) {
    console.warn(`[sports] ${league} standings: ${e instanceof Error ? e.message : e}`);
    return s.places ?? new Map();
  }
}

/** The team page's "12-17" leaves out hockey's overtime losses; the scoreboard shows "12-17-5". */
function recordOf(league: ProTeamLeague, item: NonNullable<NonNullable<TeamPage["team"]>["record"]>["items"]): string | null {
  const total = item?.find((i) => i.type === "total") ?? item?.[0];
  if (!total?.summary) return null;
  const ot = total.stats?.find((s) => s.name === "otLosses")?.value;
  if (league === "NHL" && typeof ot === "number" && /^\d+-\d+$/.test(total.summary)) return `${total.summary}-${ot}`;
  return total.summary;
}

const darkLogo =(url: string | undefined) => (url ? url.replace(/\/500\/(?:scoreboard\/)?/, "/500-dark/") : null);
const scoreOf = (c?: Competitor) => (typeof c?.score === "string" ? c.score : (c?.score?.displayValue ?? null));

function teamGame(e: NonNullable<SchedulePage["events"]>[number], teamId: string, done: boolean): TeamGame | null {
  const c = e.competitions?.[0];
  const us = c?.competitors?.find((x) => x.team?.id === teamId);
  const them = c?.competitors?.find((x) => x !== us);
  if (!us || !them) return null;
  return {
    start: new Date(e.date),
    opponent: {
      abbr: them.team?.abbreviation ?? "",
      name: them.team?.shortDisplayName ?? them.team?.displayName ?? "",
      logo: darkLogo(them.team?.logos?.[0]?.href ?? them.team?.logo),
    },
    home: us.homeAway === "home",
    score: done ? scoreOf(us) : null,
    opponentScore: done ? scoreOf(them) : null,
    won: done ? (us.winner ?? null) : null,
    tv: [...new Set((c?.broadcasts ?? []).map((b) => b.media?.shortName ?? "").filter(Boolean))],
  };
}

async function readCard(id: string, league: ProTeamLeague, code: string, logo: string): Promise<TeamCard> {
  const base = `${SCHEDULE_BASE}/${SPORT_PATH[league]}/teams/${encodeURIComponent(code)}`;
  const [page, schedule, places] = await Promise.all([get<TeamPage>(base), get<SchedulePage>(`${base}/schedule`), standings(league)]);
  const t = page.team ?? {};
  const teamId = t.id ?? "";
  const events = (schedule.events ?? []).slice().sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const state = (e: (typeof events)[number]) => e.competitions?.[0]?.status?.type?.state;
  const record = recordOf(league, t.record?.items);
  const last = events.filter((e) => state(e) === "post").at(-1);
  const next = events.find((e) => state(e) !== "post");
  return {
    id,
    league,
    name: t.displayName ?? "",
    short: t.shortDisplayName ?? "",
    abbr: t.abbreviation ?? code.toUpperCase(),
    logo,
    color: t.color && /^[0-9a-f]{6}$/i.test(t.color) ? t.color.toLowerCase() : null,
    record,
    // Out of season the team page has no record but the standings still hold last season's table: leave it off.
    standing: t.standingSummary ?? (record ? (places.get(teamId) ?? null) : null),
    last: last ? teamGame(last, teamId, true) : null,
    next: next ? teamGame(next, teamId, false) : null,
  };
}

/** Cards for favorite ids ("NFL|phi"), in the order given. A team ESPN can't be read for is left out. */
export async function teamCards(ids: string[]): Promise<TeamCard[]> {
  const known = new Map(PRO_TEAM_LEAGUES.flatMap((l) => teamOptions(l).map((t) => [t.id, { league: l, logo: t.logo }] as const)));
  const cards = await Promise.all(
    ids.map(async (id) => {
      const team = known.get(id);
      if (!team) return null;
      const s = store.get(id) ?? { at: 0, card: null, pending: null };
      store.set(id, s);
      if (s.card && Date.now() - s.at < CACHE_MS) return s.card;
      s.pending ??= readCard(id, team.league, id.split("|")[1], team.logo)
        .then((card) => {
          s.card = card;
          s.at = Date.now();
          return card;
        })
        .finally(() => (s.pending = null));
      try {
        return await s.pending;
      } catch (e) {
        console.warn(`[sports] team ${id}: ${e instanceof Error ? e.message : e}`);
        return s.card && Date.now() - s.at < STALE_MS ? s.card : null;
      }
    }),
  );
  return cards.filter((c): c is TeamCard => c !== null);
}

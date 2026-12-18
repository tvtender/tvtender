// Team logos for professional team channels ("NFL-Ravens HD", "US: MINNESOTA WILD", "NBA: DETROIT
// PISTONS"), hotlinked from ESPN's logo server (a.espncdn.com/i/teamlogos/<league>/500-dark/<code>.png):
// current logos as PNG for all NFL, MLB, NBA and NHL teams, in ESPN's version for dark backgrounds
// (TV apps and this site are dark; the same version the epgshare guide feeds use). The codes are ESPN's team abbreviations,
// fixed here so nothing is fetched to match them. NHL's own logo server only has SVG, which TV apps
// don't show.

const BASE = "https://a.espncdn.com/i/teamlogos";

type League = "NFL" | "MLB" | "NBA" | "NHL";
/** code: ESPN abbreviation; nick: nicknames that name the team on their own; city: used only when no nickname matched. */
type Team = { code: string; nick: string[]; city: string[] };

const TEAMS: Record<League, Team[]> = {
  NFL: [
    { code: "sf", nick: ["49ers", "niners"], city: ["san francisco"] },
    { code: "chi", nick: ["bears"], city: ["chicago"] },
    { code: "cin", nick: ["bengals"], city: ["cincinnati"] },
    { code: "buf", nick: ["bills"], city: ["buffalo"] },
    { code: "den", nick: ["broncos"], city: ["denver"] },
    { code: "cle", nick: ["browns"], city: ["cleveland"] },
    { code: "tb", nick: ["buccaneers", "bucs"], city: ["tampa bay"] },
    { code: "ari", nick: ["cardinals"], city: ["arizona"] },
    { code: "lac", nick: ["chargers"], city: [] },
    { code: "kc", nick: ["chiefs"], city: ["kansas city"] },
    { code: "ind", nick: ["colts"], city: ["indianapolis"] },
    { code: "wsh", nick: ["commanders", "redskins", "football team"], city: ["washington"] },
    { code: "dal", nick: ["cowboys"], city: ["dallas"] },
    { code: "mia", nick: ["dolphins"], city: ["miami"] },
    { code: "phi", nick: ["eagles"], city: ["philadelphia"] },
    { code: "atl", nick: ["falcons"], city: ["atlanta"] },
    { code: "nyg", nick: ["giants"], city: [] },
    { code: "jax", nick: ["jaguars", "jags"], city: ["jacksonville"] },
    { code: "nyj", nick: ["jets"], city: [] },
    { code: "det", nick: ["lions"], city: ["detroit"] },
    { code: "gb", nick: ["packers"], city: ["green bay"] },
    { code: "car", nick: ["panthers"], city: ["carolina"] },
    { code: "ne", nick: ["patriots", "pats"], city: ["new england"] },
    { code: "lv", nick: ["raiders"], city: ["las vegas"] },
    { code: "lar", nick: ["rams"], city: [] },
    { code: "bal", nick: ["ravens"], city: ["baltimore"] },
    { code: "no", nick: ["saints"], city: ["new orleans"] },
    { code: "sea", nick: ["seahawks"], city: ["seattle"] },
    { code: "pit", nick: ["steelers"], city: ["pittsburgh"] },
    { code: "hou", nick: ["texans"], city: ["houston"] },
    { code: "ten", nick: ["titans"], city: ["tennessee"] },
    { code: "min", nick: ["vikings"], city: ["minnesota"] },
  ],
  MLB: [
    { code: "laa", nick: ["angels"], city: ["anaheim"] },
    { code: "hou", nick: ["astros"], city: ["houston"] },
    { code: "ath", nick: ["athletics", "a s"], city: ["oakland", "sacramento"] },
    { code: "tor", nick: ["blue jays", "bluejays", "jays"], city: ["toronto"] },
    { code: "atl", nick: ["braves"], city: ["atlanta"] },
    { code: "mil", nick: ["brewers"], city: ["milwaukee"] },
    { code: "stl", nick: ["cardinals"], city: ["st louis"] },
    { code: "chc", nick: ["cubs"], city: [] },
    { code: "ari", nick: ["diamondbacks", "d backs", "dbacks"], city: ["arizona"] },
    { code: "lad", nick: ["dodgers"], city: [] },
    { code: "sf", nick: ["giants"], city: ["san francisco"] },
    { code: "cle", nick: ["guardians", "indians"], city: ["cleveland"] },
    { code: "sea", nick: ["mariners"], city: ["seattle"] },
    { code: "mia", nick: ["marlins"], city: ["miami"] },
    { code: "nym", nick: ["mets"], city: [] },
    { code: "wsh", nick: ["nationals", "nats"], city: ["washington"] },
    { code: "bal", nick: ["orioles"], city: ["baltimore"] },
    { code: "sd", nick: ["padres"], city: ["san diego"] },
    { code: "phi", nick: ["phillies"], city: ["philadelphia"] },
    { code: "pit", nick: ["pirates"], city: ["pittsburgh"] },
    { code: "tex", nick: ["rangers"], city: ["texas"] },
    { code: "tb", nick: ["rays"], city: ["tampa bay"] },
    { code: "bos", nick: ["red sox", "redsox"], city: ["boston"] },
    { code: "cin", nick: ["reds"], city: ["cincinnati"] },
    { code: "col", nick: ["rockies"], city: ["colorado"] },
    { code: "kc", nick: ["royals"], city: ["kansas city"] },
    { code: "det", nick: ["tigers"], city: ["detroit"] },
    { code: "min", nick: ["twins"], city: ["minnesota"] },
    { code: "chw", nick: ["white sox", "whitesox"], city: [] },
    { code: "nyy", nick: ["yankees"], city: [] },
  ],
  NBA: [
    { code: "atl", nick: ["hawks"], city: ["atlanta"] },
    { code: "bos", nick: ["celtics"], city: ["boston"] },
    { code: "bkn", nick: ["nets"], city: ["brooklyn"] },
    { code: "cha", nick: ["hornets"], city: ["charlotte"] },
    { code: "chi", nick: ["bulls"], city: ["chicago"] },
    { code: "cle", nick: ["cavaliers", "cavs"], city: ["cleveland"] },
    { code: "dal", nick: ["mavericks", "mavs"], city: ["dallas"] },
    { code: "den", nick: ["nuggets"], city: ["denver"] },
    { code: "det", nick: ["pistons"], city: ["detroit"] },
    { code: "gs", nick: ["warriors"], city: ["golden state"] },
    { code: "hou", nick: ["rockets"], city: ["houston"] },
    { code: "ind", nick: ["pacers"], city: ["indiana"] },
    { code: "lac", nick: ["clippers"], city: [] },
    { code: "lal", nick: ["lakers"], city: [] },
    { code: "mem", nick: ["grizzlies"], city: ["memphis"] },
    { code: "mia", nick: ["heat"], city: ["miami"] },
    { code: "mil", nick: ["bucks"], city: ["milwaukee"] },
    { code: "min", nick: ["timberwolves", "wolves"], city: ["minnesota"] },
    { code: "no", nick: ["pelicans"], city: ["new orleans"] },
    { code: "ny", nick: ["knicks"], city: [] },
    { code: "okc", nick: ["thunder"], city: ["oklahoma city", "oklahoma"] },
    { code: "orl", nick: ["magic"], city: ["orlando"] },
    { code: "phi", nick: ["76ers", "sixers"], city: ["philadelphia"] },
    { code: "phx", nick: ["suns"], city: ["phoenix"] },
    { code: "por", nick: ["trail blazers", "trailblazers", "blazers"], city: ["portland"] },
    { code: "sac", nick: ["kings"], city: ["sacramento"] },
    { code: "sa", nick: ["spurs"], city: ["san antonio"] },
    { code: "tor", nick: ["raptors"], city: ["toronto"] },
    { code: "utah", nick: ["jazz"], city: ["utah"] },
    { code: "wsh", nick: ["wizards"], city: ["washington"] },
  ],
  NHL: [
    { code: "ana", nick: ["ducks"], city: ["anaheim"] },
    { code: "bos", nick: ["bruins"], city: ["boston"] },
    { code: "buf", nick: ["sabres"], city: ["buffalo"] },
    { code: "cgy", nick: ["flames"], city: ["calgary"] },
    { code: "car", nick: ["hurricanes", "canes"], city: ["carolina"] },
    { code: "chi", nick: ["blackhawks"], city: ["chicago"] },
    { code: "col", nick: ["avalanche", "avs"], city: ["colorado"] },
    { code: "cbj", nick: ["blue jackets"], city: ["columbus"] },
    { code: "dal", nick: ["stars"], city: ["dallas"] },
    { code: "det", nick: ["red wings"], city: ["detroit"] },
    { code: "edm", nick: ["oilers"], city: ["edmonton"] },
    { code: "fla", nick: ["panthers"], city: ["florida"] },
    { code: "la", nick: ["kings"], city: ["los angeles"] },
    { code: "min", nick: ["wild"], city: ["minnesota"] },
    { code: "mtl", nick: ["canadiens", "habs"], city: ["montreal"] },
    { code: "nsh", nick: ["predators", "preds"], city: ["nashville"] },
    { code: "nj", nick: ["devils"], city: ["new jersey"] },
    { code: "nyi", nick: ["islanders"], city: [] },
    { code: "nyr", nick: ["rangers"], city: [] },
    { code: "ott", nick: ["senators", "sens"], city: ["ottawa"] },
    { code: "phi", nick: ["flyers"], city: ["philadelphia"] },
    { code: "pit", nick: ["penguins", "pens"], city: ["pittsburgh"] },
    { code: "sj", nick: ["sharks"], city: ["san jose"] },
    { code: "sea", nick: ["kraken"], city: ["seattle"] },
    { code: "stl", nick: ["blues"], city: ["st louis"] },
    { code: "tb", nick: ["lightning", "bolts"], city: ["tampa bay"] },
    { code: "tor", nick: ["maple leafs", "leafs"], city: ["toronto"] },
    { code: "utah", nick: ["mammoth", "utah hockey club"], city: ["utah"] },
    { code: "van", nick: ["canucks"], city: ["vancouver"] },
    { code: "vgk", nick: ["golden knights"], city: ["vegas", "las vegas"] },
    { code: "wsh", nick: ["capitals", "caps"], city: ["washington"] },
    { code: "wpg", nick: ["jets"], city: ["winnipeg"] },
  ],
};

// Words in the text, lower case without accents ("Montréal" → montreal), padded so " red sox " can be
// found as a phrase. "St. Louis" → " st louis ".
const words = (s: string) =>
  ` ${s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

const LEAGUE_WORDS = /\b(NFL|MLB|NHL|NBA)\b/gi;
const LEAGUES = new Set<string>(["NFL", "MLB", "NBA", "NHL"]);

/** The league a channel belongs to: from its name, else from a category naming just one league. */
function leagueOf(name: string, category: string | null): League | null {
  const inName = new Set((name.match(LEAGUE_WORDS) ?? []).map((w) => w.toUpperCase()));
  const pick = (set: Set<string>) => (set.size === 1 ? ([...set][0] as string) : null);
  const league = pick(inName) ?? (inName.size ? null : pick(new Set((category?.match(LEAGUE_WORDS) ?? []).map((w) => w.toUpperCase()))));
  return league && LEAGUES.has(league) ? (league as League) : null;
}

// Game or event slots ("Panthers at Buccaneers 8:15pm", "Kings @ Ducks") are not team channels.
const EVENT = /\s(?:vs\.?|v|at|@)\s|\d{1,2}:\d{2}|\breplay\b/i;

/** Team logo URL for a single-team channel of a covered league, or null. */
export function matchTeamLogo(c: { name: string; category: string | null }): string | null {
  if (EVENT.test(c.name)) return null;
  const league = leagueOf(c.name, c.category);
  if (!league) return null;
  const text = words(c.name.replace(LEAGUE_WORDS, " "));
  // Nicknames first ("Giants" is unambiguous within a league); cities only when no nickname matched.
  const has = (n: string) => text.includes(` ${n} `);
  const byNick = TEAMS[league].filter((t) => t.nick.some(has));
  const hits = byNick.length ? byNick : TEAMS[league].filter((t) => t.city.some(has));
  return hits.length === 1 ? `${BASE}/${league.toLowerCase()}/500-dark/${hits[0].code}.png` : null;
}

export type ProTeamLeague = "NFL" | "NBA" | "NHL" | "MLB";
export const PRO_TEAM_LEAGUES: ProTeamLeague[] = ["NFL", "NBA", "NHL", "MLB"];
export type TeamOption = { id: string; name: string; logo: string; /** Nickname on its own, "Red Wings". */ short: string };
const titleCase = (s: string) => s.replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase());
// Full names where the table has no city (it shares one) or keeps an older one for matching.
const FULL_NAME: Record<string, string> = {
  "Chargers": "Los Angeles Chargers",
  "Rams": "Los Angeles Rams",
  "Giants": "New York Giants",
  "Jets": "New York Jets",
  "Islanders": "New York Islanders",
  "Rangers": "New York Rangers",
  "St Louis Blues": "St. Louis Blues",
  "Anaheim Angels": "Los Angeles Angels",
  "Oakland Athletics": "Athletics",
  "Cubs": "Chicago Cubs",
  "White Sox": "Chicago White Sox",
  "Dodgers": "Los Angeles Dodgers",
  "Mets": "New York Mets",
  "Yankees": "New York Yankees",
  "St Louis Cardinals": "St. Louis Cardinals",
  "Clippers": "LA Clippers",
  "Lakers": "Los Angeles Lakers",
  "Knicks": "New York Knicks",
};

/** Teams of a league for the favourite-team picker: id "NFL|tb", name "Tampa Bay Buccaneers". */
export function teamOptions(league: ProTeamLeague): TeamOption[] {
  return TEAMS[league]
    .map((t) => {
      const name = titleCase(`${t.city[0] ?? ""} ${t.nick[0]}`.trim());
      const short = titleCase(t.nick[0]);
      return { id: `${league}|${t.code}`, name: FULL_NAME[name] ?? name, short, logo: `${BASE}/${league.toLowerCase()}/500-dark/${t.code}.png` };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The picker id ("NHL|utah") of a team named by its nickname ("Mammoth"), or null. */
export function teamId(league: ProTeamLeague, nickname: string): string | null {
  const n = words(nickname).trim();
  const t = TEAMS[league].find((x) => x.nick.includes(n));
  return t ? `${league}|${t.code}` : null;
}

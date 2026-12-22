// Fake Xtream Codes provider for the end-to-end checks: three accounts (alice/pw1, bob/pw2, carol/pw3 with other channel ids), four
// categories (one of event slots), nine channels, a small XMLTV guide, get.php M3U output and a plain M3U playlist.
// Streams are never served: the hub only redirects to them.
import http from "node:http";
import { once } from "node:events";

const accounts = { alice: "pw1", bob: "pw2", carol: "pw3" };
const cats = [
  { category_id: "1", category_name: "US| NEWS" },
  { category_id: "2", category_name: "US| SPORTS" },
  { category_id: "3", category_name: "UK| ENTERTAINMENT" },
  { category_id: "4", category_name: "US| PPV EVENTS" },
];
// An event slot that starts two hours after the checks start, named like real providers do.
const ev = new Date(Date.now() + 2 * 3600e3).toISOString();
export const eventName = `NEXT | Bills vs Jets | ${ev.slice(0, 10)} | ${ev.slice(11, 16)} (GMT) | US: PPV 1`;
const chans = [
  ["CNN", "1", "CNN.us"], ["Fox News", "1", "FoxNews.us"], ["MSNBC", "1", "MSNBC.us"],
  ["ESPN", "2", "ESPN.us"], ["FOX Sports 1", "2", "FS1.us"], ["NHL Network", "2", null],
  ["BBC One", "3", "BBCOne.uk"], ["ITV1", "3", "ITV1.uk"], [eventName, "4", null],
].map(([name, cat, epg], i) => ({ num: i + 1, name, stream_id: 100 + i, stream_icon: "", epg_channel_id: epg, category_id: cat, tv_archive: 0 }));
// Carol is a different provider: the same channels under other names and ids (700+), ESPN twice (so it has no
// clear match), no event slot, and a Weather channel whose id (100) is CNN's at Alice and Bob.
const carolChans = [
  ...chans.filter((c) => c.category_id !== "4").map((c, i) => ({ ...c, stream_id: 700 + i, name: `${c.category_id === "3" ? "UK" : "US"}: ${c.name} HD` })),
  { ...chans[3], num: 9, stream_id: 720, name: "US: ESPN FHD" },
  { ...chans[0], num: 10, stream_id: 100, name: "Weather", epg_channel_id: null },
];

// Films & series: film categories 11 and 12 (a few titles each), series 21 and 22, and categories 98 and 99 with
// generated lists of 15,000 and 186,000 films, streamed, for the flat-memory check. Titles carry a direct_source link the
// hub must blank out. Episodes of series 6001 are 9001 (category 21); of 6002, 9101 (category 22).
// Categories 301-310 are empty and hidden by default: showing more than ten makes the hub ask for the whole list
// rather than one call per category. Category 78 is a list that breaks off mid-way (not valid JSON).
const EMPTY_EXTRA = Array.from({ length: 10 }, (_, i) => ({ category_id: String(301 + i), category_name: `US| MOVIES EXTRA ${i + 1}` }));
const vodCats = [
  { category_id: "11", category_name: "US| MOVIES ACTION" },
  { category_id: "12", category_name: "UK| MOVIES DRAMA" },
  { category_id: "98", category_name: "US| MOVIES SMALL" },
  { category_id: "99", category_name: "US| MOVIES BIG" },
  { category_id: "78", category_name: "US| MOVIES BROKEN" },
  ...EMPTY_EXTRA,
];
const seriesCats = [
  { category_id: "21", category_name: "US| SERIES DRAMA" },
  { category_id: "22", category_name: "UK| SERIES COMEDY" },
  { category_id: "23", category_name: "US| SERIES HUGE" },
];
// Generated lists for the memory check: a small one (98) and a big one (99) to compare how much memory each adds.
const GENERATED = { "98": 15_000, "99": 186_000 };
// A generated series list (23) of 50,000 for the series side of the memory check.
const GENERATED_SERIES = { "23": 50_000 };
const bigSeries = (i) => ({ num: i, name: `Generated series ${i}`, series_id: 200_000 + i, cover: "", category_id: "23", rating: "5", last_modified: "0" });
const direct = (kind, id) => `https://provider.example/${kind}/${id}.mkv`;
const films = [
  { name: "Action Film", stream_id: 5001, category_id: "11" },
  { name: "Drama Film", stream_id: 5002, category_id: "12" },
  { name: "Second Action", stream_id: 5003, category_id: "11" },
  // Not in any list, only in get_vod_info: the first play of it has to ask the provider (the film table has no row yet).
  { name: "Unlisted Action", stream_id: 5004, category_id: "11", listed: false },
].map((f) => ({ num: 0, ...f, stream_icon: "", rating: "7", added: "0", container_extension: "mkv", direct_source: direct("movie", f.stream_id) }));
const shows = [
  { name: "Show One", series_id: 6001, category_id: "21", episode: { id: "9001", title: "Pilot" } },
  { name: "Show Two", series_id: 6002, category_id: "22", episode: { id: "9101", title: "Opening" } },
  // Its info comes without category_id (some providers do that): the hub files it under its series-list category, 22.
  { name: "Show Three", series_id: 6003, category_id: "22", episode: { id: "9201", title: "Finale" }, noInfoCategory: true },
];
const seriesRow = (s) => ({ num: 0, name: s.name, series_id: s.series_id, cover: "", category_id: s.category_id, rating: "7", last_modified: "0" });
// About 390 bytes of JSON a title, so 186,000 titles are about 73 MB, like a big provider's list. The plot is padding.
const bigFilm = (i) => ({ num: i, name: `Generated film ${i}`, stream_id: 100_000 + i, stream_icon: "", rating: "5", added: "0", category_id: "99", container_extension: "mkv", direct_source: "", plot: "x".repeat(180) });
// Every list request the hub makes, as "action:category" ("*" when no category was asked for). Read and cleared by
// GET /__lists, so a check can see what the provider was asked for and by whom.
let listLog = [];
// Every get_vod_info the hub makes (the film id), read and cleared by GET /__info, so a check can see when the provider was asked.
let infoLog = [];
// Streams a generated films list in ~64 kB pieces, waiting for the socket to drain, so the provider never holds it.
async function writeBig(res, count, make = bigFilm) {
  let piece = "[";
  for (let i = 1; i <= count; i++) {
    piece += (i > 1 ? "," : "") + JSON.stringify(make(i));
    if (piece.length > 64_000) {
      if (!res.write(piece)) await once(res, "drain");
      piece = "";
    }
  }
  res.end(piece + "]");
}

const xmltvTime = (h) => new Date(Date.now() + h * 3600e3).toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
// Guide ids left out of the next downloads (GET /__drop?ch=CNN.us), like a feed that skips a channel.
const dropped = new Set();
let slowGuideMs = 0;
// Streams in use the account check reports (GET /__active?n=2), for the streams-in-use checks.
let activeCons = 0;
// Films & series fail (GET /__fail?on=1): the provider answers 500 with its address echoed in the body, like a PHP
// error page does. The checks use this to see that the TV's answers and the app's logs keep the login out.
let vodFails = false;
// Category lists that don't parse (GET /__badcats?on=1): the provider answers 200 with an object, not a list.
let vodCatsBroken = false;
let ntfyLog = [];
let ntfyFails = false;
// Only the first 3 channels are listed (GET /__short?on=1), like a provider with a hiccup.
let shortList = false;
// Channel syncs that reached the channel list (GET /__syncs), so a check knows a sync has passed its category steps.
let syncLog = [];
function guide() {
  const withGuide = chans.filter((c) => c.epg_channel_id && !dropped.has(c.epg_channel_id));
  return `<?xml version="1.0"?><tv>${withGuide.map((c) => `<channel id="${c.epg_channel_id}"><display-name>${c.name}</display-name></channel>`).join("")}${withGuide
    // ESPN's show packs its episode and a small-letter Live mark into the title, as many providers do.
    .map((c) => `<programme start="${xmltvTime(-1)}" stop="${xmltvTime(1)}" channel="${c.epg_channel_id}"><title>${c.epg_channel_id === "ESPN.us" ? "SportsCenter - Late Edition ᴸᶦᵛᵉ" : `${c.name} Live`}</title></programme>`)
    .join("")}${
    // A live NHL game on ESPN after its show, and a rerun that must not count as a game.
    withGuide.some((c) => c.epg_channel_id === "ESPN.us")
      ? `<programme start="${xmltvTime(1)}" stop="${xmltvTime(4)}" channel="ESPN.us"><title>Live: NHL Hockey</title><sub-title>Florida Panthers at New York Islanders</sub-title><category>Sports</category><category>Hockey</category><premiere/></programme>` +
        `<programme start="${xmltvTime(4)}" stop="${xmltvTime(5)}" channel="ESPN.us"><title>NHL Hockey</title><sub-title>Boston Bruins at Toronto Maple Leafs</sub-title><category>Sports</category><category>Hockey</category><previously-shown/></programme>`
      : ""
  }</tv>`;
}

// A fake ESPN scoreboard (the app's SPORTS_SCHEDULE_URL points here): the NHL game on ESPN at +1 h, a game
// whose only airing is a rerun (+4 h), the NFL event slot's game (+2 h), a college game no channel shows,
// and two games on now (no channel shows them): NBA with top scorers, MLB with the count and bases.
const at = (h) => new Date(Date.now() + h * 3600e3).toISOString().slice(0, 16) + "Z";
const logo = (lg, c) => `https://a.espncdn.com/i/teamlogos/${lg}/500/scoreboard/${c}.png`;
const team = (lg, homeAway, name, location, abbr, more = {}) => ({
  id: `${lg}-${abbr}`,
  homeAway,
  score: "0",
  team: { id: `${lg}-${abbr}`, name, location, shortDisplayName: name, abbreviation: abbr, logo: logo(lg, abbr.toLowerCase()), color: "041e42" },
  records: [{ summary: "10-5" }],
  ...more,
});
const game = (id, name, h, tv, comp, more = {}) => ({
  id,
  name,
  date: at(h),
  status: { type: { state: "pre", shortDetail: "" } },
  competitions: [{ broadcasts: [{ names: tv }], competitors: comp, venue: { fullName: "Test Arena" }, ...more }],
});
const live = (g, detail) => ({ ...g, status: { type: { state: "in", shortDetail: detail } } });
const scorer = (name, value, id) => ({ name: "points", abbreviation: "PTS", leaders: [{ displayValue: value, athlete: { shortName: name, headshot: `https://a.espncdn.com/i/headshots/nba/players/full/${id}.png` } }] });
const SCOREBOARD = {
  "hockey/nhl": [
    game("1", "Florida Panthers at New York Islanders", 1, ["ESPN"], [team("nhl", "away", "Panthers", "Florida", "FLA"), team("nhl", "home", "Islanders", "New York", "NYI")]),
    game("2", "Boston Bruins at Toronto Maple Leafs", 4, ["TNT"], [team("nhl", "away", "Bruins", "Boston", "BOS"), team("nhl", "home", "Maple Leafs", "Toronto", "TOR")]),
  ],
  "football/nfl": [
    game("3", "Buffalo Bills at New York Jets", 2, ["CBS"], [team("nfl", "away", "Bills", "Buffalo", "BUF"), team("nfl", "home", "Jets", "New York", "NYJ")], {
      leaders: [{ name: "passingYards", abbreviation: "PYDS", leaders: [{ displayValue: "3120 YDS, 24 TD", athlete: { shortName: "J. Allen", headshot: "https://a.espncdn.com/i/headshots/nfl/players/full/3918298.png", team: { id: "nfl-BUF" } } }] }],
    }),
  ],
  "basketball/nba": [
    live(
      game("5", "Boston Celtics at New York Knicks", -1, ["MSG"], [
        team("nba", "away", "Celtics", "Boston", "BOS", { score: "88", leaders: [scorer("J. Tatum", "27", "4065648")] }),
        team("nba", "home", "Knicks", "New York", "NY", { score: "91", leaders: [scorer("J. Brunson", "30", "3934672")] }),
      ]),
      "Q4 5:12",
    ),
  ],
  "baseball/mlb": [
    live(
      game("6", "New York Yankees at Boston Red Sox", -1, ["YES"], [team("mlb", "away", "Yankees", "New York", "NYY", { score: "3" }), team("mlb", "home", "Red Sox", "Boston", "BOS", { score: "2" })], {
        situation: { balls: 2, strikes: 1, outs: 2, onFirst: true, onSecond: false, onThird: true, lastPlay: { text: "Devers singled to right." } },
      }),
      "Bot 7th",
    ),
  ],
  "basketball/mens-college-basketball": [
    game("4", "Rider Broncs at UConn Huskies", 3, ["FS1"], [team("ncaa", "away", "Broncs", "Rider", "RID"), team("ncaa", "home", "Huskies", "UConn", "CONN", { curatedRank: { current: 4 } })]),
  ],
};

// ESPN team pages for the favorite-team cards: Florida Panthers (NHL|fla).
const TEAMS = {
  "hockey/nhl/fla": {
    // Like ESPN's: no standingSummary, and the hockey record without overtime losses (those are in stats).
    team: { id: "26", displayName: "Florida Panthers", shortDisplayName: "Panthers", abbreviation: "FLA", color: "041e42", record: { items: [{ type: "total", summary: "22-9", stats: [{ name: "otLosses", value: 3 }] }] } },
  },
};
// ESPN's standings by division (not in order): the Panthers lead the Atlantic on points.
const standingRow = (id, points, wins) => ({ team: { id }, stats: [{ name: "points", value: points }, { name: "wins", value: wins }] });
const STANDINGS = {
  "hockey/nhl": {
    children: [
      { name: "Eastern Conference", children: [{ name: "Atlantic Division", standings: { entries: [standingRow("20", 40, 18), standingRow("26", 47, 22), standingRow("1", 44, 20)] } }] },
    ],
  },
};
const schedTeam = (id, abbr, name, homeAway, score, winner) => ({ homeAway, winner, score: score && { displayValue: score }, team: { id, abbreviation: abbr, shortDisplayName: name, logos: [{ href: logo("nhl", abbr.toLowerCase()) }] } });
const SCHEDULES = {
  "hockey/nhl/fla": {
    events: [
      { date: at(-48), competitions: [{ status: { type: { state: "post" } }, competitors: [schedTeam("26", "FLA", "Panthers", "home", "4", true), schedTeam("5", "TB", "Lightning", "away", "2", false)] }] },
      { date: at(1), competitions: [{ status: { type: { state: "pre" } }, broadcasts: [{ media: { shortName: "ESPN" } }], competitors: [schedTeam("26", "FLA", "Panthers", "away"), schedTeam("12", "NYI", "Islanders", "home")] }] },
    ],
  },
};

/** Starts the fake provider on 127.0.0.1:`port`. Returns the http.Server (call .close() when done). */
export function startProvider(port) {
  const base = `http://127.0.0.1:${port}`;
  const exp = String(Math.floor(Date.now() / 1000) + 40 * 86400);
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, base);
    const user = u.searchParams.get("username");
    const ok = accounts[user] === u.searchParams.get("password");

    if (u.pathname === "/player_api.php") {
      res.setHeader("content-type", "application/json");
      const action = u.searchParams.get("action");
      if (!ok) return res.end(JSON.stringify({ user_info: { auth: 0 } }));
      if (vodFails && action && /vod|series/.test(action)) {
        res.statusCode = 500;
        return res.end(`provider error for ${u.href}`);
      }
      if (action === "get_live_categories") return res.end(JSON.stringify(cats));
      if (action === "get_live_streams") {
        syncLog.push(user);
        return res.end(JSON.stringify(user === "carol" ? carolChans : shortList ? chans.slice(0, 3) : chans));
      }
      // Every category request is logged in the list log (GET /__lists), so "nothing asked" can be checked.
      if (action === "get_vod_categories" || action === "get_series_categories") {
        listLog.push(`${action}:*`);
        if (vodCatsBroken) return res.end(`{"error":"list not available"}`);
        return res.end(JSON.stringify(action === "get_vod_categories" ? vodCats : seriesCats));
      }
      if (action === "get_vod_streams") {
        const cat = u.searchParams.get("category_id");
        listLog.push(`get_vod_streams:${cat ?? "*"}`);
        if (cat === "78") { res.write(`[{"stream_id":7801,"name":"Broken 1","category_id":"78"},{"stream_id":7802,"name":"Broken 2","category_id":"78"},{"stream_id":78`); return res.end(); }
        if (GENERATED[cat]) return writeBig(res, GENERATED[cat]);
        return res.end(JSON.stringify(films.filter((f) => f.listed !== false && (!cat || f.category_id === cat))));
      }
      if (action === "get_series") {
        const cat = u.searchParams.get("category_id");
        listLog.push(`get_series:${cat ?? "*"}`);
        if (GENERATED_SERIES[cat]) return writeBig(res, GENERATED_SERIES[cat], bigSeries);
        return res.end(JSON.stringify(shows.filter((s) => !cat || s.category_id === cat).map(seriesRow)));
      }
      if (action === "get_vod_info") {
        infoLog.push(u.searchParams.get("vod_id"));
        const f = films.find((x) => String(x.stream_id) === u.searchParams.get("vod_id"));
        if (!f) return res.end("{}");
        return res.end(JSON.stringify({ info: { name: f.name, category_id: f.category_id }, movie_data: { ...f, num: undefined } }));
      }
      if (action === "get_series_info") {
        const s = shows.find((x) => String(x.series_id) === u.searchParams.get("series_id"));
        if (!s) return res.end("{}");
        const ep = { id: s.episode.id, episode_num: 1, title: s.episode.title, container_extension: "mkv", direct_source: direct("series", s.episode.id), info: {} };
        const info = { ...seriesRow(s), name: s.name };
        if (s.noInfoCategory) delete info.category_id;
        return res.end(JSON.stringify({ info, episodes: { 1: [ep] } }));
      }
      if (action) return res.end("[]");
      return res.end(JSON.stringify({
        user_info: { auth: 1, status: "Active", exp_date: exp, max_connections: "2", active_cons: String(activeCons), allowed_output_formats: ["ts", "m3u8"] },
        server_info: { timezone: "UTC" },
      }));
    }
    // Stand-in for GitHub's "latest release" (Settings → Updates): always newer than the app.
    if (u.pathname === "/github/releases/latest") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ tag_name: "v9.9.0", html_url: "https://github.com/tvtender/tvtender/releases/tag/v9.9.0" }));
    }
    const espnTeam = /^\/espn\/(.+)\/teams\/([^/]+)(\/schedule)?$/.exec(u.pathname);
    if (espnTeam) {
      const body = (espnTeam[3] ? SCHEDULES : TEAMS)[`${espnTeam[1]}/${espnTeam[2]}`];
      res.statusCode = body ? 200 : 404;
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(body ?? { code: 404 }));
    }
    const espnStandings = /^\/espn\/(.+)\/standings$/.exec(u.pathname);
    if (espnStandings) {
      const body = STANDINGS[espnStandings[1]];
      res.statusCode = body ? 200 : 404;
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(body ?? { code: 404 }));
    }
    const espn = /^\/espn\/(.+)\/scoreboard$/.exec(u.pathname);
    if (espn) {
      res.setHeader("content-type", "application/json");
      // Each date asked for gets the same games: the app removes repeats.
      return res.end(JSON.stringify({ events: SCOREBOARD[espn[1]] ?? [] }));
    }
    if (u.pathname === "/__fail") {
      vodFails = u.searchParams.get("on") === "1";
      return res.end("ok");
    }
    if (u.pathname === "/__badcats") {
      vodCatsBroken = u.searchParams.get("on") === "1";
      return res.end("ok");
    }
    // Stand-in for an ntfy server: messages are posted to its root (GET /__ntfy reads them, ?fail=1 makes it refuse).
    if (u.pathname === "/" && req.method === "POST") {
      let body = "";
      for await (const c of req) body += c;
      if (ntfyFails) { res.statusCode = 403; return res.end(); }
      ntfyLog.push(JSON.parse(body));
      return res.end("{}");
    }
    if (u.pathname === "/__ntfy") {
      if (u.searchParams.has("fail")) ntfyFails = u.searchParams.get("fail") === "1";
      const out = ntfyLog;
      if (u.searchParams.get("clear")) ntfyLog = [];
      return res.end(JSON.stringify(out));
    }
    if (u.pathname === "/__short") {
      shortList = u.searchParams.get("on") === "1";
      return res.end("ok");
    }
    if (u.pathname === "/__syncs") {
      const out = syncLog;
      if (u.searchParams.get("clear")) syncLog = [];
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(out));
    }
    if (u.pathname === "/__info") {
      const out = infoLog;
      if (u.searchParams.get("clear")) infoLog = [];
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(out));
    }
    if (u.pathname === "/__lists") {
      const out = listLog;
      if (u.searchParams.get("clear")) listLog = [];
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(out));
    }
    if (u.pathname === "/__drop") {
      dropped.add(u.searchParams.get("ch"));
      return res.end("ok");
    }
    if (u.pathname === "/__active") {
      activeCons = Number(u.searchParams.get("n") ?? 0);
      return res.end("ok");
    }
    if (u.pathname === "/__slowguide") {
      slowGuideMs = Number(u.searchParams.get("ms") ?? 0);
      return res.end("ok");
    }
    if (u.pathname === "/xmltv.php") {
      if (!ok) { res.statusCode = 401; return res.end(); }
      if (slowGuideMs) await new Promise((r) => setTimeout(r, slowGuideMs)); // lets the checks see a refresh in progress
      res.setHeader("content-type", "application/xml");
      return res.end(guide());
    }
    if (u.pathname === "/get.php") {
      if (!ok) { res.statusCode = 401; return res.end(); }
      const lines = chans.map((c) => {
        const group = cats.find((k) => k.category_id === c.category_id).category_name;
        return `#EXTINF:-1 tvg-id="${c.epg_channel_id ?? ""}" group-title="${group}",${c.name}\n${base}/live/${user}/${accounts[user]}/${c.stream_id}.ts`;
      });
      return res.end(`#EXTM3U\n${lines.join("\n")}\n`);
    }
    // A second guide feed with a near match for NHL Network (for Match guides now): close, but not chosen for you.
    if (u.pathname === "/extra.xml") {
      res.setHeader("content-type", "application/xml");
      return res.end(`<?xml version="1.0"?><tv><channel id="NHL.Network.USA.us"><display-name>NHL Network USA</display-name></channel>` +
        `<programme start="${xmltvTime(-1)}" stop="${xmltvTime(1)}" channel="NHL.Network.USA.us"><title>NHL Tonight</title></programme></tv>`);
    }
    // A feed to preview (Admin → EPG → Preview): a guide for the plain M3U's Local News, which has none, and CNN
    // again (a backup only). NHL Network is in it too, but it's set to "No guide" by then, so it must not count.
    if (u.pathname === "/preview.xml") {
      res.setHeader("content-type", "application/xml");
      return res.end(`<?xml version="1.0"?><tv><channel id="LocalNews.preview"><display-name>Local News</display-name></channel>` +
        `<channel id="NHLNetwork.preview"><display-name>NHL Network</display-name></channel>` +
        `<channel id="CNN.preview"><display-name>CNN</display-name></channel>` +
        `<programme start="${xmltvTime(-1)}" stop="${xmltvTime(1)}" channel="LocalNews.preview"><title>Local News at Six</title></programme>` +
        `<programme start="${xmltvTime(-1)}" stop="${xmltvTime(1)}" channel="NHLNetwork.preview"><title>NHL Now</title></programme>` +
        `<programme start="${xmltvTime(-1)}" stop="${xmltvTime(1)}" channel="CNN.preview"><title>CNN Newsroom</title></programme></tv>`);
    }
    if (u.pathname === "/plain.m3u") {
      return res.end(`#EXTM3U\n#EXTINF:-1 group-title="Local",Local News\n${base}/stream/1.ts\n#EXTINF:-1 group-title="Local",Weather\n${base}/stream/2.ts\n`);
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

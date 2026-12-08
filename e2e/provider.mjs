// Fake Xtream Codes provider for the end-to-end checks: three accounts (alice/pw1, bob/pw2, carol/pw3 with other channel ids), four
// categories (one of event slots), nine channels, a small XMLTV guide, get.php M3U output and a plain M3U playlist.
// Streams are never served: the hub only redirects to them.
import http from "node:http";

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

const xmltvTime = (h) => new Date(Date.now() + h * 3600e3).toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
// Guide ids left out of the next downloads (GET /__drop?ch=CNN.us), like a feed that skips a channel.
const dropped = new Set();
let slowGuideMs = 0;
// Streams in use the account check reports (GET /__active?n=2), for the streams-in-use checks.
let activeCons = 0;
function guide() {
  const withGuide = chans.filter((c) => c.epg_channel_id && !dropped.has(c.epg_channel_id));
  return `<?xml version="1.0"?><tv>${withGuide.map((c) => `<channel id="${c.epg_channel_id}"><display-name>${c.name}</display-name></channel>`).join("")}${withGuide
    .map((c) => `<programme start="${xmltvTime(-1)}" stop="${xmltvTime(1)}" channel="${c.epg_channel_id}"><title>${c.name} Live</title></programme>`)
    .join("")}${
    // A live NHL game on ESPN after its show, and a rerun that must not count as a game.
    withGuide.some((c) => c.epg_channel_id === "ESPN.us")
      ? `<programme start="${xmltvTime(1)}" stop="${xmltvTime(4)}" channel="ESPN.us"><title>Live: NHL Hockey</title><sub-title>Florida Panthers at New York Islanders</sub-title><category>Sports</category><category>Hockey</category><premiere/></programme>` +
        `<programme start="${xmltvTime(4)}" stop="${xmltvTime(5)}" channel="ESPN.us"><title>NHL Hockey</title><sub-title>Boston Bruins at Toronto Maple Leafs</sub-title><category>Sports</category><category>Hockey</category><previously-shown/></programme>`
      : ""
  }</tv>`;
}

// A fake ESPN scoreboard (the app's SPORTS_SCHEDULE_URL points here): the NHL game on ESPN at +1 h, a game
// whose only airing is a rerun (+4 h), the NFL event slot's game (+2 h) and a college game no channel shows.
const at = (h) => new Date(Date.now() + h * 3600e3).toISOString().slice(0, 16) + "Z";
const logo = (lg, c) => `https://a.espncdn.com/i/teamlogos/${lg}/500/scoreboard/${c}.png`;
const team = (lg, homeAway, name, location, abbr) => ({ homeAway, score: "0", team: { name, location, shortDisplayName: name, abbreviation: abbr, logo: logo(lg, abbr.toLowerCase()) } });
const game = (id, name, h, tv, comp) => ({ id, name, date: at(h), status: { type: { state: "pre", shortDetail: "" } }, competitions: [{ broadcasts: [{ names: tv }], competitors: comp }] });
const SCOREBOARD = {
  "hockey/nhl": [
    game("1", "Florida Panthers at New York Islanders", 1, ["ESPN"], [team("nhl", "away", "Panthers", "Florida", "FLA"), team("nhl", "home", "Islanders", "New York", "NYI")]),
    game("2", "Boston Bruins at Toronto Maple Leafs", 4, ["TNT"], [team("nhl", "away", "Bruins", "Boston", "BOS"), team("nhl", "home", "Maple Leafs", "Toronto", "TOR")]),
  ],
  "football/nfl": [game("3", "Buffalo Bills at New York Jets", 2, ["CBS"], [team("nfl", "away", "Bills", "Buffalo", "BUF"), team("nfl", "home", "Jets", "New York", "NYJ")])],
  "basketball/mens-college-basketball": [game("4", "Rider Broncs at UConn Huskies", 3, ["FS1"], [team("ncaa", "away", "Broncs", "Rider", "RID"), team("ncaa", "home", "Huskies", "UConn", "CONN")])],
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
      if (action === "get_live_categories") return res.end(JSON.stringify(cats));
      if (action === "get_live_streams") return res.end(JSON.stringify(user === "carol" ? carolChans : chans));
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
    const espn = /^\/espn\/(.+)\/scoreboard$/.exec(u.pathname);
    if (espn) {
      res.setHeader("content-type", "application/json");
      // Each date asked for gets the same games: the app removes repeats.
      return res.end(JSON.stringify({ events: SCOREBOARD[espn[1]] ?? [] }));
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

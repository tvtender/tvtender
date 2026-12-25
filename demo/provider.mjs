// The demo's TV provider. Every channel, show and logo here is made up; there is no video behind them.
import http from "node:http";

const CATEGORIES = ["Local", "News", "Sports", "Movies", "Home & Garden", "Kids", "Music", "Travel"];
const SHOWS = {
  "River City": ["Morning Update", "Talk of the Town", "Name That Place", "River City Stories", "Old Town Road Trip"],
  "Harbor TV": ["Harbor Morning", "Around the Bay", "Boats and Tides", "The Lighthouse", "Market Day"],
  "North 4": ["Good Day North", "The Hazel Moore Show", "Fix It Fast", "Small Claims", "Neighbors"],
  "Park TV": ["Trails", "Lakes", "Campfire", "Wild Woods", "Night Sky"],
  "Weather Now": ["Forecast", "Storm Watch", "Weather Update"],
  "World News 24": ["Headlines", "Business Today", "World Report", "The Briefing"],
  "Movie Barn": ["The Last Ferry", "Summer Matinee", "Night Train", "Wide Country"],
  "Maple Street TV": ["Maple Street", "Second Chances", "Kitchen Table", "Sunday Drive"],
  "Garden Time": ["The Flower Hour", "Tomatoes 101", "Small Yard, Big Ideas", "Ask a Gardener"],
};
const OTHER_SHOWS = [
  [/^Arena|Sports/, ["Pregame", "Game of the Week", "Postgame"]],
  [/^Matinee|Movies/, ["Afternoon Feature", "Double Bill", "Late Show"]],
  [/News/, ["Headlines", "The Briefing", "World Report"]],
  [/./, ["At Home", "Weekend Projects", "Simple Suppers"]],
];
const LOGOS = {
  "River City": ["#1f6f8b", "RC"],
  "Harbor TV": ["#173f5f", "H"],
  "North 4": ["#b3392f", "4"],
  "Park TV": ["#3c7a3f", "P"],
  "Weather Now": ["#a87600", "W"],
  "World News 24": ["#30336b", "24"],
  "Movie Barn": ["#7a2f2f", "MB"],
  "Maple Street TV": ["#9a4f1c", "M"],
  "Garden Time": ["#4f8733", "G"],
  "Garden Time Classics": ["#8a6d3b", "GC"],
  "The Secret Garden Channel": ["#7a4e9e", "SG"],
};
const COUNTRIES = { US: "United States", CA: "Canada", UK: "United Kingdom", FR: "France", DE: "Germany", ES: "Spain", IT: "Italy", BR: "Brazil" };

const guideId = (name) => `${name.replace(/\W/g, "")}.demo`;
const slug = (name) => name.toLowerCase().replace(/\W+/g, "-");
export const logoUrl = (site, name) => (LOGOS[name] ? `${site}/_demo/logo/${slug(name)}.svg` : "");

/** /_demo/logo/<name>.svg, or null. */
export function logoSvg(file) {
  const hit = Object.entries(LOGOS).find(([name]) => `${slug(name)}.svg` === file);
  if (!hit) return null;
  const [color, text] = hit[1];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 140"><rect width="240" height="140" rx="22" fill="${color}"/><text x="120" y="98" text-anchor="middle" font-family="Segoe UI,Helvetica,Arial,sans-serif" font-weight="800" font-size="80" fill="#fff">${text}</text></svg>`;
}

function smallList(site) {
  const out = [];
  const add = (name, cat, guide = true) =>
    out.push({ num: out.length + 1, name, stream_id: 1000 + out.length, stream_icon: logoUrl(site, name), epg_channel_id: guide ? guideId(name) : null, category_id: String(cat), tv_archive: 0 });
  for (const [name, cat] of [["River City", 1], ["Harbor TV", 1], ["North 4", 1], ["Park TV", 8], ["Weather Now", 2], ["World News 24", 2], ["Movie Barn", 4], ["Maple Street TV", 1], ["Garden Time", 5]]) add(name, cat);
  for (const name of ["Garden Time Classics", "The Secret Garden Channel", "Cozy Kitchen", "Fixer Barn"]) add(name, 5);
  for (let i = 1; i <= 160; i++) add(`Matinee ${i}`, 4);
  for (let i = 1; i <= 90; i++) add(`Arena ${i}`, 3);
  for (let i = 1; i <= 60; i++) add(`Radio Lane ${i}`, 7, false);
  return { categories: CATEGORIES.map((n, i) => ({ category_id: String(i + 1), category_name: n })), channels: out };
}

/** The big provider: 8 countries, 48 categories, 4,320 channels. It has the small list's channels too, so favorites can follow a TV here. */
function bigList(site) {
  const known = smallList(site);
  const left = Object.fromEntries(CATEGORIES.map((c, i) => [c, known.channels.filter((ch) => ch.category_id === String(i + 1))]));
  left.Local.push(...left["Home & Garden"], ...left.Travel);
  const categories = [];
  const channels = [];
  for (const [cc, country] of Object.entries(COUNTRIES)) {
    for (const g of ["Local", "News", "Sports", "Movies", "Kids", "Music"]) {
      const category_id = String(100 + categories.length);
      categories.push({ category_id, category_name: `${cc}| ${g.toUpperCase()}` });
      for (let i = 0; i < 90; i++) {
        const num = channels.length + 1;
        const same = cc === "US" ? left[g].shift() : undefined;
        const name = same?.name ?? `${country} ${g} ${i + 1}`;
        channels.push({ num, name, stream_id: 5000 + num, stream_icon: logoUrl(site, name), epg_channel_id: same?.epg_channel_id ?? (cc === "US" && g !== "Music" ? guideId(name) : null), category_id, tv_archive: 0 });
      }
    }
  }
  return { categories, channels };
}

const stamp = (ms) => `${new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 14)} +0000`;
const esc = (s) => s.replace(/&/g, "&amp;");
const HOUR = 3600e3;

/** A guide from three hours ago to two days ahead. */
function guide(channels) {
  const list = channels.filter((c) => c.epg_channel_id);
  const out = ['<?xml version="1.0" encoding="UTF-8"?><tv>'];
  for (const c of list) out.push(`<channel id="${c.epg_channel_id}"><display-name>${esc(c.name)}</display-name></channel>`);
  const start = Math.floor(Date.now() / HOUR) * HOUR - 3 * HOUR;
  const lengths = [60, 30, 60, 90, 30];
  list.forEach((c, k) => {
    const shows = SHOWS[c.name] ?? OTHER_SHOWS.find(([re]) => re.test(c.name))[1];
    let t = start - (k % 3) * (HOUR / 2);
    for (let i = 0; t < start + 51 * HOUR; i++) {
      const end = t + lengths[(i + k) % 5] * 60e3;
      out.push(`<programme start="${stamp(t)}" stop="${stamp(end)}" channel="${c.epg_channel_id}"><title>${esc(shows[i % shows.length])}</title><desc>A made-up show for the TV Tender demo.</desc></programme>`);
      t = end;
    }
  });
  return out.push("</tv>"), out.join("");
}

/** Usernames say which list and how many days are left: "big365", "tv96". */
export function startProvider(port, site) {
  const small = smallList(site);
  const big = bigList(site);
  const films = ["Drama", "Comedy", "Family", "Documentary"].map((n, i) => ({ category_id: String(i + 1), category_name: `Movies: ${n}` }));
  const series = ["Mystery", "Home & Garden", "Kids"].map((n, i) => ({ category_id: String(i + 1), category_name: `Series: ${n}` }));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://provider");
    const user = u.searchParams.get("username") ?? "";
    const list = user.startsWith("big") ? big : small;
    const send = (type, body) => (res.setHeader("content-type", type), res.end(body));
    if (u.pathname === "/xmltv.php") return send("application/xml", guide(list.channels));
    if (u.pathname !== "/player_api.php") return (res.statusCode = 404), res.end();
    const answers = { get_live_categories: list.categories, get_live_streams: list.channels, get_vod_categories: films, get_series_categories: series };
    const action = u.searchParams.get("action");
    if (action) return send("application/json", JSON.stringify(answers[action] ?? []));
    const days = Number(user.replace(/\D/g, "")) || 99;
    const user_info = { auth: 1, status: "Active", exp_date: String(Math.floor(Date.now() / 1000) + days * 86400 + 3600), max_connections: "3", active_cons: "1" };
    send("application/json", JSON.stringify({ user_info, server_info: {} }));
  });
  return new Promise((ok) => server.listen(port, () => ok(server)));
}

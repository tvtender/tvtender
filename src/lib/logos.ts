// Channel logos. Every logo is a hotlinked URL: players fetch images straight from the provider,
// the tv-logo/tv-logos library on GitHub, the iptv-org database's links, or the guide feed's host.
// Nothing is downloaded, stored or served by TV Tender. Only lists are fetched, once a day: the
// library's file names (one GitHub API call) and iptv-org's channel and logo lists.
import { db } from "./db";
import { withCategory } from "./with-category";
import { iptvOrg, iptvOrgEnabled, type IptvOrgIndex } from "./iptv-org";
import { compact } from "./names";
import { matchTeamLogo } from "./team-logos";
import { USER_AGENT } from "./xtream";

const REPO = "tv-logo/tv-logos";
const BRANCH = "main";
const TREE_URL = `https://api.github.com/repos/${REPO}/git/trees/${BRANCH}?recursive=1`;
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;
const INDEX_TTL_MS = 24 * 3_600_000;

let libraryOverride: boolean | null = null;
/** Set from Admin → Settings (see src/lib/guide-settings.ts); null = the LOGO_LIBRARY env value. */
export const setLibraryOverride = (v: boolean | null) => (libraryOverride = v);
export const libraryEnabled = () => libraryOverride ?? process.env.LOGO_LIBRARY !== "off";

/**
 * The logo players get: admin override, then the team logo (team channels), then provider or free
 * logos depending on the source setting.
 */
export function playerLogo(
  c: {
    logo: string | null;
    libraryLogo: string | null;
    orgLogo: string | null;
    guideLogo: string | null;
    teamLogo: string | null;
    logoOverride: string | null;
  },
  preferFree: boolean,
): string | null {
  if (c.logoOverride) return c.logoOverride === "none" ? null : c.logoOverride;
  if (c.teamLogo) return c.teamLogo;
  const free = c.libraryLogo ?? c.orgLogo ?? c.guideLogo;
  return preferFree ? (free ?? c.logo) : (c.logo ?? free);
}

// ---------- Library index ----------

type Entry = { code: string; path: string };
type LibraryIndex = { byKey: Map<string, Entry[]>; codes: Set<string>; dirCodes: Map<string, string> };

let cached: { at: number; index: LibraryIndex } | null = null;

export { compact };

export function buildIndex(paths: string[]): LibraryIndex {
  const byKey = new Map<string, Entry[]>();
  const codes = new Set<string>();
  const dirVotes = new Map<string, Map<string, number>>();
  for (const path of paths) {
    // countries/<country>[/<group>]/<name>-<code>.png
    const m = /^countries\/([^/]+)\/(?:[^/]+\/)*([^/]+)-([a-z]{2,4})\.png$/.exec(path);
    if (!m || /obsolete/i.test(path)) continue;
    const [, dir, base, code] = m;
    const key = compact(base);
    if (!key) continue;
    codes.add(code);
    const votes = dirVotes.get(dir) ?? new Map<string, number>();
    votes.set(code, (votes.get(code) ?? 0) + 1);
    dirVotes.set(dir, votes);
    const list = byKey.get(key) ?? [];
    list.push({ code, path });
    byKey.set(key, list);
  }
  // Country folder name → its usual code ("united-states" → "us"), for categories like "CANADA".
  const dirCodes = new Map<string, string>();
  for (const [dir, votes] of dirVotes) {
    const top = [...votes].sort((a, b) => b[1] - a[1])[0];
    if (top) dirCodes.set(compact(dir), top[0]);
  }
  return { byKey, codes, dirCodes };
}

/** The library's file list, cached for a day. Null when it's switched off or GitHub can't be reached. */
export async function logoLibrary(): Promise<LibraryIndex | null> {
  if (!libraryEnabled()) return null;
  if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.index;
  try {
    const res = await fetch(TREE_URL, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { tree?: { path: string; type: string }[] };
    const paths = (data.tree ?? []).filter((t) => t.type === "blob").map((t) => t.path);
    cached = { at: Date.now(), index: buildIndex(paths) };
    return cached.index;
  } catch (err) {
    console.error(`[logos] library index failed: ${err instanceof Error ? err.message : err}`);
    return cached?.index ?? null; // keep using yesterday's list if there is one
  }
}

const rawUrl = (path: string) => RAW_BASE + path.split("/").map(encodeURIComponent).join("/");

// ---------- Matching ----------

const ALIASES: Record<string, string> = {
  usa: "us", gb: "uk", eng: "uk", ger: "de", deu: "de", can: "ca", aus: "au", ita: "it", esp: "es", spa: "es",
  fra: "fr", por: "pt", nld: "nl", hol: "nl", tur: "tr", ind: "in", bra: "br", mex: "mx", arg: "ar", pol: "pl",
  swe: "se", nor: "no", den: "dk", dnk: "dk", fin: "fi", irl: "ie", nzl: "nz", sui: "ch", che: "ch", aut: "at",
  bel: "be", gre: "gr", grc: "gr", rus: "ru", ukr: "ua", latam: "lam", latino: "lam", zaf: "za", rsa: "za",
};
// Words that look like codes but mean something else in channel and category names.
const NOT_COUNTRY = new Set(["tv", "hd", "sd", "fm", "plus", "one", "max", "kids", "news", "id", "my", "it", "in", "is", "no", "al"]);
const QUALITY = /\b(?:hd|fhd|uhd|sd|hq|4k|8k|hevc|h\.?26[45]|1080[pi]?|720p|2160p|[2-6]0\s?fps|raw|backup|vip|multi(?:-?audio)?|live)\b/gi;

type Countries = { codes: Set<string>; dirCodes?: Map<string, string> };

function codeFor(token: string, idx: Countries, strict: boolean): string | null {
  const t = token.toLowerCase();
  if (strict && NOT_COUNTRY.has(t)) return null;
  if (ALIASES[t]) return ALIASES[t];
  if (idx.codes.has(t)) return t;
  return idx.dirCodes?.get(compact(t)) ?? null;
}

/** Country prefix like "US:", "UK |", "[CA]", "USA -". Returns the code and the name without it. */
function splitPrefix(name: string, idx: Countries): { code: string | null; rest: string } {
  const m = /^\s*[[(|]?\s*([A-Za-z]{2,4})(?:-[A-Za-z]{2})?\s*[\])|]?\s*[:|\-–]\s*(.+)$/.exec(name) ?? /^\s*[[(]([A-Za-z]{2,4})[\])]\s*(.+)$/.exec(name);
  const code = m ? codeFor(m[1], idx, false) : null;
  return code && m ? { code, rest: m[2] } : { code: null, rest: name };
}

/** Library keys to try for a channel name, best first, and any country it names. */
function nameKeys(name: string, idx: Countries): { keys: string[]; code: string | null } {
  let { code, rest } = splitPrefix(name.normalize("NFKC"), idx); // NFKC: superscript ᴴᴰ → HD
  // Local affiliates: "ABC 5 (KAAL) Rochester" → the network, "ABC".
  const callSign = /^([^(]+?)\s*\d*\s*\((?:[KW][A-Z]{2,3}|[A-Z]{4})(?:-[A-Z]{2})?\)/.exec(rest);
  rest = rest.replace(/[[(][^\])]*[\])]/g, " ").replace(QUALITY, " ").trim();
  // Trailing country code: "ESPN US".
  const tail = /\s([A-Za-z]{2,3})$/.exec(rest);
  const tailCode = tail ? codeFor(tail[1], idx, true) : null;
  if (tail && tailCode && tail[1] === tail[1].toUpperCase()) {
    code ??= tailCode;
    rest = rest.slice(0, -tail[0].length);
  }
  const variants = [rest];
  // Brand or package prefixes that aren't countries: "AT&T: NOSEY", "NOW: SKY DRAMA", "RK: XPLORE".
  const brand = /^[^:|]{1,12}[:|]\s*(.+)$/.exec(rest);
  if (brand) variants.push(brand[1]);
  if (callSign) variants.push(callSign[1]);
  const keys: string[] = [];
  for (const v of variants) {
    const k = compact(v);
    if (!k) continue;
    // The library names some brands' main logo "cbs-logo-white", and shortens "junior" to "jr".
    keys.push(k, `${k}channel`, `${k}tv`, `${k}logo`, `${k}logowhite`, k.replace("junior", "jr"));
    const bare = k.replace(/(channel|tv)$/, "");
    if (bare && bare !== k) keys.push(bare);
  }
  return { keys: [...new Set(keys)], code };
}

function hintFromCategory(category: string | null, idx: Countries): string | null {
  if (!category) return null;
  for (const word of category.split(/[^A-Za-z]+/)) {
    if (word.length < 2) continue;
    // Short tokens only count in capitals ("US", "UK"); full names ("Canada") in any case.
    if (word.length <= 3 && word !== word.toUpperCase()) continue;
    const c = codeFor(word, idx, false);
    if (c) return c;
  }
  // Multi-word country names: "UNITED STATES", "New Zealand".
  const flat = compact(category);
  for (const [dir, code] of idx.dirCodes ?? []) if (dir.length >= 5 && flat.includes(dir)) return code;
  return null;
}

function pick(entries: Entry[] | undefined, code: string | null): Entry | null {
  if (!entries?.length) return null;
  const shortest = (list: Entry[]) => list.sort((a, b) => a.path.length - b.path.length)[0] ?? null;
  if (code) return shortest(entries.filter((e) => e.code === code)) ?? shortest(entries.filter((e) => e.code === "int"));
  const codes = new Set(entries.map((e) => e.code));
  if (codes.size === 1) return shortest(entries);
  return shortest(entries.filter((e) => e.code === "int"));
}

type LogoChannel = { name: string; epgChannelId: string | null; epgMatch: string | null; category: string | null };

/** Name keys to try for a channel, best first, and its country if one can be told. */
function channelKeys(c: LogoChannel, countries: Countries): { keys: string[]; code: string | null } {
  const { keys, code: nameCode } = nameKeys(c.name, countries);
  // Guide ids often look like "ESPN.us", "BBCOne.uk", "Teen.Nick.us2" or "Discovery.HD.uk".
  const gid = /^(.+)\.([a-z]{2,3})\d*$/i.exec(c.epgMatch ?? c.epgChannelId ?? "");
  const gidCode = gid ? codeFor(gid[2], countries, false) : null;
  const code = nameCode ?? gidCode ?? hintFromCategory(c.category, countries);
  if (gid) {
    const k = compact(gid[1].replace(/\./g, " ").replace(QUALITY, " "));
    if (k) keys.push(k);
  }
  return { keys, code };
}

/** Library logo URL for a channel, or null when there's no confident match. */
export function matchLibraryLogo(c: LogoChannel, idx: LibraryIndex): string | null {
  const { keys, code } = channelKeys(c, idx);
  for (const k of keys) {
    const hit = pick(idx.byKey.get(k), code);
    if (hit) return rawUrl(hit.path);
  }
  return null;
}

/**
 * iptv-org logo URL for a channel, or null. Same rules as the library: the country must match, or
 * the name must belong to one country only. Country words are read with the library's help when
 * it's loaded (it knows folder names like "united-states").
 */
export function matchOrgLogo(c: LogoChannel, org: IptvOrgIndex, lib: LibraryIndex | null): string | null {
  const countries: Countries = lib ? { codes: new Set([...lib.codes, ...org.codes]), dirCodes: lib.dirCodes } : org;
  const { keys, code } = channelKeys(c, countries);
  for (const k of keys) {
    const entries = org.byKey.get(k);
    if (!entries) continue;
    const hit = code ? (entries.find((e) => e.code === code) ?? entries.find((e) => e.code === "int")) : entries.length === 1 ? entries[0] : entries.find((e) => e.code === "int");
    const url = hit && org.logos.get(hit.id);
    if (url) return url;
  }
  return null;
}

// ---------- Refresh (called from the guide refresh) ----------

const BATCH = 1000;

/** Recomputes library and guide logos for a source's visible channels; writes only what changed. */
export async function refreshLogos(sourceId: string, visibleWhere: object) {
  const channels = await withCategory(sourceId, db.channel.findMany({
    where: visibleWhere,
    select: {
      id: true,
      name: true,
      epgChannelId: true,
      epgMatch: true,
      epgMatchFeedId: true,
      libraryLogo: true,
      orgLogo: true,
      guideLogo: true,
      teamLogo: true,
      categoryId: true,
    },
  }));

  // Guide icons for the matched channels, feed by feed.
  const icons = new Map<string, string>();
  const byFeed = new Map<string, Set<string>>();
  for (const c of channels) {
    if (!c.epgMatch || !c.epgMatchFeedId) continue;
    const s = byFeed.get(c.epgMatchFeedId) ?? new Set<string>();
    s.add(c.epgMatch);
    byFeed.set(c.epgMatchFeedId, s);
  }
  for (const [feedId, ids] of byFeed) {
    const list = [...ids];
    for (let i = 0; i < list.length; i += BATCH) {
      const rows = await db.epgChannel.findMany({
        where: { epgSourceId: feedId, xmltvId: { in: list.slice(i, i + BATCH) }, icon: { not: null } },
        select: { xmltvId: true, icon: true },
      });
      for (const r of rows) if (r.icon) icons.set(`${feedId}|${r.xmltvId}`, r.icon);
    }
  }

  const idx = await logoLibrary();
  const org = await iptvOrg();
  const changed: { id: string; lib: string | null; org: string | null; guide: string | null; team: string | null }[] = [];
  let library = 0;
  let orgCount = 0;
  let guide = 0;
  let team = 0;
  for (const c of channels) {
    const g = c.epgMatch && c.epgMatchFeedId ? (icons.get(`${c.epgMatchFeedId}|${c.epgMatch}`) ?? null) : null;
    const lc = { name: c.name, epgChannelId: c.epgChannelId, epgMatch: c.epgMatch, category: c.category?.name ?? null };
    // Without an index (its host down), keep the previous match.
    const lib = idx ? matchLibraryLogo(lc, idx) : libraryEnabled() ? c.libraryLogo : null;
    const o = org ? matchOrgLogo(lc, org, idx) : iptvOrgEnabled() ? c.orgLogo : null;
    const t = matchTeamLogo({ name: c.name, category: c.category?.name ?? null });
    if (lib) library++;
    if (o) orgCount++;
    if (g) guide++;
    if (t) team++;
    if (lib !== c.libraryLogo || o !== c.orgLogo || g !== c.guideLogo || t !== c.teamLogo) changed.push({ id: c.id, lib, org: o, guide: g, team: t });
  }
  for (let i = 0; i < changed.length; i += BATCH) {
    const b = changed.slice(i, i + BATCH);
    await db.$executeRaw`
      UPDATE "Channel" AS c SET "libraryLogo" = t.l, "orgLogo" = t.o, "guideLogo" = t.g, "teamLogo" = t.tm
      FROM unnest(${b.map((r) => r.id)}::text[], ${b.map((r) => r.lib)}::text[], ${b.map((r) => r.org)}::text[],
                  ${b.map((r) => r.guide)}::text[], ${b.map((r) => r.team)}::text[]) AS t(id, l, o, g, tm)
      WHERE c."id" = t.id AND c."sourceId" = ${sourceId}`;
  }
  return { library, org: orgCount, guide, team, changed: changed.length };
}

// What a visitor of the public demo may change. Everything not listed here is refused.
//
// Visitors share one demo, so nothing they type may be stored: what one person writes, the next would read.
// Only changes made by picking something are allowed, and every field is checked, since a request can be
// written by hand. A new action in the app is off here until someone adds it.

const ID = /^([a-z0-9]{20,30}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const oneOf = (...v) => (s) => v.includes(s);
const id = (s) => ID.test(s);
const has = (set) => (s) => set.has(s);

/** @param known names that already exist in the demo: { categories, groups, guides } (Sets) */
export function makeRules(known) {
  /** A search that is also written to the activity log: each word must be part of a category's name. */
  const search = (s) =>
    s.length <= 100 &&
    s.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean).every((t) => [...known.categories].some((c) => c.toLowerCase().includes(t)));
  const tab = (s) => /^[a-z]{0,20}$/.test(s);
  const back = oneOf("", "users", "from", "to", "home", "players");

  /** Forms: field name -> check. A field that isn't listed refuses the request. */
  const forms = {
    checkAlertsNow: {},
    setIdleAlerts: { id, on: oneOf("0", "1") },
    applyCategoryGroups: { sourceId: id, show: has(known.groups), was: has(known.groups) },
    toggleCategory: { id },
    bulkCategories: { sourceId: id, q: search, group: (s) => s === "" || known.groups.has(s), mode: oneOf("show", "hide"), scope: oneOf("matching", "others", "all") },
    setNewCategories: { sourceId: id, value: oneOf("show", "visible", "hidden", "skip") },
    movePlayerLogin: { id, sourceId: id, back },
    createSetupLink: { id, back },
    cancelSetupLink: { id, back },
    createAppCode: { id },
    cancelAppCode: { id },
    setVodEnabled: { sourceId: id, on: oneOf("0", "1") },
    setPlayerVod: { id, sourceId: id, on: oneOf("0", "1") },
    setAllPlayersVod: { sourceId: id, back },
    toggleVodCategory: { id },
    showChannel: { id },
    clearChannelGuide: { id },
    setChannelGuide: { id, value: has(known.guides) },
    testSourceAction: { id, tab },
    syncSourceAction: { id, tab },
    refreshGuideNow: { back: (s) => /^\/admin[a-z0-9/]{0,80}$/.test(s) },
  };

  const text = (s, max) => typeof s === "string" && s.length <= max && !s.startsWith("$");
  /** Called with plain values: each returns the values to pass on, or null to refuse. */
  const calls = {
    findChannels: (a) => (a.length === 3 && id(a[0]) && text(a[1], 60) && (a[2] === "" || id(a[2])) ? a : null),
    copyList: (a) => (a.length === 2 && id(a[0]) && id(a[1]) ? a : null),
    setChannelHidden: (a) => (a.length === 2 && id(a[0]) && typeof a[1] === "boolean" ? a : null),
    saveChannelList: (a) => {
      if (a.length !== 3 || !id(a[0]) || typeof a[1] !== "boolean" || !Array.isArray(a[2]) || a[2].length > 500) return null;
      const items = [];
      for (const [i, it] of a[2].entries()) {
        const key = `k${i}`;
        // A category someone named themselves keeps its place, not its name.
        if (it?.kind === "group") items.push({ kind: "group", key, name: known.categories.has(it.name) ? it.name : "My category" });
        // Only the id counts: the app looks the name up itself.
        else if (it?.kind === "channel" && typeof it.channelId === "string" && id(it.channelId)) items.push({ kind: "channel", key, channelId: it.channelId, name: "", category: null, logo: null, hidden: false });
      }
      return [a[0], a[1], items];
    },
  };

  return { forms, calls };
}

/** Changes nothing, so it doesn't bring the next reset closer. */
export const READ_ONLY = new Set(["findChannels", "copyList"]);
/** Work for the server: one at a time per kind, with a pause between. */
export const HEAVY = new Set(["testSourceAction", "syncSourceAction", "refreshGuideNow", "checkAlertsNow", "setVodEnabled"]);

const reencode = (form) => {
  const r = new Response(form);
  return { type: r.headers.get("content-type"), body: r.arrayBuffer().then((b) => Buffer.from(b)) };
};

/**
 * Checks an action's request. Returns { type, body } to pass on, built again from the checked values so the app
 * reads exactly what was checked, or null to refuse.
 */
export async function checkAction(rules, name, contentType, body) {
  if (Object.hasOwn(rules.calls, name)) {
    if (!/^text\/plain/i.test(contentType)) return null;
    let args;
    try {
      args = JSON.parse(body.toString("utf8"));
    } catch {
      return null;
    }
    const ok = Array.isArray(args) ? rules.calls[name](args) : null;
    return ok && { type: "text/plain;charset=UTF-8", body: Buffer.from(JSON.stringify(ok)) };
  }
  if (!Object.hasOwn(rules.forms, name)) return null;
  const fields = rules.forms[name];
  if (!/^multipart\/form-data/i.test(contentType)) return null;
  let sent;
  try {
    sent = await new Response(body, { headers: { "content-type": contentType } }).formData();
  } catch {
    return null;
  }
  // React sends the form as part "_1_<field>" of argument 0.
  const clean = new FormData();
  let n = 0;
  for (const [key, value] of sent) {
    if (++n > 120 || typeof value !== "string") return null;
    if (key === "0") {
      if (value !== '["$K1"]') return null;
      continue;
    }
    if (!key.startsWith("_1_")) return null;
    const field = key.slice(3);
    // React's own marker for the form's action. The header decides which action runs, so this is left out.
    if (/^\$ACTION_ID_[0-9a-f]+$/.test(field) && value === "") continue;
    if (!Object.hasOwn(fields, field) || !fields[field](value)) return null;
    clean.append(key, value);
  }
  clean.append("0", '["$K1"]');
  const out = reencode(clean);
  return { type: out.type, body: await out.body };
}

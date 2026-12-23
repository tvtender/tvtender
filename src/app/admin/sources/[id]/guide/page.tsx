import Link from "next/link";
import { Clock, Eye, EyeOff, Search } from "lucide-react";
import { SourceHeader } from "../SourceHeader";
import { notFound } from "next/navigation";
import { clearChannelGuide, setChannelGuide, setNoGuide } from "@/app/admin/guides/actions";
import { ChannelLogo } from "@/components/ChannelLogo";
import { Menu } from "@/components/Menu";
import { MessageBar } from "@/components/MessageBar";
import { requireAdmin } from "@/lib/auth";
import { categoryGroup } from "@/lib/categories";
import { db } from "@/lib/db";
import { eventGuide } from "@/lib/epg/events";
import { namedTitle } from "@/lib/epg/named";
import { eventGuideFix } from "@/lib/sports-guide";
import { channelCountry, poolEntry, suggest } from "@/lib/epg/match";
import { loadGuideSettings } from "@/lib/guide-settings";
import { feedsForSource } from "@/lib/epg/refresh";
import { WATCHED_DAYS, recentPlays } from "@/lib/epg/watched";
import { playerLogo } from "@/lib/logos";
import { visibleChannelWhere } from "@/lib/player";
import { withCategory } from "@/lib/with-category";
import { Status } from "@/components/Status";
import { timeAgo } from "@/lib/status";
import { SubmitButton } from "@/components/SubmitButton";
import { showChannel } from "./actions";
import { HideableRow, HideChannelItem } from "./HideableRow";

/** "25 min left", "1 h 10 min left". */
function minutesLeft(stop: Date, now: Date) {
  const mins = Math.max(1, Math.round((stop.getTime() - now.getTime()) / 60_000));
  if (mins < 60) return `${mins} min left`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h} h${m ? ` ${m} min` : ""} left`;
}

const PAGE = 40;
// Event slots and loop channels never have a guide; hidden from this list by default.
const NOISE = /PPV|24\s*\/\s*7|EVENT|REPLAY/i;
const HOW_LABEL: Record<string, string> = {
  manual: "set by you",
  provider: "provider id",
  name: "name",
  sibling: "same as similar channel",
  callsign: "call sign",
  station: "network, number and city",
};

type Show = "missing" | "matched" | "manual" | "all" | "hidden";

export default async function GuideMatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ show?: string; q?: string; group?: string; page?: string; noise?: string; ok?: string; n?: string; note?: string; err?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const sp = await searchParams;
  const show: Show = (["missing", "matched", "manual", "all", "hidden"] as const).find((s) => s === sp.show) ?? "missing";
  const q = (sp.q ?? "").trim().toLowerCase();
  const group = sp.group ?? "";
  const withNoise = sp.noise === "1";
  const page = Math.max(1, Number(sp.page) || 1);

  const source = await db.source.findUnique({ where: { id }, select: { id: true, name: true, guideRequestedAt: true, preferFreeLogos: true } });
  if (!source) notFound();

  const [channels, feeds, plays, hiddenChannels] = await Promise.all([
    withCategory(id, db.channel.findMany({
      where: visibleChannelWhere(id),
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        displayName: true,
        epgMatch: true,
        epgMatchFeedId: true,
        epgMatchHow: true,
        epgOverride: true,
        categoryId: true,
      },
    })),
    feedsForSource(id),
    recentPlays(id),
    // Hidden one by one, from this page. Whole categories are hidden on the Categories tab.
    db.channel.findMany({
      where: { sourceId: id, hidden: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true, name: true, category: { select: { name: true, hidden: true } } },
    }),
  ]);
  const watched = (c: { name: string; displayName: string | null }) => plays.get(c.displayName ?? c.name);
  const feedName = new Map(feeds.map((f) => [f.id, f.url ? f.name : "Provider guide"]));

  // The provider's dividers ("=====USA | NBC=====") are never listed: they aren't channels.
  const real = channels.filter((c) => c.epgMatchHow !== "separator" && (withNoise || (!NOISE.test(c.category?.name ?? "") && !NOISE.test(c.name) && !c.name.startsWith("#"))));
  const isMissing = (c: (typeof real)[number]) => !c.epgMatch && c.epgMatchHow !== "manual" && c.epgMatchHow !== "event";
  const counts = { total: real.length, matched: 0, manual: 0, missing: 0, watchedMissing: 0 };
  for (const c of real) {
    if (c.epgMatch) counts.matched++;
    if (isMissing(c)) counts.missing++;
    if (c.epgMatchHow === "manual") counts.manual++;
    // A guide made from the name stands in on TVs; it stays under No guide so a real one can be picked.
    else if (!c.epgMatch && c.epgMatchHow !== "event" && c.epgMatchHow !== "named" && watched(c)) counts.watchedMissing++;
  }
  const groups = [...new Set((show === "hidden" ? hiddenChannels : real).map((c) => categoryGroup(c.category?.name ?? "")))].sort();
  const picked = (c: { name: string; category: { name: string } | null }) =>
    (!group || categoryGroup(c.category?.name ?? "") === group) &&
    (!q || c.name.toLowerCase().includes(q) || (c.category?.name ?? "").toLowerCase().includes(q));
  const hiddenList = show === "hidden" ? hiddenChannels.filter(picked) : [];

  const filtered = real.filter((c) => {
    if (show === "hidden") return false; // listed on its own, below
    if (show === "missing" && !isMissing(c)) return false;
    if (show === "matched" && !c.epgMatch) return false;
    if (show === "manual" && c.epgMatchHow !== "manual") return false;
    return picked(c);
  });
  // On No guide, what people actually watch comes first (most plays first), then the playlist's order.
  if (show === "missing" && counts.watchedMissing) {
    filtered.sort((a, b) => (watched(b)?.plays ?? 0) - (watched(a)?.plays ?? 0));
  }
  const listed = show === "hidden" ? hiddenList.length : filtered.length;
  const pages = Math.max(1, Math.ceil(listed / PAGE));
  const rows = filtered.slice((page - 1) * PAGE, page * PAGE);
  const hiddenRows = hiddenList.slice((page - 1) * PAGE, page * PAGE);

  // Suggestions only for rows on screen that have no guide yet.
  const needSuggestions = rows.filter(isMissing);
  let suggestions = new Map<string, ReturnType<typeof suggest>>();
  await loadGuideSettings();
  // Logos, only for the channels on screen.
  const logos = new Map(
    (await db.channel.findMany({
      where: { id: { in: [...rows, ...hiddenRows].map((r) => r.id) } },
      select: { id: true, logo: true, libraryLogo: true, orgLogo: true, guideLogo: true, teamLogo: true, logoOverride: true },
    })).map((c) => [c.id, playerLogo(c, source.preferFreeLogos)]),
  );
  if (needSuggestions.length) {
    const feedChannels = await db.epgChannel.findMany({
      where: { epgSourceId: { in: feeds.map((f) => f.id) } },
      select: { epgSourceId: true, xmltvId: true, name: true },
    });
    const pool = feedChannels.map((f) => poolEntry({ feedId: f.epgSourceId, xmltvId: f.xmltvId, name: f.name }, null));
    suggestions = new Map(
      needSuggestions.map((r) => [r.id, suggest({ name: r.name, categoryName: r.category?.name ?? null }, pool)]),
    );
  }

  // What's on now for matched rows on screen: wrong matches and guides an hour out stand out.
  const now = new Date();
  const fix = await eventGuideFix(now);
  const onScreen = rows.filter((r) => r.epgMatch && r.epgMatchFeedId);
  const onNow = new Map<string, { title: string; stop: Date }>();
  if (onScreen.length) {
    const progs = await db.program.findMany({
      where: {
        OR: onScreen.map((r) => ({ epgSourceId: r.epgMatchFeedId!, epgChannelId: r.epgMatch! })),
        start: { lte: now },
        stop: { gt: now },
      },
      select: { epgSourceId: true, epgChannelId: true, title: true, stop: true },
    });
    for (const p of progs) onNow.set(`${p.epgSourceId}|${p.epgChannelId}`, p);
  }

  const link = (over: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    const merged = { show, q: sp.q, group, noise: withNoise ? "1" : undefined, page: undefined, ...over };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") p.set(k, String(v));
    return `/admin/sources/${id}/guide?${p}`;
  };
  const pct = Math.round((counts.matched / Math.max(counts.total, 1)) * 100);

  return (
    <>
      <SourceHeader id={id} tab="guide" messages={{ ok: sp.note, error: sp.err }} />
      <div className="tab-head">
        <div className="coverage-bar">
          <p>
            <strong>{counts.matched.toLocaleString("en-US")} of {counts.total.toLocaleString("en-US")}</strong> visible channels have a guide
            {!withNoise && <span className="muted"> · not counting PPV, 24/7 and events</span>}
          </p>
          <span className="stat-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
        </div>
        {source.guideRequestedAt && (
          <Status tone="info" icon={Clock} label="Update queued" title="Players get the new guide within about 15 minutes" />
        )}
        <Link href={`/admin/sources/${id}/guide/bulk`} className="button-link secondary">Match guides now…</Link>
      </div>
      {sp.ok === "bulk" && (
        <MessageBar tone="success">
          {Number(sp.n) > 0
            ? `Guide set for ${Number(sp.n).toLocaleString()} channel${Number(sp.n) === 1 ? "" : "s"}. Players get it after the next guide refresh, within a few minutes.`
            : "Nothing was chosen, so nothing changed."}
        </MessageBar>
      )}

      <div className="card list-card">
        <div className="list-bar">
          <nav className="tabs" aria-label="Show">
            {(["missing", "matched", "manual", "all", ...(hiddenChannels.length || show === "hidden" ? (["hidden"] as const) : [])] as Show[]).map((s) => (
              <Link key={s} href={link({ show: s })} className={s === show ? "active" : undefined} aria-current={s === show ? "page" : undefined}>
                {{ missing: "No guide", matched: "Matched", manual: "Set by you", all: "All", hidden: "Hidden" }[s]}{" "}
                <span className="n">
                  {{ missing: counts.missing, matched: counts.matched, manual: counts.manual, all: counts.total, hidden: hiddenChannels.length }[s].toLocaleString("en-US")}
                </span>
              </Link>
            ))}
          </nav>
          <form method="get" role="search">
            <input type="hidden" name="show" value={show} />
            {withNoise && <input type="hidden" name="noise" value="1" />}
            <select name="group" defaultValue={group} aria-label="Group">
              <option value="">All groups</option>
              {groups.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            <input name="q" type="search" defaultValue={sp.q ?? ""} placeholder="Channel or category" aria-label="Channel or category contains" />
            <button type="submit" className="secondary icon-only" aria-label="Filter"><Search size={16} aria-hidden="true" /></button>
          </form>
        </div>
        <div className="toolbar meta list-line">
          <span>
            {listed.toLocaleString("en-US")} channel{listed === 1 ? "" : "s"}
            {pages > 1 && ` · page ${page} of ${pages}`}
          </span>
          <span className="spacer" />
          {show === "hidden" ? (
            <span>TVs don&apos;t get these. A TV with its own channel list keeps the ones on it.</span>
          ) : (
            <Link href={link({ noise: withNoise ? undefined : "1" })}>
              {withNoise ? "Leave out PPV / 24/7 / events" : "Include PPV / 24/7 / events"}
            </Link>
          )}
        </div>

        {show === "missing" && counts.watchedMissing > 0 && (
          <div className="list-note">
            <MessageBar tone="warning" dismissible={false} title={`${counts.watchedMissing} watched channel${counts.watchedMissing === 1 ? " has" : "s have"} no guide`}>
              Started on this playlist&apos;s players in the last {WATCHED_DAYS} days. {counts.watchedMissing === 1 ? "It's" : "They're"} listed first.
            </MessageBar>
          </div>
        )}
        {listed > 0 && (
          <table className="dense rows guide-rows">
            <thead>
              <tr><th>Channel</th><th>{show === "hidden" ? "TVs see it" : "Guide"}</th><th>{show === "hidden" ? "" : "Set guide"}</th></tr>
            </thead>
            <tbody>
              {hiddenRows.map((c) => (
                <tr key={c.id} className="off">
                  <td>
                    <div className="channel-cell">
                      <ChannelLogo src={logos.get(c.id) ?? null} />
                      <span>
                        <span className="cell-name">{c.name}</span>
                        <span className="sub">{c.category?.name}</span>
                      </span>
                    </div>
                  </td>
                  <td>
                    <Status tone="neutral" icon={EyeOff} label="Hidden" />
                    {c.category?.hidden && <span className="sub">Its category is hidden too</span>}
                  </td>
                  <td>
                    <div className="cell-actions">
                      <form action={showChannel}>
                        <input type="hidden" name="id" value={c.id} />
                        <SubmitButton className="secondary" pendingText="">Show</SubmitButton>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
              {rows.map((c) => {
                const sugg = suggestions.get(c.id) ?? [];
                return (
                  <HideableRow key={c.id} id={c.id} name={c.name} category={c.category?.name ?? null} logo={logos.get(c.id) ?? null}>
                    <td>
                      <div className="channel-cell">
                        <ChannelLogo src={logos.get(c.id) ?? null} />
                        <span>
                          <span className="cell-name">{c.name}</span>
                          <span className="sub">{c.category?.name}</span>
                          {(() => {
                            const w = watched(c);
                            return w ? (
                              <span className={`sub watched${c.epgMatch ? "" : " warn"}`} title={`Last started ${timeAgo(w.lastAt)}`}>
                                <Eye size={12} aria-hidden="true" /> Watched {w.plays === 1 ? "once" : `${w.plays} times`} in the last {WATCHED_DAYS} days
                              </span>
                            ) : null;
                          })()}
                        </span>
                      </div>
                    </td>
                    <td>
                      {c.epgMatch ? (
                        <>
                          {(() => {
                            const p = onNow.get(`${c.epgMatchFeedId}|${c.epgMatch}`);
                            return p ? (
                              <span className="on-now" title="On now, from the stored guide">
                                Now: <strong>{p.title}</strong> · {minutesLeft(p.stop, now)}
                              </span>
                            ) : (
                              <span className="on-now muted" title="The guide has nothing for this channel right now. If it was just matched, programs load at the next guide refresh.">
                                Nothing on now in the guide
                              </span>
                            );
                          })()}
                          <span className="sub">
                            {c.epgMatch} · {feedName.get(c.epgMatchFeedId ?? "") ?? "?"} · {HOW_LABEL[c.epgMatchHow ?? ""] ?? c.epgMatchHow}
                          </span>
                        </>
                      ) : c.epgMatchHow === "manual" ? (
                        <span className="muted">
                          {c.epgOverride === "none" ? "No guide (set by you)" : <>Not in any feed: <code>{c.epgOverride}</code></>}
                        </span>
                      ) : c.epgMatchHow === "event" ? (
                        <>
                          <Status tone="info" label="Event guide" title="Built from the channel name: the event at its start time, or the channel name when there's no event" />
                          {(() => {
                            const p = eventGuide(c.name, channelCountry({ name: c.name, categoryName: c.category?.name ?? null }), now, fix)
                              .find((e) => e.start <= now && e.stop > now);
                            return p ? (
                              <span className="on-now">
                                Now: <strong>{p.title}</strong> · {minutesLeft(p.stop, now)}
                              </span>
                            ) : null;
                          })()}
                        </>
                      ) : c.epgMatchHow === "named" ? (
                        <>
                          <Status tone="info" label="Name as guide" title="No feed has this channel: TVs show its name in the guide. Pick a real guide with Set guide." />
                          <span className="on-now">Shows: <strong>{namedTitle(c.name)}</strong></span>
                        </>
                      ) : (
                        <Status tone="warning" label="No guide" />
                      )}
                    </td>
                    <td>
                      <div className="cell-actions">
                        {sugg.map((s) => (
                          <form key={`${s.feedId}|${s.xmltvId}`} action={setChannelGuide}>
                            <input type="hidden" name="id" value={c.id} />
                            <input type="hidden" name="value" value={`${s.feedId}|${s.xmltvId}`} />
                            <SubmitButton className="secondary suggestion" title={`Use ${s.xmltvId} · ${feedName.get(s.feedId)}`} pendingText="">
                              {s.name}
                            </SubmitButton>
                          </form>
                        ))}
                        <Menu label={`${isMissing(c) ? "Set" : "Change"} guide for ${c.name}`} text={isMissing(c) ? "Set guide" : "Change guide"}>
                          <form action={setChannelGuide} className="menu-field">
                            <input type="hidden" name="id" value={c.id} />
                            <label>
                              Guide id, as the feed writes it
                              <input name="value" placeholder="e.g. CNN.us" required aria-label={`Guide id for ${c.name}`} />
                            </label>
                            <SubmitButton pendingText="Saving…">Set</SubmitButton>
                          </form>
                        </Menu>
                        <Menu label={`More for ${c.name}`}>
                          {c.epgMatchHow === "manual" ? (
                            <form action={clearChannelGuide}>
                              <input type="hidden" name="id" value={c.id} />
                              <SubmitButton className="menu-item" pendingText="Saving…">Back to automatic</SubmitButton>
                            </form>
                          ) : (
                            <form action={setNoGuide}>
                              <input type="hidden" name="id" value={c.id} />
                              <SubmitButton className="menu-item" pendingText="Saving…">{c.epgMatch ? "Wrong match: no guide" : "No guide for this channel"}</SubmitButton>
                            </form>
                          )}
                          <HideChannelItem />
                        </Menu>
                      </div>
                    </td>
                  </HideableRow>
                );
              })}
            </tbody>
          </table>
        )}
        {listed === 0 && <p className="empty">Nothing here.</p>}
        {pages > 1 && (
          <div className="pager">
            {page > 1 && <Link href={link({ page: page - 1 })}>← Previous</Link>}
            {page < pages && <Link href={link({ page: page + 1 })}>Next →</Link>}
          </div>
        )}
      </div>
    </>
  );
}

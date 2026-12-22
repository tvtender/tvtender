import Link from "next/link";
import { Clock, Eye } from "lucide-react";
import { SourceHeader } from "../SourceHeader";
import { notFound } from "next/navigation";
import { clearChannelGuide, setChannelGuide, setNoGuide } from "@/app/admin/guides/actions";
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
import { visibleChannelWhere } from "@/lib/player";
import { Status } from "@/components/Status";
import { timeAgo } from "@/lib/status";
import { SubmitButton } from "@/components/SubmitButton";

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

type Show = "missing" | "matched" | "manual" | "all";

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
  const show: Show = (["missing", "matched", "manual", "all"] as const).find((s) => s === sp.show) ?? "missing";
  const q = (sp.q ?? "").trim().toLowerCase();
  const group = sp.group ?? "";
  const withNoise = sp.noise === "1";
  const page = Math.max(1, Number(sp.page) || 1);

  const source = await db.source.findUnique({ where: { id }, select: { id: true, name: true, guideRequestedAt: true } });
  if (!source) notFound();

  const [channels, feeds, plays] = await Promise.all([
    db.channel.findMany({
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
        category: { select: { name: true } },
      },
    }),
    feedsForSource(id),
    recentPlays(id),
  ]);
  const watched = (c: { name: string; displayName: string | null }) => plays.get(c.displayName ?? c.name);
  const feedName = new Map(feeds.map((f) => [f.id, f.url ? f.name : "Provider guide"]));

  // The provider's dividers ("=====USA | NBC=====") are never listed: they aren't channels.
  const real = channels.filter((c) => c.epgMatchHow !== "separator" && (withNoise || (!NOISE.test(c.category?.name ?? "") && !NOISE.test(c.name) && !c.name.startsWith("#"))));
  const counts = { total: real.length, matched: 0, manual: 0, watchedMissing: 0 };
  for (const c of real) {
    if (c.epgMatch) counts.matched++;
    if (c.epgMatchHow === "manual") counts.manual++;
    // A guide made from the name stands in on TVs; it stays under No guide so a real one can be picked.
    else if (!c.epgMatch && c.epgMatchHow !== "event" && c.epgMatchHow !== "named" && watched(c)) counts.watchedMissing++;
  }
  const groups = [...new Set(real.map((c) => categoryGroup(c.category?.name ?? "")))].sort();

  const filtered = real.filter((c) => {
    if (show === "missing" && (c.epgMatch || c.epgMatchHow === "manual" || c.epgMatchHow === "event")) return false;
    if (show === "matched" && !c.epgMatch) return false;
    if (show === "manual" && c.epgMatchHow !== "manual") return false;
    if (group && categoryGroup(c.category?.name ?? "") !== group) return false;
    if (q && !c.name.toLowerCase().includes(q) && !(c.category?.name ?? "").toLowerCase().includes(q)) return false;
    return true;
  });
  // On No guide, what people actually watch comes first (most plays first), then the playlist's order.
  if (show === "missing" && counts.watchedMissing) {
    filtered.sort((a, b) => (watched(b)?.plays ?? 0) - (watched(a)?.plays ?? 0));
  }
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const rows = filtered.slice((page - 1) * PAGE, page * PAGE);

  // Suggestions only for rows on screen that have no guide yet.
  const needSuggestions = rows.filter((r) => !r.epgMatch && r.epgMatchHow !== "manual" && r.epgMatchHow !== "event");
  let suggestions = new Map<string, ReturnType<typeof suggest>>();
  if (needSuggestions.length) {
    await loadGuideSettings();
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
      <div className="page-head">
        <span className="meta">
          <strong>{counts.matched.toLocaleString()}</strong> of {counts.total.toLocaleString()} visible channels have a guide ({pct}%)
          {!withNoise && " · not counting PPV, 24/7 and events"}
        </span>
        {source.guideRequestedAt && (
          <Status tone="info" icon={Clock} label="Update queued" title="Players get the new guide within about 15 minutes" />
        )}
        <span className="spacer" />
        <Link href={`/admin/sources/${id}/guide/bulk`} className="button-link secondary">Match guides now…</Link>
      </div>
      {sp.ok === "bulk" && (
        <MessageBar tone="success">
          {Number(sp.n) > 0
            ? `Guide set for ${Number(sp.n).toLocaleString()} channel${Number(sp.n) === 1 ? "" : "s"}. Players get it after the next guide refresh, within a few minutes.`
            : "Nothing was chosen, so nothing changed."}
        </MessageBar>
      )}

      <div className="card">
        <div className="toolbar">
          <nav className="tabs" aria-label="Show">
            {(["missing", "matched", "manual", "all"] as const).map((s) => (
              <Link key={s} href={link({ show: s })} className={s === show ? "active" : undefined} aria-current={s === show ? "page" : undefined}>
                {{ missing: "No guide", matched: "Matched", manual: "Set by you", all: "All" }[s]}
              </Link>
            ))}
          </nav>
          <span className="spacer" />
          <form method="get">
            <input type="hidden" name="show" value={show} />
            {withNoise && <input type="hidden" name="noise" value="1" />}
            <select name="group" defaultValue={group} aria-label="Group">
              <option value="">All groups</option>
              {groups.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            <input name="q" defaultValue={sp.q ?? ""} placeholder="Channel or category" aria-label="Channel or category contains" style={{ width: 180 }} />
            <button type="submit" className="secondary">Filter</button>
          </form>
        </div>
        <div className="toolbar meta">
          <span>
            {filtered.length.toLocaleString()} channel{filtered.length === 1 ? "" : "s"}
            {pages > 1 && ` · page ${page} of ${pages}`}
          </span>
          <span className="spacer" />
          <Link href={link({ noise: withNoise ? undefined : "1" })}>
            {withNoise ? "Hide PPV / 24/7 / events" : "Include PPV / 24/7 / events"}
          </Link>
        </div>

        {show === "missing" && counts.watchedMissing > 0 && (
          <div style={{ marginTop: 8 }}>
            <MessageBar tone="warning" dismissible={false} title={`${counts.watchedMissing} watched channel${counts.watchedMissing === 1 ? " has" : "s have"} no guide`}>
              Started on this playlist&apos;s players in the last {WATCHED_DAYS} days. {counts.watchedMissing === 1 ? "It's" : "They're"} listed first.
            </MessageBar>
          </div>
        )}
        <div className="table-wrap" style={{ marginTop: 8 }}>
          <table className="dense">
            <thead>
              <tr><th>Channel</th><th>Guide</th><th style={{ textAlign: "right" }}>Set guide</th></tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const sugg = suggestions.get(c.id) ?? [];
                return (
                  <tr key={c.id}>
                    <td style={{ minWidth: 180 }}>
                      {c.name}
                      <span className="sub">{c.category?.name}</span>
                      {(() => {
                        const w = watched(c);
                        return w ? (
                          <span className={`sub watched${c.epgMatch ? "" : " warn"}`} title={`Last started ${timeAgo(w.lastAt)}`}>
                            <Eye size={12} aria-hidden="true" /> Watched {w.plays === 1 ? "once" : `${w.plays} times`} in the last {WATCHED_DAYS} days
                          </span>
                        ) : null;
                      })()}
                    </td>
                    <td style={{ minWidth: 160, fontSize: 13 }}>
                      {c.epgMatch ? (
                        <>
                          <code>{c.epgMatch}</code>
                          <span className="sub">
                            {HOW_LABEL[c.epgMatchHow ?? ""] ?? c.epgMatchHow} · {feedName.get(c.epgMatchFeedId ?? "") ?? "?"}
                          </span>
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
                          <Status tone="info" label="Name as guide" title="No feed has this channel: TVs show its name in the guide. Pick a real guide on the right." />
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
                            <SubmitButton className="secondary sm" title={`Use ${s.xmltvId} · ${feedName.get(s.feedId)}`} pendingText="">
                              {s.name}
                            </SubmitButton>
                          </form>
                        ))}
                        <form action={setChannelGuide}>
                          <input type="hidden" name="id" value={c.id} />
                          <input name="value" className="sm" placeholder="guide id" aria-label={`Guide id for ${c.name}`} style={{ width: 120 }} />
                          <SubmitButton className="secondary sm" pendingText="">Set</SubmitButton>
                        </form>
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
                        </Menu>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {rows.length === 0 && <p className="empty" style={{ marginTop: 8 }}>Nothing here.</p>}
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

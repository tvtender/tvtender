// Guide coverage: how many visible channels have a guide, and where the guides come from (the
// provider's own guide or other feeds), plus channels whose guide is built from their name (events,
// 24/7). Numbers come from the last guide refresh's match log (src/lib/epg/refresh.ts). Logs from
// before 0.7 have no breakdown; then only the total shows.

export type GuideStats = { visible?: number; matched?: number; fromProvider?: number; fromPublic?: number; built?: number };

const pct = (n: number, of: number) => `${Math.round((n / Math.max(of, 1)) * 100)}%`;
const n = (x: number) => x.toLocaleString();

/** Adds up several playlists' stats (Admin → Guide's "all playlists" line). */
export function sumStats(list: GuideStats[]): GuideStats & { visible: number; matched: number } {
  const out = { visible: 0, matched: 0, fromProvider: 0, fromPublic: 0, built: 0 };
  let split = true;
  for (const s of list) {
    out.visible += s.visible ?? 0;
    out.matched += s.matched ?? 0;
    if (s.fromProvider == null) split = false;
    out.fromProvider += s.fromProvider ?? 0;
    out.fromPublic += s.fromPublic ?? 0;
    out.built += s.built ?? 0;
  }
  return split ? out : { visible: out.visible, matched: out.matched };
}

/** "7 of 9 visible channels have a guide (78%): 5 from the provider's guide, 2 from other feeds · 1 shows its name". */
/** True when there's a "where the guides come from" part to show. */
export const hasBreakdown = (s: GuideStats) => (s.fromProvider != null && (s.matched ?? 0) > 0) || !!s.built;

/** part="total" shows only "7 of 9 have a guide (78%)"; part="detail" only where they come from (null if
 *  there's nothing to break down), for layouts that put the two on separate lines. */
export function GuideCoverage({ stats, compact = false, stacked = false, part }: { stats: GuideStats & { visible: number }; compact?: boolean; stacked?: boolean; part?: "total" | "detail" }) {
  const matched = stats.matched ?? 0;
  const split = stats.fromProvider != null && matched > 0;
  if (part === "total") {
    return (
      <span className="coverage">
        <strong>{n(matched)}</strong> of {n(stats.visible)} {compact ? "" : "visible channels "}have a guide{" "}
        <span className="muted">({pct(matched, stats.visible)})</span>
      </span>
    );
  }
  if (part === "detail") {
    return (
      <span className="coverage">
        {split && `${n(stats.fromProvider!)} from the provider's guide, ${n(stats.fromPublic ?? 0)} from other feeds (${pct(stats.fromPublic ?? 0, matched)})`}
        {!!stats.built && `${split ? " · " : ""}${n(stats.built)} more show${stats.built === 1 ? "s" : ""} ${stats.built === 1 ? "its" : "their"} name or event`}
      </span>
    );
  }
  return (
    <span className="coverage">
      <strong>{n(matched)}</strong> of {n(stats.visible)} {compact ? "" : "visible channels "}have a guide{" "}
      <span className="muted">({pct(matched, stats.visible)})</span>
      {stacked && (split || !!stats.built) && <span className="coverage-detail" />}
      {split && (
        <span className="muted" title="Where the guides come from: the provider's own guide, or the other feeds (your own and the free public ones)">
          {stacked ? "" : ": "}
          {n(stats.fromProvider!)} from the provider&apos;s guide, {n(stats.fromPublic ?? 0)} from other feeds
          {` (${pct(stats.fromPublic ?? 0, matched)})`}
        </span>
      )}
      {!!stats.built && (
        <span className="muted" title="Event slots and 24/7 channels (and, if turned on in Settings, every channel without a guide) show a guide made from their name">
          {stacked && !split ? "" : " · "}
          {n(stats.built)} more show{stats.built === 1 ? "s" : ""} {stats.built === 1 ? "its" : "their"} name or event
        </span>
      )}
    </span>
  );
}

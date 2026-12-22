import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { applyGuideMatches } from "@/app/admin/guides/actions";
import { MessageBar } from "@/components/MessageBar";
import { Status } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { poolEntry, suggest } from "@/lib/epg/match";
import { feedsForSource } from "@/lib/epg/refresh";
import { recentPlays } from "@/lib/epg/watched";
import { loadGuideSettings } from "@/lib/guide-settings";
import { visibleChannelWhere } from "@/lib/player";
import { withCategory } from "@/lib/with-category";

// Match guides now: the best guide candidate for every visible channel without a guide, all on one page.
// Likely ones are chosen already; nothing changes until Apply. Applied picks count as set by the admin.

const MAX_ROWS = 300;
/** A suggestion is chosen for the admin only when it is this close and clearly the best. */
const LIKELY = 0.6;
// The same channels the matches page leaves out by default: event slots and loop channels.
const NOISE = /PPV|24\s*[/x-]\s*7|EVENT|REPLAY/i;

export default async function BulkGuideMatchPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const source = await db.source.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!source) notFound();

  const [channels, feeds, plays] = await Promise.all([
    withCategory(id, db.channel.findMany({
      // Both conditions have an OR of their own: spread into one object, the second would replace the first.
      where: { AND: [visibleChannelWhere(id), { epgMatch: null, OR: [{ epgMatchHow: null }, { epgMatchHow: { notIn: ["manual", "event", "separator"] } }] }] },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true, name: true, displayName: true, categoryId: true },
    })),
    feedsForSource(id),
    recentPlays(id),
  ]);
  const wanted = channels.filter((c) => !NOISE.test(c.name) && !NOISE.test(c.category?.name ?? "") && !c.name.startsWith("#"));
  // What people watch first, then the playlist's order.
  const plays_ = (c: { name: string; displayName: string | null }) => plays.get(c.displayName ?? c.name)?.plays ?? 0;
  wanted.sort((a, b) => plays_(b) - plays_(a));

  await loadGuideSettings(); // the admin's ignore words
  const feedChannels = await db.epgChannel.findMany({
    where: { epgSourceId: { in: feeds.map((f) => f.id) } },
    select: { epgSourceId: true, xmltvId: true, name: true },
  });
  const pool = feedChannels.map((f) => poolEntry({ feedId: f.epgSourceId, xmltvId: f.xmltvId, name: f.name }, null));
  const feedName = new Map(feeds.map((f) => [f.id, f.url ? f.name : "Provider guide"]));

  const rows = wanted.slice(0, MAX_ROWS).map((c) => {
    const sugg = suggest({ name: c.name, categoryName: c.category?.name ?? null }, pool);
    const best = sugg[0];
    const likely = !!best && best.score >= LIKELY && !(sugg[1] && sugg[1].score >= best.score);
    return { c, sugg, likely };
  });
  const withCandidates = rows.filter((r) => r.sugg.length);
  const likelyCount = rows.filter((r) => r.likely).length;

  return (
    <>
      <Link href={`/admin/sources/${id}/guide`} className="back-link"><ArrowLeft size={14} aria-hidden="true" /> Guide matches</Link>
      <div className="page-head">
        <h1>Match guides now</h1>
        <span className="meta">{source.name}</span>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        The closest guide in your feeds for each channel that has none. Likely ones are chosen for you; check the rest.
        Nothing changes until you click Apply. Applied guides count as set by you, so syncs keep them.
      </p>
      {!pool.length ? (
        <MessageBar tone="warning" dismissible={false}>No guide feed has been downloaded for this playlist yet. Refresh the guide first.</MessageBar>
      ) : !withCandidates.length ? (
        <MessageBar tone="info" dismissible={false}>
          {wanted.length ? `None of the ${wanted.length.toLocaleString()} channels without a guide has a close match in your feeds.` : "Every channel has a guide."}
        </MessageBar>
      ) : (
        <form action={applyGuideMatches} className="card">
          <input type="hidden" name="sourceId" value={id} />
          <div className="toolbar meta">
            <span>
              {withCandidates.length.toLocaleString()} channel{withCandidates.length === 1 ? "" : "s"} with a possible guide · {likelyCount.toLocaleString()} chosen for you
              {wanted.length > MAX_ROWS && ` · the first ${MAX_ROWS} of ${wanted.length.toLocaleString()} without a guide (watched first)`}
              {withCandidates.length < rows.length && ` · ${(rows.length - withCandidates.length).toLocaleString()} with no close match are not listed`}
            </span>
            <span className="spacer" />
            <SubmitButton pendingText="Applying…">Apply chosen guides</SubmitButton>
          </div>
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table className="dense">
              <thead>
                <tr><th>Channel</th><th>Guide to use</th><th /></tr>
              </thead>
              <tbody>
                {withCandidates.map(({ c, sugg, likely }) => (
                  <tr key={c.id}>
                    <td style={{ minWidth: 180 }}>
                      {c.name}
                      <span className="sub">{c.category?.name}</span>
                    </td>
                    <td className="pick-cell">
                      <select name={`pick_${c.id}`} defaultValue={likely ? `${sugg[0].feedId}|${sugg[0].xmltvId}` : ""} aria-label={`Guide for ${c.name}`} style={{ maxWidth: 420 }}>
                        <option value="">Leave as is</option>
                        {sugg.map((s) => (
                          <option key={`${s.feedId}|${s.xmltvId}`} value={`${s.feedId}|${s.xmltvId}`}>
                            {s.name} ({s.xmltvId}) · {feedName.get(s.feedId)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {likely ? (
                        <Status tone="success" label="Likely" title="Close name match and clearly the best one" />
                      ) : (
                        <Status tone="neutral" label="Check" title="Not close enough to choose for you: pick one if it's right" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
            <SubmitButton pendingText="Applying…">Apply chosen guides</SubmitButton>
          </div>
        </form>
      )}
    </>
  );
}

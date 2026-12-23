import Link from "next/link";
import { Clock, RefreshCw } from "lucide-react";
import { MessageBar } from "@/components/MessageBar";
import { Status } from "@/components/Status";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { GUIDE_PRESETS } from "@/lib/epg/presets";
import { guideStatus } from "@/lib/epg/refresh";
import { FeedTable } from "@/components/FeedTable";
import { GuideCoverage, hasBreakdown, sumStats, type GuideStats } from "@/components/GuideCoverage";
import { timeAgo } from "@/lib/status";
import { AutoRefresh } from "../sources/AutoRefresh";
import { addFeed, previewFeed, refreshGuideNow } from "./actions";
import { previewState } from "@/lib/epg/preview";
import { FeedPreviewCard } from "@/components/FeedPreview";
import { SubmitButton } from "@/components/SubmitButton";
import { duration, GuideProgress } from "@/components/GuideProgress";

export const metadata = { title: "Guide" };

export default async function GuidesPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; feed?: string }> }) {
  await requireAdmin();
  const { ok, error, feed } = await searchParams;
  const status = guideStatus();
  const preview = previewState(null);

  const [shared, sources] = await Promise.all([
    db.epgSource.findMany({ where: { sourceId: null }, orderBy: [{ priority: "asc" }, { id: "asc" }] }),
    db.source.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        guideRequestedAt: true,
        syncLogs: { where: { type: "EPG" }, orderBy: { startedAt: "desc" }, take: 1 },
      },
    }),
  ]);
  const sharedUrls = new Set(shared.map((s) => s.url));
  const presets = GUIDE_PRESETS.filter((p) => !sharedUrls.has(p.url));

  return (
    <>
      {status.running && <AutoRefresh seconds={4} />}
      <div className="page-head">
        <h1>Guide</h1>
        {!status.running && (
          <span className="muted" style={{ fontSize: "13px" }}>
            Last refresh {status.lastRunAt ? timeAgo(status.lastRunAt) : "not since the app started"}
            {status.lastRun && <> · took {duration(status.lastRun.tookMs)}</>} · every 12 hours
          </span>
        )}
        <span className="spacer" />
        <form action={refreshGuideNow}>
          <input type="hidden" name="back" value="/admin/guides" />
          <SubmitButton className="secondary" disabled={status.running} pendingText="Starting…">
            <RefreshCw size={14} aria-hidden="true" /> {status.running ? "Refreshing…" : "Refresh now"}
          </SubmitButton>
        </form>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Feeds are matched to channels by guide id, name and call sign; each player gets one guide for its own channel list.
      </p>
      {status.step && <GuideProgress step={status.step} />}
      {!status.running && status.lastRun && status.lastRunAt && Date.now() - status.lastRunAt.getTime() < 10 * 60_000 && (
        status.lastRun.failed.length ? (
          <MessageBar tone="warning">
            Guide refreshed {timeAgo(status.lastRunAt)}, but {status.lastRun.failed.length} of {status.lastRun.feeds} feeds failed:{" "}
            {status.lastRun.failed.join(", ")}. Their previous guide is kept; see Shared feeds or the playlist&apos;s page.
          </MessageBar>
        ) : (
          <MessageBar tone="success">
            Guide refreshed {timeAgo(status.lastRunAt)} in {duration(status.lastRun.tookMs)}: {status.lastRun.feeds === 1 ? "the feed is OK" : `all ${status.lastRun.feeds} feeds are OK`}. Players get it within about 15 minutes.
          </MessageBar>
        )
      )}
      {ok === "epg" && <MessageBar tone="success">Feed added. Click Refresh now to load it.</MessageBar>}
      {ok === "epgedit" && <MessageBar tone="success">Feed saved. A new time shift is applied at the next guide refresh (within a few minutes).</MessageBar>}
      {error === "epgurl" && <MessageBar tone="error">Enter a valid http(s) XMLTV URL.</MessageBar>}
      {error === "previewbusy" && <MessageBar tone="warning">Another feed preview is still running. Try again when it&apos;s done.</MessageBar>}
      {error === "previewrefreshing" && <MessageBar tone="warning">The guide is refreshing. Preview the feed when it&apos;s done.</MessageBar>}

      <h2>Matching per playlist</h2>
      {(() => {
        const ok = sources.map((s) => s.syncLogs[0]).filter((l) => l?.status === "OK").map((l) => (l!.stats ?? {}) as GuideStats).filter((s) => s.visible != null);
        if (ok.length < 2) return null;
        const all = sumStats(ok);
        return (
          <p className="coverage-total">
            All playlists: <GuideCoverage stats={all} />
          </p>
        );
      })()}
      <div className="card">
        {sources.length === 0 && <p className="empty">No playlists yet.</p>}
        {sources.map((s) => {
          const log = s.syncLogs[0];
          const stats = (log?.stats ?? {}) as GuideStats;
          return (
            <div key={s.id} className="list-row match-row">
              {log?.status === "OK" && stats.visible != null ? (
                <Status tone="success" label="Matched" iconOnly />
              ) : log?.status === "ERROR" ? (
                <Status tone="error" label="Matching failed" iconOnly />
              ) : (
                <Status tone="neutral" label="Not matched yet" iconOnly />
              )}
              <Link href={`/admin/sources/${s.id}#guide`} className="row-name">{s.name}</Link>
              {log?.status === "OK" && stats.visible != null ? (
                <span className="match-pct"><GuideCoverage stats={{ ...stats, visible: stats.visible }} compact part="total" /></span>
              ) : log?.status !== "ERROR" ? (
                <span className="match-pct muted">not matched yet</span>
              ) : null}
              {s.guideRequestedAt && <span className="match-queued"><Status tone="info" icon={Clock} label="Update queued" title="Players get the new guide within about 15 minutes" /></span>}
              <span className="spacer" />
              <Link href={`/admin/sources/${s.id}/guide`} style={{ fontSize: "13px" }}>Review matches →</Link>
              {log?.status === "OK" && stats.visible != null && hasBreakdown(stats) ? (
                <span className="match-detail"><GuideCoverage stats={{ ...stats, visible: stats.visible }} part="detail" /></span>
              ) : log?.status === "ERROR" ? (
                <span className="match-detail error">{log.message}</span>
              ) : null}
            </div>
          );
        })}
      </div>

      <h2 id="guide">Shared feeds</h2>
      <div className="card">
        <FeedTable feeds={shared} editing={feed} page="/admin/guides" />
        <form action={addFeed} className="inline">
          <input name="name" placeholder="Name (optional)" maxLength={80} aria-label="Feed name" />
          <input name="url" type="url" required placeholder="XMLTV URL (.xml or .xml.gz)" aria-label="XMLTV URL" style={{ flex: 1, minWidth: 260 }} />
          <SubmitButton className="secondary" formAction={previewFeed} pendingText="Starting…" title="See what this feed would add before adding it">Preview</SubmitButton>
          <SubmitButton className="secondary" shared pendingText="Adding…">Add feed</SubmitButton>
        </form>
        {presets.length > 0 && (
          <form action={addFeed} className="inline presets">
            <select name="preset" required aria-label="Free feed" defaultValue="" style={{ flex: 1, minWidth: 220 }}>
              <option value="" disabled>Or pick a free feed…</option>
              {presets.map((p) => (
                <option key={p.key} value={p.key}>{p.name} ({p.size})</option>
              ))}
            </select>
            <SubmitButton className="secondary" formAction={previewFeed} pendingText="Starting…" title="See what this feed would add before adding it">Preview</SubmitButton>
            <SubmitButton className="secondary" shared pendingText="Adding…">Add free feed</SubmitButton>
          </form>
        )}
        <p className="muted" style={{ margin: "6px 0 0", fontSize: "12px" }}>
          Used by every playlist after its own feeds (set on each playlist&apos;s page); earlier feeds win.
        </p>
      </div>
      {preview && <FeedPreviewCard preview={preview} />}
    </>
  );
}

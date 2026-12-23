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

const n = (x: number) => x.toLocaleString("en-US");
const percent = (s: { matched: number; visible: number }) => Math.round((s.matched / Math.max(s.visible, 1)) * 100);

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
  const all = sumStats(sources.map((s) => s.syncLogs[0]).filter((l) => l?.status === "OK").map((l) => (l!.stats ?? {}) as GuideStats).filter((s) => s.visible != null));
  const presets = GUIDE_PRESETS.filter((p) => !sharedUrls.has(p.url));

  return (
    <>
      {status.running && <AutoRefresh seconds={4} />}
      <div className="page-head">
        <div className="page-title">
          <h1>Guide</h1>
          <p>
            {status.running ? (
              "Refreshing now"
            ) : (
              <>
                {status.lastRunAt ? `Last refresh ${timeAgo(status.lastRunAt)}` : "Not refreshed since the app started"}
                {status.lastRun && <> · took {duration(status.lastRun.tookMs)}</>}
              </>
            )}{" "}
            · refreshes every 12 hours
          </p>
        </div>
        <span className="spacer" />
        <form action={refreshGuideNow}>
          <input type="hidden" name="back" value="/admin/guides" />
          <SubmitButton disabled={status.running} pendingText="Starting…">
            <RefreshCw size={14} aria-hidden="true" /> {status.running ? "Refreshing…" : "Refresh now"}
          </SubmitButton>
        </form>
      </div>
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

      {all.visible > 0 && (
        <div className="stat-tiles">
          <div className="stat-tile">
            <span className="stat-label">Channels with a guide</span>
            <span className="stat-value">{percent(all)}%</span>
            <span className="stat-note">{n(all.matched)} of {n(all.visible)} visible channels</span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">From providers</span>
            <span className="stat-value">{all.fromProvider == null ? "–" : n(all.fromProvider)}</span>
            <span className="stat-note">Matched to the provider&apos;s own guide</span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">From other feeds</span>
            <span className="stat-value">{all.fromPublic == null ? "–" : n(all.fromPublic)}</span>
            <span className="stat-note">Your own and shared feeds fill the gaps</span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">Name or event shown</span>
            <span className="stat-value">{all.built == null ? "–" : n(all.built)}</span>
            <span className="stat-note">Channels with no real guide</span>
          </div>
        </div>
      )}

      <section className="card list-card">
        <div className="list-card-head"><h2>Coverage by playlist</h2></div>
        {sources.length === 0 && <p className="empty">No playlists yet.</p>}
        {sources.map((s) => {
          const log = s.syncLogs[0];
          const raw = (log?.stats ?? {}) as GuideStats;
          const stats = log?.status === "OK" && raw.visible != null ? { ...raw, visible: raw.visible, matched: raw.matched ?? 0 } : null;
          return (
            <div key={s.id} className="home-row match-row">
              <div className="home-row-main">
                <span className="home-row-name">
                  <Link href={`/admin/sources/${s.id}#guide`} className="row-name">{s.name}</Link>
                  {s.guideRequestedAt && <Status tone="info" icon={Clock} label="Update queued" title="Players get the new guide within about 15 minutes" />}
                </span>
                {log?.status === "ERROR" ? (
                  <span className="match-detail error">Matching failed: {log.message}</span>
                ) : !stats ? (
                  <span className="match-detail muted">Not matched yet</span>
                ) : hasBreakdown(stats) ? (
                  <span className="match-detail muted"><GuideCoverage stats={stats} part="detail" /></span>
                ) : null}
              </div>
              {stats && (
                <div className="match-bar">
                  <span>{n(stats.matched)} of {n(stats.visible)} channels</span>
                  <span>{percent(stats)}%</span>
                  <span className="stat-bar" aria-hidden="true"><i style={{ width: `${percent(stats)}%` }} /></span>
                </div>
              )}
              <Link href={`/admin/sources/${s.id}/guide`} className="button-link secondary">Review matches</Link>
            </div>
          );
        })}
      </section>

      <section className="card list-card" id="guide">
        <div className="list-card-head"><h2>Shared feeds</h2></div>
        <FeedTable feeds={shared} editing={feed} page="/admin/guides" />
        <form action={addFeed} className="inline feed-add">
          <input name="name" placeholder="Name (optional)" maxLength={80} aria-label="Feed name" />
          <input name="url" type="url" required placeholder="XMLTV URL (.xml or .xml.gz)" aria-label="XMLTV URL" style={{ flex: 1, minWidth: 260 }} />
          <SubmitButton className="secondary" formAction={previewFeed} pendingText="Starting…" title="See what this feed would add before adding it">Preview</SubmitButton>
          <SubmitButton className="secondary" shared pendingText="Adding…">Add feed</SubmitButton>
        </form>
        {presets.length > 0 && (
          <form action={addFeed} className="inline feed-add">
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
        <p className="list-card-foot">
          Every playlist uses the shared feeds after its own (set on the playlist&apos;s page). Earlier feeds win. Channels are
          matched by guide id, name and call sign, and each player gets one guide for its own channel list.
        </p>
      </section>
      {preview && <FeedPreviewCard preview={preview} />}
    </>
  );
}

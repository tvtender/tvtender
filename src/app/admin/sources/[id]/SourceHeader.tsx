// The header every playlist tab shares: back link, name and status, Sync/Test buttons, the page's
// messages, and the tabs (Overview · Players · Categories · Films & series (Xtream) · Guide · Logos · Settings).
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { db } from "@/lib/db";
import { isSyncRunning } from "@/lib/sync";
import { alertSettings } from "@/lib/alerts";
import { serviceStatus } from "@/lib/status";
import { carriedNote } from "@/lib/carry-fixes";
import { tvIdsNote } from "@/lib/tv-ids";
import { MessageBar } from "@/components/MessageBar";
import { SourceStatus } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import type { GuideStats } from "@/components/GuideCoverage";
import { acceptShortList, syncSourceAction, testSourceAction } from "../actions";
import { AutoRefresh } from "../AutoRefresh";

export type SourceTab = "overview" | "players" | "categories" | "films" | "guide" | "logos" | "settings";

const ERRORS: Record<string, string> = {
  test: "Connection test failed. See the error below.",
  urls: "Enter at least one server URL.",
  confirm: "Tick the confirmation box to delete.",
  epgurl: "Enter a valid http(s) XMLTV URL.",
  previewbusy: "Another feed preview is still running. Try again when it's done.",
  previewrefreshing: "The guide is refreshing. Preview the feed when it's done.",
  epgbuiltin: "The provider's own guide can't be deleted. Disable it instead.",
  playlisturl: "Enter the playlist's full http(s) URL.",
  name: "Enter a name.",
  rename: "You can't rename that playlist.",
  move: "That playlist belongs to someone else now. Pick another one.",
  unassigned: "Give this playlist to someone first: players belong to a person.",
  hasPlayers: "Players use this playlist, so it can't change owner. Move them to another of the owner's playlists, or revoke them, first.",
  owner: "That person doesn't exist any more.",
  vodtype: "Movies and series are only available on Xtream Codes playlists.",
};
const NOTICES: Record<string, string> = {
  renamed: "Playlist renamed.",
  created: "Playlist added and login verified. The first channel sync is running.",
  createdXtream:
    "That playlist link is an Xtream Codes login, so it was added as Xtream Codes (adds the provider's guide and catch-up). The first channel sync is running.",
  saved: "Changes saved.",
  test: "Connection OK.",
  sync: "Sync started.",
  login: "Player added. Enter these details in TiviMate or IPTV Smarters.",
  assigned: "Owner saved. You can add players for them now.",
  unassigned: "The playlist is back in the unassigned pool.",
  moved: "Player moved. Its username and password are unchanged; the app picks up the new channel list when it next reloads it, and channel numbers may change.",
  movedClaimed: "Playlist given to them and the player moved to it. Its username and password are unchanged; the app picks up the new channel list when it next reloads it, and channel numbers may change.",
  epg: "Guide feed added. Click the refresh button (↻) next to the guide count to load it.",
  epgedit: "Feed saved. A new time shift is applied at the next guide refresh (within a few minutes).",
  guide: "Guide refresh started. It takes a few minutes; see progress under Guide in the menu.",
  vodOn: "Movies & series are on for this playlist. Next: show the categories you want, then turn them on for the players (steps 2 and 3 below).",
  vodAll: "Movies & series are on for every player on this playlist.",
  vodOff: "Movies & series are off for this playlist. No player sees them now.",
};

export type HeaderMessages = { error?: string; ok?: string; fixes?: string; ids?: string };

export async function SourceHeader({ id, tab, messages = {} }: { id: string; tab: SourceTab; messages?: HeaderMessages }) {
  const source = await db.source.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      type: true,
      enabled: true,
      urls: { select: { lastOkAt: true, lastError: true } },
      expiresAt: true,
      lastError: true,
      lastSyncAt: true,
      syncEveryHours: true,
      lastCheckedAt: true,
      shortListAt: true,
      shortListDetail: true,
      syncLogs: { orderBy: { startedAt: "desc" }, where: { type: "CHANNELS" }, take: 1, select: { status: true } },
      _count: { select: { categories: true, playerLogins: { where: { revokedAt: null } } } },
    },
  });
  if (!source) notFound();
  const [visibleCategories, guideLog, { expiryDays }] = await Promise.all([
    db.category.count({ where: { sourceId: id, hidden: false } }),
    db.syncLog.findFirst({ where: { sourceId: id, type: "EPG", status: "OK" }, orderBy: { startedAt: "desc" }, select: { stats: true } }),
    alertSettings(),
  ]);
  const running = isSyncRunning(id) || source.syncLogs[0]?.status === "RUNNING";
  const st = serviceStatus(source, null);
  const g = (guideLog?.stats ?? {}) as GuideStats;
  const guidePct = g.visible ? `${Math.round(((g.matched ?? 0) / g.visible) * 100)}%` : null;
  const { error, ok, fixes, ids } = messages;

  const tabs: { key: SourceTab; label: string; href: string; n?: string | null }[] = [
    { key: "overview", label: "Overview", href: `/admin/sources/${id}` },
    { key: "players", label: "Players", href: `/admin/sources/${id}/players`, n: String(source._count.playerLogins) },
    { key: "categories", label: "Categories", href: `/admin/sources/${id}/categories`, n: `${visibleCategories}/${source._count.categories}` },
    // Xtream playlists only: the films and series picker lives under this tab.
    ...(source.type === "XTREAM" ? [{ key: "films" as const, label: "Movies & series", href: `/admin/sources/${id}/vod` }] : []),
    { key: "guide", label: "Guide", href: `/admin/sources/${id}/guide`, n: guidePct },
    { key: "logos", label: "Logos", href: `/admin/sources/${id}/logos` },
    { key: "settings", label: "Settings", href: `/admin/sources/${id}/settings` },
  ];

  return (
    <>
      {running && <AutoRefresh seconds={3} />}
      <Link href="/admin/sources" className="back-link"><ArrowLeft size={14} aria-hidden="true" /> Playlists</Link>
      <div className="page-head playlist-head">
        <h1>{source.name}</h1>
        <span className="as-pill"><SourceStatus st={st} expiresAt={source.expiresAt} enabled={source.enabled} warnDays={expiryDays} /></span>
        <span className="spacer" />
        <form action={testSourceAction}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="tab" value={tab} />
          <SubmitButton className="secondary" pendingText="Testing…">Test connection</SubmitButton>
        </form>
        <form action={syncSourceAction}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="tab" value={tab} />
          <SubmitButton disabled={running} pendingText="Starting sync…">{running ? "Syncing…" : "Sync channels now"}</SubmitButton>
        </form>
      </div>
      <nav className="page-tabs" aria-label="Playlist">
        {tabs.map((t) => (
          <Link key={t.key} href={t.href} className={t.key === tab ? "active" : undefined} aria-current={t.key === tab ? "page" : undefined}>
            {t.label}
            {t.n && <span className="n">{t.n}</span>}
          </Link>
        ))}
      </nav>
      {error && ERRORS[error] && <MessageBar tone="error">{ERRORS[error]}</MessageBar>}
      {ok && NOTICES[ok] && (
        <MessageBar tone="success">
          {NOTICES[ok]}
          {carriedNote(fixes) && ` ${carriedNote(fixes)}`}
          {tvIdsNote(ids) && ` ${tvIdsNote(ids)}`}
        </MessageBar>
      )}
      {source.shortListAt && (
        <MessageBar
          tone="warning"
          title="Much shorter channel list"
          dismissible={false}
          action={
            <form action={acceptShortList}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="tab" value={tab} />
              <SubmitButton className="secondary" disabled={running} pendingText="Starting sync…">Use the new list</SubmitButton>
            </form>
          }
        >
          {source.shortListDetail} Your channels were kept, and TV Tender checks again every hour. If the change is
          real, use the new list; it&apos;s used by itself after 3 days.
        </MessageBar>
      )}
      {source.lastError && (
        <MessageBar tone="error" title="Last error" dismissible={false}>
          <span style={{ wordBreak: "break-word" }}>{source.lastError}</span>
        </MessageBar>
      )}
    </>
  );
}

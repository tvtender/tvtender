import Link from "next/link";
import { carriedNote } from "@/lib/carry-fixes";
import { Menu } from "@/components/Menu";
import { alertSettings } from "@/lib/alerts";
import { Search, StickyNote } from "lucide-react";
import { MessageBar } from "@/components/MessageBar";
import { ExpiryStatus, SourceStatus } from "@/components/Status";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { AddSourceForm } from "@/components/AddSourceForm";
import { RenameSourceForm } from "@/components/RenameSourceForm";
import { serviceStatus, timeAgo } from "@/lib/status";
import { createPlaylistSource, createSource } from "./actions";
import { userLabel } from "@/lib/users";

export const metadata = { title: "Playlists" };

const ERRORS: Record<string, string> = {
  owner: "That person doesn't exist any more.",
  urls: "Enter at least one server URL (one per line).",
  credentials: "Enter the Xtream username and password (or paste a full M3U link that includes them).",
  playlisturl: "Enter the playlist's full http(s) URL.",
  name: "Enter a name.",
  rename: "You can't rename that playlist.",
};
const NOTICES: Record<string, string> = {
  deleted: "Playlist deleted, along with its channels.",
  deletedMoved:
    "Playlist deleted, along with its channels. Its players moved to the same person's newest other playlist, so they keep the same username and password.",
  renamed: "Playlist renamed.",
};

export default async function SourcesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string; type?: string; add?: string; owner?: string; fixes?: string; group?: string; q?: string }>;
}) {
  await requireAdmin();
  const { error, ok, type, add, owner, fixes, group: filter = "", q = "" } = await searchParams;
  const [allSources, users, { expiryDays }, groups] = await Promise.all([
    db.source.findMany({
      orderBy: { createdAt: "asc" },
      include: {
        owner: { select: { email: true, name: true, groupId: true } },
        _count: { select: { channels: true, categories: true, urls: true } },
        syncLogs: { orderBy: { startedAt: "desc" }, take: 1 },
        urls: { select: { lastOkAt: true, lastError: true } },
      },
    }),
    db.user.findMany({ orderBy: [{ name: "asc" }, { email: "asc" }], select: { id: true, email: true, name: true } }),
    alertSettings(),
    db.userGroup.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  // Groups: a playlist is in its owner's group. Unassigned playlists show under every group, and have a filter of their own.
  const groupIds = new Set(groups.map((g) => g.id));
  const groupOf = (s: (typeof allSources)[number]) => (!s.owner ? "unassigned" : s.owner.groupId && groupIds.has(s.owner.groupId) ? s.owner.groupId : "none");
  const active = filter === "none" || filter === "unassigned" || groupIds.has(filter) ? filter : "";
  const find = q.trim().toLowerCase();
  const sources = allSources
    .filter((s) => !active || groupOf(s) === active || groupOf(s) === "unassigned")
    .filter((s) => !find || s.name.toLowerCase().includes(find) || (s.owner && userLabel(s.owner).toLowerCase().includes(find)));
  const tabCount = (key: string) => allSources.filter((s) => !key || groupOf(s) === key).length;
  // Unassigned playlists first (the pool), then everyone else's, oldest first.
  sources.sort((a, b) => Number(a.ownerUserId != null) - Number(b.ownerUserId != null));
  const openAdd = !!add || !!error || !!type || allSources.length === 0;
  const unassignedCount = allSources.filter((s) => s.ownerUserId == null).length;
  const filters = [
    { key: "", name: "All" },
    ...groups.map((g) => ({ key: g.id, name: g.name })),
    ...(groups.length > 0 ? [{ key: "none", name: "No group" }] : []),
    ...(unassignedCount > 0 ? [{ key: "unassigned", name: "Unassigned" }] : []),
  ];
  const showFilters = groups.length > 0 || (unassignedCount > 0 && unassignedCount < allSources.length);

  return (
    <>
      <div className="page-head playlists-head">
        <div className="page-title">
          <h1>Playlists</h1>
          <p>
            {allSources.length.toLocaleString("en-US")} playlist{allSources.length === 1 ? "" : "s"}
            {unassignedCount > 0 && ` · ${unassignedCount} unassigned`}
          </p>
        </div>
        <span className="spacer" />
        <Link href="/admin/sources/scan" className="button-link secondary">Test a list of links</Link>
        {!openAdd && <Link href="/admin/sources?add=1#add-source" className="button-link">+ Add playlist</Link>}
      </div>
      {error && ERRORS[error] && <MessageBar tone="error">{ERRORS[error]}</MessageBar>}
      {ok && NOTICES[ok] && <MessageBar tone="success">{NOTICES[ok]}{carriedNote(fixes) && ` ${carriedNote(fixes)}`}</MessageBar>}

      {openAdd && (
        <section className="card list-card" id="add-source" aria-labelledby="add-source-title">
          <div className="list-card-head">
            <h2 id="add-source-title">Add playlist</h2>
            {allSources.length > 0 && <Link href="/admin/sources">Cancel</Link>}
          </div>
          <div className="card-body" id="add-source-form">
            <AddSourceForm
              users={users}
              initialType={type === "m3u" ? "M3U" : "XTREAM"}
              initialOwner={owner}
              createXtream={createSource}
              createPlaylist={createPlaylistSource}
            />
          </div>
        </section>
      )}

      {allSources.length > 0 && (
        <div className="list-bar above">
          {showFilters && (
            <nav className="tabs" aria-label="Show">
              {filters.map((t) => (
                <Link
                  key={t.key || "all"}
                  href={t.key ? `/admin/sources?group=${t.key}` : "/admin/sources"}
                  className={active === t.key ? "active" : undefined}
                  aria-current={active === t.key ? "page" : undefined}
                >
                  {t.name} <span className="n">{tabCount(t.key)}</span>
                </Link>
              ))}
            </nav>
          )}
          <span className="spacer" />
          <form method="get" role="search">
            {active && <input type="hidden" name="group" value={active} />}
            <input name="q" type="search" defaultValue={q} placeholder="Find a playlist or person" aria-label="Find a playlist or person" />
            <button type="submit" className="secondary icon-only" aria-label="Search"><Search size={16} aria-hidden="true" /></button>
          </form>
        </div>
      )}

      {allSources.length > 0 && (
        <div className="card list-card">
          {sources.length === 0 ? (
            <p className="empty">No playlists here.</p>
          ) : (
            <table className="dense rows playlist-rows">
              <thead>
                <tr>
                  <th>Playlist</th>
                  <th>Owner</th>
                  <th>Channels</th>
                  <th>Expires</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => {
                  const last = s.syncLogs[0];
                  return (
                    <tr key={s.id}>
                      <td>
                        <span className="cell-name">
                          <Link href={`/admin/sources/${s.id}`}>{s.name}</Link>
                          {s.notes && (
                            <span className="muted" title={s.notes} style={{ display: "inline-flex" }}>
                              <StickyNote size={14} aria-label="Has notes" />
                            </span>
                          )}
                        </span>
                        <span className="sub">
                          {s.type === "M3U" ? "M3U playlist" : `Xtream · ${s._count.urls} server${s._count.urls === 1 ? "" : "s"}`}
                          {" · "}
                          {!last ? "not synced yet" : last.status === "ERROR" ? (
                            <span className="error" title={last.message ?? undefined}>last sync failed {timeAgo(last.startedAt)}</span>
                          ) : last.status === "RUNNING" ? "syncing now" : <span title={last.startedAt.toLocaleString()}>synced {timeAgo(last.startedAt)}</span>}
                        </span>
                      </td>
                      <td>{s.owner ? userLabel(s.owner) : <span className="pill">Unassigned</span>}</td>
                      <td>
                        {s._count.channels.toLocaleString("en-US")} channel{s._count.channels === 1 ? "" : "s"}
                        <span className="sub">{s._count.categories} categor{s._count.categories === 1 ? "y" : "ies"}</span>
                      </td>
                      <td className="plain-status"><ExpiryStatus expiresAt={s.expiresAt} warnDays={expiryDays} /></td>
                      <td><span className="as-pill"><SourceStatus st={serviceStatus(s, null)} expiresAt={s.expiresAt} enabled={s.enabled} warnDays={0} /></span></td>
                      <td>
                        <Menu label={`More for ${s.name}`}>
                          <Link href={`/admin/sources/${s.id}`} className="menu-item">Open</Link>
                          <Link href={`/admin/sources/${s.id}/categories`} className="menu-item">Categories</Link>
                          <Link href={`/admin/sources/${s.id}/guide`} className="menu-item">Guide matches</Link>
                          <Link href={`/admin/sources/${s.id}/logos`} className="menu-item">Channel logos</Link>
                          <div className="menu-form">
                            <RenameSourceForm id={s.id} name={s.name} back="/admin/sources" />
                          </div>
                        </Menu>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
      {unassignedCount > 0 && (
        <p className="hint">Unassigned playlists sync as usual. Set up their categories and guide first, then pick one for a TV on <Link href="/admin/users">People</Link>.</p>
      )}
    </>
  );
}

import Link from "next/link";
import { carriedNote } from "@/lib/carry-fixes";
import { Menu } from "@/components/Menu";
import { alertSettings } from "@/lib/alerts";
import { StickyNote } from "lucide-react";
import { MessageBar } from "@/components/MessageBar";
import { ExpiryStatus, SourceStatus, Status } from "@/components/Status";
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
  searchParams: Promise<{ error?: string; ok?: string; type?: string; add?: string; owner?: string; fixes?: string; group?: string }>;
}) {
  await requireAdmin();
  const { error, ok, type, add, owner, fixes, group: filter = "" } = await searchParams;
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
  // Groups: a playlist is in its owner's group. Unassigned playlists show under every filter.
  const groupIds = new Set(groups.map((g) => g.id));
  const groupOf = (s: (typeof allSources)[number]) => (!s.owner ? "unassigned" : s.owner.groupId && groupIds.has(s.owner.groupId) ? s.owner.groupId : "none");
  const active = filter === "none" || groupIds.has(filter) ? filter : "";
  const sources = active ? allSources.filter((s) => groupOf(s) === active || groupOf(s) === "unassigned") : allSources;
  const tabCount = (key: string) => allSources.filter((s) => !key || groupOf(s) === key).length;
  // Unassigned playlists first (the pool), then everyone else's, oldest first.
  sources.sort((a, b) => Number(a.ownerUserId != null) - Number(b.ownerUserId != null));
  const openAdd = !!add || !!error || !!type || allSources.length === 0;
  const unassignedCount = sources.filter((s) => s.ownerUserId == null).length;

  return (
    <>
      <div className="page-head">
        <h1>Playlists</h1>
        {unassignedCount > 0 && (
          <span className="meta" title="Unassigned playlists sync as usual, so you can set up categories and guide first, then pick one for a person's player on People.">
            {unassignedCount} unassigned right now
          </span>
        )}
        {groups.length > 0 && (
          <nav className="tabs" aria-label="Show a group">
            {[{ key: "", name: "All" }, ...groups.map((g) => ({ key: g.id, name: g.name })), { key: "none", name: "No group" }].map((t) => (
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
        <Link href="/admin/sources/scan" style={{ fontSize: 13 }}>Test a list of links</Link>
        <Link href="/admin/sources?add=1#add-source" className="button-link">+ Add playlist</Link>
      </div>
      {error && ERRORS[error] && <MessageBar tone="error">{ERRORS[error]}</MessageBar>}
      {ok && NOTICES[ok] && <MessageBar tone="success">{NOTICES[ok]}{carriedNote(fixes) && ` ${carriedNote(fixes)}`}</MessageBar>}

      <div className="card">
        {sources.length === 0 ? (
          <p className="empty">{allSources.length ? "No playlists in this group." : "No playlists yet. Add one below."}</p>
        ) : (
          <div className="table-wrap">
            <table className="dense">
              <thead>
                <tr>
                  <th>Playlist</th>
                  <th>Owner</th>
                  <th>Channels</th>
                  <th>Expires</th>
                  <th>Last sync</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => {
                  const last = s.syncLogs[0];
                  const st = serviceStatus(s, null);
                  return (
                    <tr key={s.id}>
                      <td style={{ minWidth: 200 }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <SourceStatus st={st} expiresAt={s.expiresAt} enabled={s.enabled} warnDays={expiryDays} iconOnly />
                          <Link href={`/admin/sources/${s.id}`} className="row-name">{s.name}</Link>
                          {s.notes && (
                            <span className="muted" title={s.notes} style={{ display: "inline-flex" }}>
                              <StickyNote size={14} aria-label="Has notes" />
                            </span>
                          )}
                        </span>
                        <span className="sub" style={{ paddingLeft: 22 }}>
                          {s.type === "M3U" ? "M3U playlist" : `Xtream · ${s._count.urls} server URL${s._count.urls === 1 ? "" : "s"}`}
                          {` · checked ${st.checkedAt ? timeAgo(st.checkedAt) : "never"}`}
                        </span>
                      </td>
                      <td>{s.owner ? userLabel(s.owner) : <span className="badge">unassigned</span>}</td>
                      <td>
                        {s._count.channels.toLocaleString()}
                        <span className="m-label"> channels</span>
                        <span className="sub">{s._count.categories} categor{s._count.categories === 1 ? "y" : "ies"}</span>
                      </td>
                      <td><ExpiryStatus expiresAt={s.expiresAt} warnDays={expiryDays} /></td>
                      <td>
                        {last ? (
                          <>
                            <Status tone={last.status === "ERROR" ? "error" : last.status === "RUNNING" ? "info" : "success"} label={last.status === "OK" ? "OK" : last.status.toLowerCase()} />
                            <span className="sub" title={last.startedAt.toLocaleString()}>{timeAgo(last.startedAt)}</span>
                          </>
                        ) : (
                          <span className="muted">never</span>
                        )}
                      </td>
                      <td style={{ textAlign: "right" }}>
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
          </div>
        )}
      </div>

      <details className="fold" open={openAdd}>
        <summary><h2 id="add-source">Add playlist</h2></summary>
        <div className="card" id="add-source-form">
        <AddSourceForm
          users={users}
          initialType={type === "m3u" ? "M3U" : "XTREAM"}
          initialOwner={owner}
          createXtream={createSource}
          createPlaylist={createPlaylistSource}
          />
        </div>
      </details>
    </>
  );
}

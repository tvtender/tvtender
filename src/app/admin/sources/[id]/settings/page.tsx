// Playlist → Settings: name, login or URL, sync interval, notes, enabled, and deleting the playlist.
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { countFixes } from "@/lib/carry-fixes";
import { decryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { describePlaylistUrl } from "@/lib/m3u";
import { SYNC_EVERY } from "@/lib/sync-interval";
import { SubmitButton } from "@/components/SubmitButton";
import { deleteSource, updateSource } from "../../actions";
import { SourceHeader } from "../SourceHeader";

export default async function SourceSettings({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string; fixes?: string; ids?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const { error, ok, fixes, ids } = await searchParams;

  const source = await db.source.findUnique({
    where: { id },
    include: { urls: { orderBy: { priority: "asc" } }, playerLogins: { select: { id: true } } },
  });
  if (!source) notFound();
  // The owner's other playlists (and their players), and the unassigned pool.
  const otherSources = !source.ownerUserId ? [] : await db.source.findMany({
    where: { ownerUserId: source.ownerUserId, id: { not: id } },
    orderBy: [{ enabled: "desc" }, { createdAt: "desc" }], // same order deleteSource picks from
    select: { id: true, name: true, playerLogins: { where: { revokedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, username: true } } },
  });
  const ownFixes = source.playerLogins.length > 0 ? await countFixes(id) : { epg: 0, other: 0 };
  const isM3u = source.type === "M3U";
  let playlistShown: string | null = null;
  if (isM3u && source.playlistUrlEnc) {
    try {
      playlistShown = describePlaylistUrl(decryptSecret(source.playlistUrlEnc));
    } catch {
      playlistShown = "(can't decrypt: APP_SECRET changed?)";
    }
  }

  return (
    <>
      <SourceHeader id={id} tab="settings" messages={{ error, ok, fixes, ids }} />
      <section className="card list-card">
        <div className="list-card-head"><h2>Details</h2></div>
        <form action={updateSource}>
          <input type="hidden" name="id" value={id} />
          <div className="card-body settings-fields">
            <div className="edit-grid">
              <label>
                Name
                <input name="name" defaultValue={source.name} maxLength={80} required />
              </label>
              {isM3u ? (
                <label>
                  Streams at once (shown to players)
                  <input name="maxConnections" type="number" min={1} max={99} defaultValue={source.maxConnections ?? ""} />
                </label>
              ) : (
                <>
                  <label>
                    Username
                    <input name="username" defaultValue={source.username} autoComplete="off" />
                  </label>
                  <label>
                    New password (blank keeps the current one)
                    <input name="password" type="password" autoComplete="new-password" />
                  </label>
                </>
              )}
              <label>
                Sync channels every
                <select name="syncEveryHours" defaultValue={source.syncEveryHours}>
                  {SYNC_EVERY.map((o) => (
                    <option key={o.hours} value={o.hours}>{o.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="edit-grid pair">
              {isM3u ? (
                <label>
                  New playlist URL (blank keeps the current one)
                  <input name="url" type="url" placeholder={playlistShown ?? ""} />
                </label>
              ) : (
                <label>
                  Server URLs (one per line, best first)
                  <textarea name="urls" rows={4} defaultValue={source.urls.map((u) => u.url).join("\n")} required />
                </label>
              )}
              <label>
                Notes (only admins see them)
                <textarea name="notes" rows={isM3u ? 2 : 4} maxLength={2000} defaultValue={source.notes ?? ""} style={{ fontFamily: "inherit", fontSize: "inherit" }} />
              </label>
            </div>
          </div>
          <div className="home-row">
            <label className="switch-row">
              <input type="checkbox" className="switch" role="switch" name="enabled" defaultChecked={source.enabled} />
              <span className="home-row-main">
                <span className="home-row-name">Enabled</span>
                <span className="muted">Included in scheduled syncs</span>
              </span>
            </label>
            <SubmitButton pendingText="Saving…">Save</SubmitButton>
          </div>
        </form>
      </section>

      <section className="card list-card danger-card">
        <form action={deleteSource} className="home-row danger-zone">
          <input type="hidden" name="id" value={id} />
          <div className="home-row-main">
            <span className="home-row-name">Delete this playlist</span>
            <label className="check-line">
              <input type="checkbox" name="confirm" required /> Yes, with all its channels and guide data
            </label>
          {source.playerLogins.length > 0 &&
            (otherSources.length > 0 ? (
              <span className="muted">
                Its players move to {otherSources[0].name}, keeping their logins
                {ownFixes.epg || ownFixes.other ? `, and your ${ownFixes.epg ? (ownFixes.other ? "EPG fixes and other changes" : "EPG fixes") : "channel changes"} go with them` : ""}.
              </span>
            ) : (
              <span className="warn-text">
                Its players are deleted too
                {ownFixes.epg || ownFixes.other
                  ? `, and your ${[ownFixes.epg ? `${ownFixes.epg} EPG fix${ownFixes.epg === 1 ? "" : "es"}` : "", ownFixes.other ? `${ownFixes.other} other change${ownFixes.other === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")} ${ownFixes.epg + ownFixes.other === 1 ? "is" : "are"} lost`
                  : ""}
                . Add the new playlist first, then delete this one.
              </span>
            ))}
          </div>
          <SubmitButton className="danger" pendingText="Deleting…">Delete playlist</SubmitButton>
        </form>
      </section>
    </>
  );
}

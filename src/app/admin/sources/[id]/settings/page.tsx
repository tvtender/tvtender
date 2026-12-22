// Playlist → Settings: name, login or URL, notes, enabled, and deleting the playlist.
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { countFixes } from "@/lib/carry-fixes";
import { decryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { describePlaylistUrl } from "@/lib/m3u";
import { RenameSourceForm } from "@/components/RenameSourceForm";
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
      <div className="card">
        <RenameSourceForm id={id} name={source.name} back={`/admin/sources/${id}/settings`} />
        <form action={updateSource} className="edit-grid">
          <input type="hidden" name="id" value={id} />
          {isM3u ? (
            <>
              <label className="wide">
                New playlist URL (leave blank to keep the current one)
                <input name="url" type="url" placeholder={playlistShown ?? ""} />
              </label>
              <label>
                Max simultaneous streams (shown to players)
                <input name="maxConnections" type="number" min={1} max={99} defaultValue={source.maxConnections ?? ""} style={{ width: 120 }} />
              </label>
            </>
          ) : (
            <>
              <label className="tall">
                Server URLs (one per line, best first)
                <textarea name="urls" rows={4} defaultValue={source.urls.map((u) => u.url).join("\n")} required />
              </label>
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
          <label className="wide">
            Notes (only admins see them)
            <textarea name="notes" rows={2} maxLength={2000} defaultValue={source.notes ?? ""} style={{ fontFamily: "inherit", fontSize: "inherit" }} />
          </label>
          <div className="wide row-form" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input type="checkbox" className="switch" role="switch" name="enabled" defaultChecked={source.enabled} /> Enabled (included in scheduled syncs)
            </label>
            <SubmitButton pendingText="Saving…">Save</SubmitButton>
          </div>
        </form>

        <form action={deleteSource} className="inline danger-zone" style={{ alignItems: "center" }}>
          <input type="hidden" name="id" value={id} />
          <label style={{ display: "flex", alignItems: "center", gap: "6px", margin: 0 }}>
            <input type="checkbox" name="confirm" required /> Delete this playlist and all its channels and guide data
          </label>
          <SubmitButton className="danger" pendingText="Deleting…">Delete playlist</SubmitButton>
          {source.playerLogins.length > 0 &&
            (otherSources.length > 0 ? (
              <span className="muted" style={{ fontSize: "12px" }}>
                Its players move to {otherSources[0].name}, keeping their logins
                {ownFixes.epg || ownFixes.other ? `, and your ${ownFixes.epg ? (ownFixes.other ? "EPG fixes and other changes" : "EPG fixes") : "channel changes"} go with them` : ""}.
              </span>
            ) : (
              <span className="warn-text" style={{ fontSize: "12px" }}>
                Its players are deleted too
                {ownFixes.epg || ownFixes.other
                  ? `, and your ${[ownFixes.epg ? `${ownFixes.epg} EPG fix${ownFixes.epg === 1 ? "" : "es"}` : "", ownFixes.other ? `${ownFixes.other} other change${ownFixes.other === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")} ${ownFixes.epg + ownFixes.other === 1 ? "is" : "are"} lost`
                  : ""}
                . Add the new playlist first, then delete this one.
              </span>
            ))}
        </form>
      </div>
    </>
  );
}

import { LoaderCircle } from "lucide-react";
import { addFeed, dismissFeedPreview } from "@/app/admin/guides/actions";
import { AutoRefresh } from "@/app/admin/sources/AutoRefresh";
import type { FeedPreview } from "@/lib/epg/preview";
import { MessageBar } from "./MessageBar";
import { SubmitButton } from "./SubmitButton";
import { duration } from "./GuideProgress";

const n = (x: number) => x.toLocaleString();

function size(bytes: number) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(bytes >= 10 * 1048576 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function listings(until: Date | null) {
  if (!until) return "no listings ahead";
  const days = Math.floor((until.getTime() - Date.now()) / 86_400_000);
  return days < 1 ? "listings for less than a day" : `listings for ${days} day${days === 1 ? "" : "s"}`;
}

/** Guide feed preview (#23) on Admin → EPG and a playlist's page: what adding the feed would change. */
export function FeedPreviewCard({ preview: p }: { preview: FeedPreview }) {
  const sourceId = p.sourceId ?? "";
  const added = p.playlists.reduce((a, r) => a + r.added, 0);
  const moved = p.playlists.reduce((a, r) => a + r.moved, 0);
  const backup = p.playlists.reduce((a, r) => a + r.backup, 0);
  const shared = p.sourceId == null;

  return (
    <section className="card feed-preview" id="preview" aria-live="polite" aria-label="Guide feed preview">
      {p.status === "running" && <AutoRefresh seconds={3} />}
      <div className="list-row" style={{ paddingTop: 0 }}>
        {p.status === "running" && <LoaderCircle size={16} className="spin" aria-hidden="true" />}
        <span className="badge info">Preview</span>
        <strong>{p.name}</strong>
        <span className="muted feed-url" title={p.url}>{p.url}</span>
        <span className="spacer" />
        {p.status !== "running" && (
          <span className="preview-actions">
            {p.status === "done" && (
              <form action={addFeed}>
                <input type="hidden" name="sourceId" value={sourceId} />
                <input type="hidden" name="url" value={p.url} />
                <input type="hidden" name="name" value={p.name} />
                <SubmitButton pendingText="Adding…">Add this feed</SubmitButton>
              </form>
            )}
            <form action={dismissFeedPreview}>
              <input type="hidden" name="sourceId" value={sourceId} />
              <SubmitButton className="secondary" pendingText="">{p.status === "done" ? "Cancel" : "Close"}</SubmitButton>
            </form>
          </span>
        )}
      </div>

      {p.status === "running" && (
        <p className="muted" style={{ margin: "4px 0 0" }}>
          {p.step} ({duration(Date.now() - p.startedAt)}). Big feeds take a minute or two.
        </p>
      )}

      {p.status === "error" && (
        <MessageBar tone="error" dismissible={false}>
          Couldn&apos;t preview this feed: {p.error}. Check the URL opens in a browser and is an XMLTV file (.xml or .xml.gz).
        </MessageBar>
      )}

      {p.status === "done" && p.channels === 0 && (
        <MessageBar tone="warning" dismissible={false}>
          The feed downloaded ({size(p.bytes)}) but has no channels with programmes ahead, so it would add nothing.
        </MessageBar>
      )}

      {p.status === "done" && p.channels > 0 && (
        <>
          <div className="statstrip preview-stats">
            <div className="stat">
              <div className="value">{n(added)}</div>
              <div className="label">{added === 1 ? "channel would" : "channels would"} get a guide</div>
            </div>
            <div className="stat">
              <div className="value">{n(backup)}</div>
              <div className="label">{backup === 1 ? "already has" : "already have"} a guide (this feed would be a backup)</div>
            </div>
            {moved > 0 && (
              <div className="stat">
                <div className="value">{n(moved)}</div>
                <div className="label">would get {moved === 1 ? "its" : "their"} guide from this feed instead</div>
              </div>
            )}
            <div className="stat">
              <div className="value">{n(p.channels)}</div>
              <div className="label">{p.channels === 1 ? "channel" : "channels"} in the feed · {size(p.bytes)} · {listings(p.until)}</div>
            </div>
          </div>

          {added === 0 && moved === 0 && (
            <MessageBar tone="info" dismissible={false}>
              No channel would get a new guide from this feed. {backup > 0 ? "It only has channels that already have one." : "None of its channels match the channels on your TVs."}
            </MessageBar>
          )}

          {shared && p.playlists.length > 0 && (
            <table className="dense">
              <thead>
                <tr><th>Playlist</th><th>Get a guide</th><th>Already have one</th>{moved > 0 && <th>Switch to this feed</th>}<th>Channels on TVs</th></tr>
              </thead>
              <tbody>
                {p.playlists.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>{n(r.added)}<span className="m-label"> get a guide</span></td>
                    <td>{n(r.backup)}<span className="m-label"> already have one</span></td>
                    {moved > 0 && <td>{n(r.moved)}<span className="m-label"> switch to this feed</span></td>}
                    <td className="muted">{n(r.visible)}<span className="m-label"> on TVs</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {p.samples.length > 0 && (
            <>
              <h3 className="preview-h3">Examples</h3>
              <table className="dense">
                <thead>
                  <tr><th>Channel</th><th>Matched to</th><th>On now</th></tr>
                </thead>
                <tbody>
                  {p.samples.map((s, i) => (
                    <tr key={i}>
                      <td>{s.channel}{shared && <span className="sub">{s.playlist}</span>}</td>
                      <td><span className="m-label">Matched to </span>{s.feedChannel}</td>
                      <td><span className="m-label">On now: </span>{s.onNow ?? <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <p className="muted" style={{ margin: "8px 0 0", fontSize: "12px" }}>
            Matched like a real guide refresh, {shared ? "with this feed last in line" : "after this playlist's other feeds and before the shared ones"}. Nothing is saved until you click Add this feed.
          </p>
        </>
      )}
    </section>
  );
}

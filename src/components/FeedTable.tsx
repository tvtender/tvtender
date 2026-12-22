import Link from "next/link";
import { deleteFeed, editFeed, moveFeedUp, toggleFeed } from "@/app/admin/guides/actions";
import { Menu } from "@/components/Menu";
import { Status } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import { hideLogin } from "@/lib/hide-login";

export type FeedRowData = {
  id: string;
  name: string;
  url: string | null;
  enabled: boolean;
  lastSyncAt: Date | null;
  lastError: string | null;
  channelCount: number;
  programCount: number;
  dataUntil: Date | null;
  shiftMinutes: number;
};

const LOW_MS = 6 * 3_600_000; // same threshold as the feed alert (src/lib/alerts.ts)
const until = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

function ago(d: Date | null) {
  if (!d) return "never";
  const m = Math.round((Date.now() - d.getTime()) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** "+1 h", "−30 min", "+5 h 30 min". */
export function shiftLabel(min: number) {
  const a = Math.abs(min);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `${min < 0 ? "−" : "+"}${h ? `${h} h` : ""}${h && m ? " " : ""}${m ? `${m} min` : ""}`;
}

// −12 h to +12 h in 15-minute steps (the server action allows the same range).
const SHIFTS = Array.from({ length: 97 }, (_, i) => (i - 48) * 15);

/** Guide feeds in priority order, one row each, with health and a ⋯ menu. Used for shared and per-source feeds. */
export function FeedTable({ feeds, editing, page }: { feeds: FeedRowData[]; editing?: string; page: string }) {
  if (!feeds.length) return <p className="empty">No feeds yet.</p>;
  return (
    <div className="feed-list">
      {feeds.map((e, i) => (
        <div key={e.id}>
        <div className={`list-row feed-row${e.enabled ? "" : " off"}`}>
          {!e.enabled ? (
            <Status tone="neutral" label="Disabled" iconOnly />
          ) : e.lastError ? (
            <Status tone="error" label="Last download failed" iconOnly />
          ) : e.lastSyncAt ? (
            <Status tone="success" label="Working" iconOnly />
          ) : (
            <Status tone="neutral" label="Not downloaded yet" iconOnly />
          )}
          <span className="feed-name">
            <strong>{e.url ? e.name : "Provider guide"}</strong>
            <span className="muted feed-url" title={e.url ? hideLogin(e.url) : undefined}>{e.url ? hideLogin(e.url) : "xmltv.php"}</span>
            {e.lastError && <span className="error feed-url" title={e.lastError}>{e.lastError}</span>}
          </span>
          <span className="spacer" />
          <span className="muted feed-stats">
            {e.channelCount.toLocaleString()} channels · {e.programCount.toLocaleString()} programs · {ago(e.lastSyncAt)}
            {e.shiftMinutes !== 0 && <> · <span title="Program times are moved by this much">times {shiftLabel(e.shiftMinutes)}</span></>}
            {e.enabled && e.dataUntil && (() => {
              const left = e.dataUntil.getTime() - Date.now();
              const cls = left <= 0 ? "error" : left < LOW_MS ? "warn-text" : undefined;
              return (
                <>
                  {" · "}
                  <span className={cls} title="How far ahead this feed's guide data reaches">
                    {left <= 0 ? "guide data ran out" : `guide until ${until(e.dataUntil)}`}
                  </span>
                </>
              );
            })()}
          </span>
          <Menu label={`More actions for ${e.url ? e.name : "the provider guide"}`}>
            <Link href={`${page}?feed=${e.id}#guide`} className="menu-item">
              {e.url ? "Edit name and times" : "Edit times"}
            </Link>
            {i > 0 && (
              <form action={moveFeedUp}>
                <input type="hidden" name="id" value={e.id} />
                <SubmitButton className="menu-item" title="Earlier feeds win when several have the same channel" pendingText="Saving…">
                  Move up
                </SubmitButton>
              </form>
            )}
            <form action={toggleFeed}>
              <input type="hidden" name="id" value={e.id} />
              <SubmitButton className="menu-item" pendingText="Saving…">{e.enabled ? "Disable" : "Enable"}</SubmitButton>
            </form>
            {e.url && (
              <form action={deleteFeed}>
                <input type="hidden" name="id" value={e.id} />
                <SubmitButton className="menu-item danger" pendingText="Deleting…">Delete</SubmitButton>
              </form>
            )}
          </Menu>
        </div>
        {editing === e.id && (
          <form action={editFeed} className="inline feed-edit">
            <input type="hidden" name="id" value={e.id} />
            {e.url && (
              <label>
                Name <input name="name" defaultValue={e.name} maxLength={80} required />
              </label>
            )}
            <label title="For a feed whose programs start too early or too late: they all move by this much">
              Move times by{" "}
              <select name="shiftMinutes" defaultValue={String(e.shiftMinutes)}>
                {SHIFTS.map((m) => (
                  <option key={m} value={m}>{m === 0 ? "0 (as the feed says)" : shiftLabel(m)}</option>
                ))}
              </select>
            </label>
            <SubmitButton pendingText="Saving…">Save</SubmitButton>
            <Link href={`${page}#guide`} className="cancel-link">Cancel</Link>
          </form>
        )}
        </div>
      ))}
    </div>
  );
}

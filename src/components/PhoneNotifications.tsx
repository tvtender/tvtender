import { CircleCheck } from "lucide-react";
import { newNotifyTopic, saveNotifySettings, sendTestNotification } from "@/app/admin/settings/notify-actions";
import { CopyCode } from "@/components/CopyButton";
import { MessageBar } from "@/components/MessageBar";
import { SubmitButton } from "@/components/SubmitButton";
import { DEFAULT_SERVER, notifySettings } from "@/lib/notify";
import { timeAgo } from "@/lib/status";

/** Settings → Phone notifications: alerts through the ntfy app. */
export async function PhoneNotifications({ tested }: { tested: boolean }) {
  const n = await notifySettings();
  const host = new URL(n.server).host;
  const own = n.server !== DEFAULT_SERVER;
  return (
    <div className="card list-card">
      <div className="list-card-head">
        <div>
          <h2>Phone notifications</h2>
          <p className="meta">New alerts on your phone, the moment they open</p>
        </div>
      </div>
      {n.enabled && n.topic && (
        <>
          <ol className="notify-steps">
            <li>
              <span className="fs-n" aria-hidden="true">1</span>
              <div>
                Install <strong>ntfy</strong> on your phone:{" "}
                <a href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noreferrer">Android</a> ·{" "}
                <a href="https://apps.apple.com/us/app/ntfy/id1625396347" target="_blank" rel="noreferrer">iPhone</a>
              </div>
            </li>
            <li>
              <span className="fs-n" aria-hidden="true">2</span>
              <div>
                In ntfy, tap <strong>+</strong> and enter this topic{own && <> (with the server <code>{n.server}</code>)</>}. It&apos;s
                private to you: anyone who has it can read your notifications.
                <div className="notify-topic">
                  <CopyCode label="Topic" value={n.topic} />
                  <a href={`ntfy://${host}/${n.topic}?display=TV%20Tender${n.server.startsWith("http:") ? "&secure=false" : ""}`}>Open in ntfy (on an Android phone)</a>
                  <form action={newNotifyTopic}>
                    <SubmitButton className="link" pendingText="…">New topic</SubmitButton>
                  </form>
                </div>
              </div>
            </li>
            <li>
              <span className="fs-n" aria-hidden="true">3</span>
              <div>
                Check that it works.
                <div className="notify-topic">
                  <form action={sendTestNotification}>
                    <SubmitButton pendingText="Sending…">Send a test</SubmitButton>
                  </form>
                  {tested && !n.lastError && (
                    <span className="status success"><CircleCheck size={16} aria-hidden="true" /> Sent. Didn&apos;t arrive? Check the topic on your phone.</span>
                  )}
                </div>
              </div>
            </li>
          </ol>
          {n.lastError && (
            <div className="card-note">
              <MessageBar tone="error" title="The last notification wasn’t sent." dismissible={false}>{n.lastError}.</MessageBar>
            </div>
          )}
        </>
      )}
      <form action={saveNotifySettings} className="settings-form">
        <label className="setting-row">
          <span>
            Send alerts to my phone
            <span className="sub">
              Through the free app ntfy; no account needed. Messages go through {own ? host : "ntfy.sh, which keeps them for 12 hours"}.
              {n.enabled && n.lastSentAt && ` Last sent ${timeAgo(n.lastSentAt)}.`}
            </span>
          </span>
          <input type="checkbox" className="switch" role="switch" name="enabled" defaultChecked={n.enabled} aria-label="Send alerts to my phone" />
        </label>
        <label className="setting-row">
          <span>
            Include names and details
            <span className="sub">
              On: “Mom&apos;s Living room TV can&apos;t play ESPN”, and tapping opens TV Tender. Off: “A TV has a problem playing. Open TV
              Tender for details.”
            </span>
          </span>
          <input type="checkbox" className="switch" role="switch" name="details" defaultChecked={n.details} aria-label="Include names and details" />
        </label>
        <label className="setting-row">
          <span>Also tell me when it&apos;s fixed</span>
          <input type="checkbox" className="switch" role="switch" name="resolved" defaultChecked={n.resolved} aria-label="Also tell me when it's fixed" />
        </label>
        <details open={own} className="own-ntfy">
          <summary>Use your own ntfy server</summary>
          <div className="edit-grid">
            <label>
              Server
              <input name="server" type="url" defaultValue={n.server} placeholder={DEFAULT_SERVER} />
            </label>
            <label>
              Access token (if it needs one)
              <input name="token" type="password" autoComplete="off" placeholder={n.token ? "saved: leave empty to keep it" : "tk_…"} />
            </label>
          </div>
        </details>
        <div className="setting-row end">
          <SubmitButton pendingText="Saving…">Save</SubmitButton>
        </div>
      </form>
    </div>
  );
}

import Link from "next/link";
import { Circle, CircleArrowUp, CircleCheck, Download } from "lucide-react";
import { readStatus, setupLabel } from "@/lib/network";
import { AlertRules } from "@/components/AlertRules";
import { MessageBar } from "@/components/MessageBar";
import { PhoneNotifications } from "@/components/PhoneNotifications";
import { SettingsSections } from "@/components/SettingsSections";
import { SubmitButton } from "@/components/SubmitButton";
import { alertSettings } from "@/lib/alerts";
import { requireAdmin } from "@/lib/auth";
import { backupStatus } from "@/lib/backups";
import { db } from "@/lib/db";
import { matchedName } from "@/lib/epg/match";
import { guideStatus } from "@/lib/epg/refresh";
import { envGuideDays, envLogoLibrary, GUIDE_DAYS_RANGE, loadGuideSettings } from "@/lib/guide-settings";
import { playerHttpUrl } from "@/lib/player";
import { timeAgo } from "@/lib/status";
import { appVersion } from "@/lib/version";
import { createGroup, deleteGroup, renameGroup } from "../users/group-actions";
import { isWindowsInstall, UPDATE_COMMAND, updateState, windowsSetupUrl } from "@/lib/updates";
import { tvAppsOn } from "@/lib/tv-apps";
import { checkUpdatesNow, saveAutoCheck, saveGuideSettings, saveTvApps } from "./actions";

export const metadata = { title: "Settings" };

// Each message with the section it's about, which is the one to show after a save.
const NOTICES: Record<string, [string, "success" | "info", string]> = {
  guide: ["Guide settings saved. Every playlist is matched again within a minute or two; check Guide matches afterwards.", "success", "guide"],
  guideSame: ["No change to the guide settings.", "info", "guide"],
  alerts: ["Alert settings saved and checked.", "success", "alerts"],
  groupAdded: ["Group added. Pick it in the Group dropdown on each person's card (People).", "success", "groups"],
  groupRenamed: ["Group renamed.", "success", "groups"],
  groupDeleted: ["Group deleted. Its people are now in No group.", "success", "groups"],
  checked: ["Checked for updates.", "info", "updates"],
  autoOn: ["Monthly update check turned on, and checked just now.", "success", "updates"],
  autoOff: ["Monthly update check turned off. Nothing is sent to GitHub unless you click Check for updates.", "success", "updates"],
  updatesSame: ["No change to the update setting.", "info", "updates"],
  appsOn: ["TV Tender apps turned on. Create a setup code from a player's details on People.", "success", "apps"],
  appsOff: ["TV Tender apps turned off. Unused setup codes no longer work; TVs already set up keep working.", "success", "apps"],
  ntfy: ["Phone notifications saved.", "success", "phone"],
  ntfyOn: ["Phone notifications are on. Follow the three steps below to get them on your phone.", "success", "phone"],
  ntfyOff: ["Phone notifications are off.", "success", "phone"],
  ntfyTopic: ["New topic. Enter it in ntfy on your phone; the old one gets nothing any more.", "success", "phone"],
  appsSame: ["No change to the TV Tender apps setting.", "info", "apps"],
};
const ERRORS: Record<string, [string, string]> = {
  days: ["Enter the days of guide to keep (1 to 14).", "guide"],
  groupName: ["Enter a group name.", "groups"],
  ntfyServer: ["Enter the ntfy server's full address, like https://ntfy.example.com.", "phone"],
  ntfyRate: ["That's a lot of tests. Wait a few minutes.", "phone"],
  groupExists: ["There's already a group with that name.", "groups"],
};
const channels = (n: number) => `${n.toLocaleString("en-US")} channel${n === 1 ? "" : "s"}`;

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  await requireAdmin();
  const { ok, error } = await searchParams;
  const [guide, alerts, groups, publicUrl, upd, net, tvApps, backup] = await Promise.all([
    loadGuideSettings(),
    alertSettings(),
    db.userGroup.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { users: true } } } }),
    Promise.resolve(process.env.PUBLIC_URL?.replace(/\/+$/, "") || null),
    updateState(),
    readStatus(),
    tvAppsOn(),
    backupStatus(),
  ]);

  // Ignore words: how many channel names contain each (as text), with one example and how it now reads.
  const ignore = guide.ignoreWords;
  const counts = ignore.length
    ? await db.$queryRaw<{ word: string; count: bigint; example: string | null }[]>`
        SELECT w.word, count(c.id) AS count, min(c.name) AS example
        FROM unnest(${ignore.map((w) => w.replace(/[\\%_]/g, "\\$&"))}::text[], ${ignore}::text[]) AS w(pattern, word)
        LEFT JOIN "Channel" c ON c.name ILIKE '%' || w.pattern || '%'
        GROUP BY w.word`.catch((err) => (console.error("[ignore words]", err), [])) // counts are a nicety: never break the page
    : [];
  const byWord = new Map(counts.map((r) => [r.word, r]));
  const ignoreRows = ignore.map((word) => ({ word, count: Number(byWord.get(word)?.count ?? 0), example: byWord.get(word)?.example ?? null }));

  const status = guideStatus();
  const ver = appVersion();
  const notice = ok ? NOTICES[ok] : undefined;
  const failed = error ? ERRORS[error] : undefined;

  const guideCard = (
    <form action={saveGuideSettings} className="card list-card settings-form">
      <div className="list-card-head"><h2>Guide</h2></div>
      <label className="setting-row">
        <span>
          Days of guide kept
          <span className="sub">
            {GUIDE_DAYS_RANGE[0]} to {GUIDE_DAYS_RANGE[1]}. More days means a bigger guide for players to download.
            {guide.guideDaysFromEnv && ` Default ${envGuideDays()} (server env file).`}
          </span>
        </span>
        <span className="num-unit">
          <input type="number" name="guideDays" min={GUIDE_DAYS_RANGE[0]} max={GUIDE_DAYS_RANGE[1]} required defaultValue={guide.guideDays} />
          days
        </span>
      </label>
      <label className="setting-row">
        <span>
          Fallback logos from the tv-logos library
          <span className="sub">
            For channels with no logo from the playlist or a guide feed. Off stops new library matches.
            {guide.logoLibraryFromEnv && ` Default ${envLogoLibrary() ? "on" : "off"} (server env file).`}
          </span>
        </span>
        <input type="checkbox" className="switch" role="switch" name="logoLibrary" defaultChecked={guide.logoLibrary} aria-label="Fallback logos from the tv-logos library" />
      </label>
      <label className="setting-row">
        <span>
          Channel name as the guide when there is none
          <span className="sub">
            Channels no guide feed has show their own name all day instead of &quot;No information&quot;. 24/7 channels always get this.
          </span>
        </span>
        <input type="checkbox" className="switch" role="switch" name="namedGuides" defaultChecked={guide.namedGuides} aria-label="Channel name as the guide when there is none" />
      </label>
      <details className="ignore-words">
        <summary className="setting-row">
          <span>
            Ignore words
            <span className="sub">Words in channel names that aren&apos;t part of the name. Matching skips them.</span>
          </span>
          {ignoreRows.length > 0 && (
            <span className="pills">
              {ignoreRows.slice(0, 4).map((r) => (
                <span key={r.word} className="pill">{r.word} · {channels(r.count)}</span>
              ))}
              {ignoreRows.length > 4 && <span className="pill">{ignoreRows.length - 4} more</span>}
            </span>
          )}
          <span className="as-button">{ignoreRows.length ? "Edit words" : "Add words"}</span>
        </summary>
        <div className="ignore-edit">
          <p className="muted">
            Like a provider&apos;s tags (BACKUP, MULTI AUDIO, ★). HD, FHD, UHD, 4K, VIP, RAW, 60FPS, EAST and LIVE are already
            skipped. Words are removed only as whole words, so “backup” leaves “Backups” alone; symbols are removed wherever they
            appear.
          </p>
          <textarea
            name="words"
            rows={Math.min(8, Math.max(3, ignore.length + 1))}
            defaultValue={ignore.join("\n")}
            placeholder={"One per line, e.g.\nBACKUP\nMULTI AUDIO\n★"}
            aria-label="Ignore words, one per line"
          />
          {ignoreRows.length > 0 && (
            <table className="dense">
              <thead>
                <tr>
                  <th>Ignore word</th>
                  <th>Channel names with it (all playlists)</th>
                  <th>For example</th>
                </tr>
              </thead>
              <tbody>
                {ignoreRows.map((r) => (
                  <tr key={r.word}>
                    <td>{r.word}</td>
                    <td>{r.count.toLocaleString()}<span className="m-label"> channel{r.count === 1 ? "" : "s"}</span></td>
                    <td>
                      {r.example ? (
                        <>
                          {r.example}
                          <span className="sub">matched as “{matchedName(r.example)}”</span>
                        </>
                      ) : (
                        <span className="muted">not in any channel name</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </details>
      <div className="setting-row">
        <span className="muted">Saving a change matches every playlist again, which takes a minute or two.</span>
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
      </div>
    </form>
  );

  const groupsCard = (
    <div className="card list-card">
      <div className="list-card-head">
        <div>
          <h2>Groups</h2>
          <p className="meta">Sort people into groups such as Family or Friends to filter People and Playlists. Pick each person&apos;s group on People.</p>
        </div>
      </div>
      {groups.map((g) => (
        <div key={g.id} className="home-row group-row">
          <form action={renameGroup} className="row-form">
            <input type="hidden" name="id" value={g.id} />
            <input name="name" defaultValue={g.name} required maxLength={40} aria-label={`Name of group ${g.name}`} />
            <SubmitButton className="secondary" pendingText="Saving…">Rename</SubmitButton>
          </form>
          <span className="muted">{g._count.users} {g._count.users === 1 ? "person" : "people"}</span>
          <form action={deleteGroup}>
            <input type="hidden" name="id" value={g.id} />
            <SubmitButton className="danger" title="Its people move to No group; nothing else changes" pendingText="Deleting…">Delete</SubmitButton>
          </form>
        </div>
      ))}
      <form action={createGroup} className="home-row group-add">
        <input name="name" required maxLength={40} placeholder="New group, e.g. Family" aria-label="New group name" />
        <SubmitButton className="secondary" pendingText="Adding…">+ Add group</SubmitButton>
      </form>
    </div>
  );

  const networkCard = (
    <div className="card list-card">
      <div className="list-card-head"><h2>Network</h2></div>
      {isWindowsInstall() ? (
        // The Windows installer sets up the home network only; Settings → Network's helper is part of the Docker install.
        <div className="setting-row">
          <span>
            This home network
            {process.env.PUBLIC_URL && <> · TVs use {process.env.PUBLIC_URL}</>}
            <span className="sub">
              For TVs in other homes, use Tailscale or a Cloudflare Tunnel:{" "}
              <a href="https://github.com/tvtender/tvtender/blob/main/docs/windows.md#tvs-in-other-homes" target="_blank" rel="noreferrer">the guide</a>.
            </span>
          </span>
        </div>
      ) : (
        <div className="setting-row">
          <span>
            {net?.setup ? setupLabel(net.setup) : "How TVs and you reach this server"}
            {net?.pending && <span className="pill warning" style={{ marginLeft: 8 }}>Change under way</span>}
            {!net && <span className="sub">To change it here, run the installer again: it adds the small helper that makes the change.</span>}
          </span>
          <Link href="/admin/settings/network" className="button-link secondary">{net ? "Change…" : "Details"}</Link>
        </div>
      )}
    </div>
  );

  const appsCard = (
    <form action={saveTvApps} className="card list-card settings-form">
      <div className="list-card-head"><h2>TV Tender apps</h2></div>
      <label className="setting-row">
        <span>
          Use TV Tender apps
          <span className="sub">
            On: a player&apos;s details on People get a <strong>Create setup code</strong> button, and TV Tender Player can find
            this server on your home network. Off: no setup codes, and any unused ones stop working. TVs already set up keep
            working, and so do TiviMate, Smarters and other players.
          </span>
        </span>
        <input type="checkbox" className="switch" role="switch" name="tvApps" defaultChecked={tvApps} aria-label="Use TV Tender apps" />
      </label>
      <div className="setting-row end">
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
      </div>
    </form>
  );

  const updatesCard = (
    <div className="card list-card">
      <div className="list-card-head"><h2>Updates</h2></div>
      <div className="setting-row wraps">
        <div className="update-status">
          {upd.available ? (
            <CircleArrowUp className="tone-info" size={18} aria-hidden />
          ) : upd.latest ? (
            <CircleCheck className="tone-success" size={18} aria-hidden />
          ) : (
            <Circle className="tone-neutral" size={18} aria-hidden />
          )}
          <span>
            {upd.available ? (
              <>
                TV Tender {upd.latest} is available. This server runs {upd.current}.
                {upd.latestUrl && <> <a href={upd.latestUrl} target="_blank" rel="noreferrer">What&apos;s new</a></>}
              </>
            ) : upd.latest ? (
              <>Up to date: {upd.current} is the newest release.</>
            ) : (
              "Not checked yet"
            )}
            <span className="sub">
              {upd.checkedAt ? <>Last checked {timeAgo(upd.checkedAt)}.</> : "Asks GitHub for the newest release. Nothing is installed automatically."}
            </span>
            {upd.error && <span className="sub tone-warning">The last check didn&apos;t work: {upd.error}.</span>}
          </span>
        </div>
        <form action={checkUpdatesNow}>
          <SubmitButton className="secondary" pendingText="Checking…">Check for updates</SubmitButton>
        </form>
      </div>
      {upd.available && upd.latest && isWindowsInstall() ? (
        <div className="setting-row stacked">
          <span className="sub">
            To update, download the new installer and run it on this PC. It keeps your settings and data, and TV Tender is back
            in about a minute:
          </span>
          <div>
            <a className="button-link" href={windowsSetupUrl(upd.latest)}>
              <Download size={16} aria-hidden /> Download TV Tender {upd.latest} for Windows
            </a>
          </div>
        </div>
      ) : upd.available && (
        <label className="setting-row stacked">
          <span className="sub">To update, run the installer again in the server&apos;s TV Tender folder. It keeps your settings and data:</span>
          <input readOnly value={UPDATE_COMMAND} className="code-input" aria-label="Update command" />
        </label>
      )}
      <form action={saveAutoCheck} className="settings-form">
        <label className="setting-row">
          <span>
            Check automatically once a month
            <span className="sub">
              Off: GitHub is only asked when you click Check for updates. Either way, Home shows a note when a newer version is known.
            </span>
          </span>
          <input type="checkbox" className="switch" role="switch" name="autoCheck" defaultChecked={upd.autoCheck} aria-label="Check automatically once a month" />
        </label>
        <div className="setting-row end">
          <SubmitButton pendingText="Saving…">Save</SubmitButton>
        </div>
      </form>
    </div>
  );

  const aboutCard = (
    <div className="card list-card">
      <div className="list-card-head">
        <div>
          <h2>About this server</h2>
          <p className="meta">Read-only. These come from the server&apos;s env file; values saved in Settings win over its defaults.</p>
        </div>
      </div>
      <table className="dense about-table">
        <tbody>
          <tr>
            <th>Version</th>
            <td>
              TV Tender {ver.version}
              {ver.release ? "" : " (development build)"}
              {ver.commit && <span className="muted"> · build {ver.commit}</span>}
              {ver.notesUrl && <> · <a href={ver.notesUrl} target="_blank" rel="noreferrer">What&apos;s new</a></>}
            </td>
          </tr>
          <tr><th>Address</th><td>{publicUrl ?? <span className="muted">not set (PUBLIC_URL)</span>}</td></tr>
          <tr>
            <th>Plain-http address for TV apps</th>
            <td>{playerHttpUrl() ?? <span className="muted">not set (PLAYER_HTTP_URL)</span>}</td>
          </tr>
          <tr><th>Channel sync</th><td>every 12 hours, or as set on a playlist&apos;s Settings tab</td></tr>
          <tr><th>Account check</th><td>every hour</td></tr>
          <tr>
            <th>Guide refresh</th>
            <td>
              every 12 hours · {status.running ? "running now" : `last ${status.lastRunAt ? timeAgo(status.lastRunAt) : "not since the app started"}`}
            </td>
          </tr>
          <tr>
            <th>Last backup</th>
            <td>
              {backup?.okAt ? `${timeAgo(backup.okAt)} · ${backup.size}` : <span className="muted">none yet</span>}
              {backup?.failedAt && <span className="warn-text"> · the last try failed {timeAgo(backup.failedAt)}</span>}
            </td>
          </tr>
          <tr><th>Alerts</th><td>checked every 15 minutes</td></tr>
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <h1>Settings</h1>
          <p>Changes apply to this whole server</p>
        </div>
      </div>
      {notice && <MessageBar tone={notice[1]}>{notice[0]}</MessageBar>}
      {failed && <MessageBar tone="error">{failed[0]}</MessageBar>}
      <SettingsSections
        open={failed?.[1] ?? notice?.[2] ?? (ok === "ntfyTest" ? "phone" : undefined)}
        sections={[
          { id: "guide", label: "Guide", content: guideCard },
          { id: "alerts", label: "Alerts", content: <AlertRules cfg={alerts} /> },
          { id: "phone", label: "Phone", content: <PhoneNotifications tested={ok === "ntfyTest"} /> },
          { id: "groups", label: "Groups", content: groupsCard },
          { id: "network", label: "Network", content: networkCard },
          { id: "apps", label: "Apps", content: appsCard },
          { id: "updates", label: "Updates", content: updatesCard },
          { id: "about", label: "About", content: aboutCard },
        ]}
      />
    </>
  );
}

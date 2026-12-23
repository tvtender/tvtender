import Link from "next/link";
import { CalendarDays, CirclePause, Clock, ListVideo, Tv, Users } from "lucide-react";
import { Dot, Status } from "@/components/Status";
import { requireAdmin } from "@/lib/auth";

export const metadata = { title: "How to" };

const ol = { margin: 0, paddingLeft: "1.3rem", display: "grid", gap: "6px" } as const;

function Task({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="task">
      <summary>{title}</summary>
      <div className="task-body">{children}</div>
    </details>
  );
}

export default async function HelpPage() {
  await requireAdmin();
  return (
    <>
      <div className="page-head">
        <h1>How to</h1>
        <span className="meta">Get someone watching, and keep them watching without touching their TV</span>
      </div>

      <div className="card help-three">
        <div>
          <h3 className="help-h3"><Users size={16} aria-hidden="true" /> People</h3>
          <p>
            Who watches, e.g. Mom. Most never use this website: add them as <strong>Watches TV only</strong> and you do
            everything for them.
          </p>
        </div>
        <div>
          <h3 className="help-h3"><ListVideo size={16} aria-hidden="true" /> Playlists</h3>
          <p>
            A provider subscription (Xtream Codes login or M3U link): channels, guide, expiry date. It can sit{" "}
            <strong>unassigned</strong> until you give it to someone.
          </p>
        </div>
        <div>
          <h3 className="help-h3"><Tv size={16} aria-hidden="true" /> Players</h3>
          <p>
            One login per TV app, made here. The TV only knows this login, so you can change the playlist behind it
            without touching the TV.
          </p>
        </div>
      </div>
      <p className="hint">A person owns playlists; each of their TVs gets a player, which uses one of their playlists.</p>

      <h2>Getting someone watching</h2>
      <div className="card">
        <ol style={ol}>
          <li>
            <strong>Add the playlist.</strong> On <Link href="/admin/sources">Playlists</Link>, click{" "}
            <em>+ Add playlist</em>: choose Xtream Codes and enter the server, username and password, or paste the
            provider&apos;s M3U link (a <code>get.php?username=…&amp;password=…</code> link is fine). Leave{" "}
            <em>Belongs to</em> as &quot;Nobody yet&quot; if you haven&apos;t decided. The login is tested and the channels
            load in a minute or two. Several links to try? <Link href="/admin/sources/scan">Test a list of links</Link> first.
          </li>
          <li>
            <strong>Trim the channels</strong> (recommended). On the playlist&apos;s page, click <em>Choose</em> under{" "}
            <em>Visible</em>, tick the countries they watch and click <em>Apply</em>: 50,000 channels become a few hundred,
            much easier with a remote.
          </li>
          <li>
            <strong>Add the person.</strong> On <Link href="/admin/users">People</Link>, click <em>+ Add a person</em> and
            type a name next to <em>Watches TV only</em>.
          </li>
          <li>
            <strong>Add a player for each TV.</strong> In their card, click <em>+ New player</em> next to{" "}
            <em>Players</em>, type a name like &quot;Living room&quot;, pick the playlist and click <em>Add player</em>. A playlist picked from{" "}
            <em>Unassigned</em> becomes theirs. The server, username and password show right away.
          </li>
          <li>
            <strong>Set up the TV app</strong> (below). When it connects, the person&apos;s dot turns green on Home.
          </li>
        </ol>
      </div>

      <h2>Setting up the TV app</h2>
      <div className="card">
        <ol style={ol}>
          <li>
            Install <strong>TiviMate</strong> (Android TV, Fire TV, Google TV) or <strong>IPTV Smarters</strong> (most other
            devices).
          </li>
          <li>
            Choose <strong>Xtream Codes</strong> (Smarters: &quot;Login with Xtream Codes API&quot;).
          </li>
          <li>
            Enter the <strong>server</strong>, <strong>username</strong> and <strong>password</strong> shown under the
            player on People (the arrow at the end of its row opens them). They&apos;re lowercase letters and numbers, easy
            to type with a remote.
          </li>
          <li>Channels and the guide load. You shouldn&apos;t need to touch this TV again.</li>
        </ol>
        <p className="hint">
          Not at the TV yourself? Under the same details, click <em>Create setup link</em>: whoever is there scans the code or
          opens the link on a phone and gets these steps with everything to type in. It stops working once the TV
          connects, or after 7 days. Apps without an Xtream option can use the M3U and EPG links.
        </p>
      </div>

      <h2>Everyday tasks</h2>
      <div className="card tasks">
        <Task title="Switch someone to a different provider or playlist">
          <ol style={ol}>
            <li>Add the new playlist if it isn&apos;t here yet (it can stay unassigned).</li>
            <li>
              Pick it in each player&apos;s playlist dropdown in their card. It saves straight away, and a playlist picked
              from <em>Unassigned</em> becomes theirs. Your EPG fixes, logo choices and hidden channels and categories come
              along, matched by channel name. Switch before you delete the old playlist.
            </li>
            <li>
              The TV keeps its login and shows the new channels the next time the app reloads its list: usually when it
              starts, or use the app&apos;s &quot;update playlist&quot; option to do it now.
            </li>
          </ol>
        </Task>
        <Task title="Add another TV for the same person">
          <p>
            In their card, click <em>+ New player</em>, give it a new name and pick its playlist. Give each TV its own player, so you
            can see and revoke them separately. People warns when a playlist has more players than the provider allows
            streams at once.
          </p>
        </Task>
        <Task title="A TV that's only used now and then (spare or holiday home)">
          <p>
            In the player&apos;s <em>⋯</em> menu, turn <em>Idle alerts</em> off, so it doesn&apos;t raise &quot;hasn&apos;t
            connected&quot; alerts.
          </p>
        </Task>
        <Task title="Something's not working">
          <ol style={ol}>
            <li>
              Check <Link href="/admin">Home</Link> and <Link href="/admin/alerts">Alerts</Link> (a red dot on Alerts means
              something is open). A red icon next to a playlist means the provider isn&apos;t answering or the subscription
              ended.
            </li>
            <li>
              On the playlist&apos;s page, click <em>Test connection</em>. A login error usually means the subscription
              expired or the provider changed it; a timeout usually means the provider is down (wait, or add a backup
              server address under <em>Edit</em>).
            </li>
            <li>If one player is red but its playlist is fine, that TV is probably off, unplugged or offline.</li>
          </ol>
        </Task>
        <Task title="A subscription is renewed or about to expire">
          <p>
            Xtream playlists pick up the new expiry date by themselves (checked hourly). Playlists turn amber, and you get
            an alert, a set number of days before the end: change it under <Link href="/admin/alerts">Alerts</Link>.
            New login details from the provider go under <em>Edit</em> on the playlist&apos;s page; the players don&apos;t
            change.
          </p>
        </Task>
        <Task title="A TV was lost, sold or given away">
          <p>
            In the player&apos;s <em>⋯</em> menu, click <em>Revoke</em>. That login stops working immediately; other TVs
            are unaffected.
          </p>
        </Task>
        <Task title="Give a playlist to someone else">
          <p>
            A playlist can change owner while no players use it: <em>Unassign</em> it from the <em>⋯</em> menu in the
            current owner&apos;s card (it goes back to the pool), then pick it for one of the new person&apos;s players.
          </p>
        </Task>
        <Task title="Hide adult or other unwanted channels">
          <p>
            On the playlist&apos;s <em>Categories</em> page (<em>Choose</em> on its page), type keywords such as{" "}
            <code>ADULT, XXX</code> under <em>Fine-tune by keyword</em>, click <em>Search</em>, then{" "}
            <em>Hide matching</em>. Then click <em>Hide them</em> next to &quot;New categories start visible&quot;, so categories the provider adds later
            stay hidden too.
          </p>
          <p>
            For a single channel, open the playlist&apos;s <em>Guide</em> tab, find it under <em>All</em> and choose{" "}
            <em>Hide channel</em> in its <em>⋯</em> menu.
          </p>
        </Task>
        <Task title="The guide (EPG) is missing for some channels">
          <p>
            On <Link href="/admin/guides">Guide</Link>, add a free feed for their country, click <em>Refresh now</em>, then
            open the playlist&apos;s <em>Guide</em> tab to see which channels still have no guide and set them by hand.
          </p>
        </Task>
        <Task title="A channel has no logo or the wrong one">
          <p>
            On the playlist&apos;s page, open the <em>Logos</em> tab. Click another logo to use it, or paste an image link
            and click <em>Set</em>. Logos are only linked, never stored on this server.
          </p>
        </Task>
        <Task title="Remove someone">
          <p>
            To pause them, open <em>Account</em> in their card and click <em>Disable</em>: their players stop working until
            you <em>Enable</em> them. To remove them for good, use <em>Delete person</em> in the same place: their players
            are deleted and their playlists go back to the unassigned pool, with categories and guide kept.
          </p>
        </Task>
        <Task title="Let someone use this website themselves">
          <p>
            In their card, open <em>Account</em> and <em>Allow website login</em> with an email and password. They then see
            their players and how their subscription is doing.
          </p>
        </Task>
      </div>

      <h2>Good to know</h2>
      <div className="card">
        <ul style={{ ...ol, listStyle: "disc" }}>
          <li>Video never passes through this server: each TV streams straight from the provider.</li>
          <li>
            The provider&apos;s &quot;streams at once&quot; limit counts every TV on that playlist, so two TVs on a one-stream
            subscription can&apos;t watch at the same time.
          </li>
          <li>Channel lists and the guide refresh every 12 hours; Xtream logins and expiry dates are checked hourly.</li>
          <li>Hidden categories disappear from every player on that playlist.</li>
        </ul>
        <div className="help-legend">
          <span><Status tone="success" label="Working" /></span>
          <span><Status tone="warning" icon={Clock} label="Expires soon" /></span>
          <span><Status tone="error" label="Problem or expired" /></span>
          <span><Status tone="neutral" icon={CirclePause} label="Paused" /></span>
          <span><Status tone="neutral" icon={CalendarDays} label="Expiry date" /></span>
          <span><Dot tone="success" label="green" /> player online</span>
          <span><Dot tone="warning" label="amber" /> players, none online</span>
          <span><Dot tone="error" label="red" /> needs attention</span>
          <span><Dot tone="neutral" hollow label="hollow" /> never connected</span>
        </div>
      </div>
    </>
  );
}

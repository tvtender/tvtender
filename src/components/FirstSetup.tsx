import Link from "next/link";
import { CircleCheck } from "lucide-react";
import { AutoRefresh } from "@/app/admin/sources/AutoRefresh";
import { createPlayerLogin } from "@/app/admin/sources/player-actions";
import { addFirstPerson, skipSetupStep } from "@/app/admin/setup-actions";
import { SetupLink } from "@/components/SetupLink";
import { SubmitButton } from "@/components/SubmitButton";
import type { firstSetup } from "@/lib/first-setup";
import { possessive, userLabel } from "@/lib/users";

type State = NonNullable<Awaited<ReturnType<typeof firstSetup>>>;

const n = (v: number) => v.toLocaleString("en-US");

function Skip({ step, children }: { step: string; children: React.ReactNode }) {
  return (
    <form action={skipSetupStep} className="inline">
      <input type="hidden" name="step" value={step} />
      <SubmitButton className="link" pendingText="…">{children}</SubmitButton>
    </form>
  );
}

/** Home: the way to a first working TV, one open step at a time (see lib/first-setup.ts). */
export function FirstSetup({ s }: { s: State }) {
  const { source, person, tv, open, done } = s;
  const who = person ? (person.me ? "you" : userLabel(person)) : "";
  const steps: { key: keyof State["done"]; title: string; summary?: React.ReactNode; optional?: boolean; body?: React.ReactNode }[] = [
    {
      key: "playlist",
      title: "Add your playlist",
      summary: source && `${source.name} · ${n(s.channels)} channels`,
      body: s.loading ? (
        <p>Loading the channels of <strong>{source!.name}</strong>… This can take a minute or two; the page updates by itself.</p>
      ) : source ? (
        <>
          <p>
            <strong>{source.name}</strong> has no channels yet.{" "}
            {source.lastError ? <span style={{ wordBreak: "break-word" }}>{source.lastError}</span> : "Load them from its page."}
          </p>
          <div className="fs-actions"><Link className="button-link" href={`/admin/sources/${source.id}`}>Open the playlist</Link></div>
        </>
      ) : (
        <>
          <p>
            Your IPTV subscription. You need what the provider sent you: a server address with a username and password, or a
            playlist link (M3U).
          </p>
          <div className="fs-actions">
            <Link className="button-link" href="/admin/sources?add=1#add-source">Add playlist</Link>
            <Link href="/admin/sources/scan">I have several links, test which ones work</Link>
          </div>
        </>
      ),
    },
    {
      key: "channels",
      title: "Choose the channels",
      summary: s.shownCategories < s.categories ? `${n(s.shownCategories)} of ${n(s.categories)} categories · ${n(s.shownChannels)} channels` : `All ${n(s.shownChannels)} channels`,
      body: (
        <>
          <p>
            Your provider sends {n(s.channels)} channels in {n(s.categories)} categories, far too many for a remote. Pick the
            countries you watch first; you can fine-tune later.
          </p>
          <div className="fs-actions">
            <Link className="button-link" href={`/admin/sources/${source?.id}/categories`}>Choose categories</Link>
            <Skip step="channels">Keep everything</Skip>
          </div>
        </>
      ),
    },
    {
      key: "guide",
      title: "Check the TV guide",
      optional: true,
      summary: s.guide ? (
        <>
          {n(s.guide.withGuide)} of {n(s.guide.visible)} channels have a guide
          {!done.guide && <> · <Link href={`/admin/sources/${source!.id}/guide`}>Improve it</Link></>}
        </>
      ) : done.playlist ? "Loads by itself in the background" : undefined,
    },
    {
      key: "person",
      title: "Add the person it’s for",
      summary: person && (person.me ? "You" : userLabel(person)),
      body: (
        <>
          <p>Who watches on this TV? Give them any name; they don&apos;t need an account or an email address.</p>
          <div className="fs-actions">
            <form action={addFirstPerson} className="row-form">
              <input name="name" required maxLength={100} placeholder="e.g. Mom" aria-label="Name" autoComplete="off" />
              <SubmitButton pendingText="Adding…">Add person</SubmitButton>
            </form>
            <Skip step="person">It&apos;s my own TV</Skip>
          </div>
        </>
      ),
    },
    {
      key: "tv",
      title: person && !person.me ? "Add their TV" : "Add the TV",
      summary: tv?.name,
      body: s.usable.length ? (
        <>
          <p>Each TV gets its own login, so you can change its channels later without touching the TV.</p>
          <div className="fs-actions">
            <form action={createPlayerLogin} className="row-form">
              <input type="hidden" name="userId" value={person?.id} />
              <input type="hidden" name="back" value="home" />
              <input name="name" required maxLength={60} placeholder="e.g. Living room" aria-label="Name of the TV" autoComplete="off" />
              {s.usable.length === 1 ? (
                <input type="hidden" name="sourceId" value={s.usable[0].id} />
              ) : (
                <select name="sourceId" aria-label="Playlist">
                  {s.usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              )}
              <SubmitButton pendingText="Adding…">Add TV</SubmitButton>
            </form>
          </div>
        </>
      ) : (
        <p>
          Your playlist belongs to someone else. Give it to {who} on <Link href="/admin/sources">Playlists</Link>, or add another one.
        </p>
      ),
    },
    {
      key: "connect",
      title: "Connect the TV",
      body: tv && (
        <>
          <SetupLink login={tv} back="home" />
          {!s.tvApps && (
            <p className="hint">
              Using our Android TV app, TV Tender Player? Turn on <Link href="/admin/settings#apps">TV Tender apps</Link> first, then
              create a new link: it then has a short code instead of a login to type.
            </p>
          )}
          <div className="fs-wait">
            <span className="fs-pulse" aria-hidden="true" />
            <span className="fs-wait-text">Waiting for {person?.me ? "your" : possessive(who)} {tv.name} TV to connect… this page updates by itself.</span>
            <Link href={`/admin/users?tv=${tv.id}#user-${tv.user.id}`}>I&apos;d rather type it in myself</Link>
          </div>
        </>
      ),
    },
  ];
  const count = Object.values(done).filter(Boolean).length;

  return (
    <section className="card first-setup" aria-labelledby="first-setup-title">
      {(s.loading || open === "connect") && <AutoRefresh seconds={4} />}
      <div className="fs-head">
        <div>
          <h2 id="first-setup-title">Set up your first TV</h2>
          <p>{open === "connect" ? "Last step." : "Each step ticks itself off when it’s done."}</p>
        </div>
        <div className="fs-progress">
          {count} of {steps.length} done
          <div className="fs-bar"><i style={{ width: `${(count / steps.length) * 100}%` }} /></div>
        </div>
      </div>
      <ol>
        {steps.map((st, i) => {
          const isOpen = st.key === open;
          return (
            <li key={st.key} className={isOpen ? "open" : done[st.key] ? "done" : undefined} aria-current={isOpen ? "step" : undefined}>
              {done[st.key] ? (
                <CircleCheck className="tone-success" size={20} aria-label="Done" />
              ) : (
                <span className="fs-n" aria-hidden="true">{i + 1}</span>
              )}
              <div className="fs-body">
                <span className="fs-title">
                  {st.title}
                  {st.optional && !done[st.key] && <span className="badge">Optional</span>}
                </span>
                {isOpen ? st.body : (done[st.key] || st.optional) && st.summary && <span className="fs-summary">{st.summary}</span>}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="fs-foot">
        <Link href="/admin/help">Full how-to</Link>
        <Skip step="all">Hide this</Skip>
      </div>
    </section>
  );
}

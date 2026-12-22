import { redirect } from "next/navigation";
import { MessageBar } from "@/components/MessageBar";
import { SubmitButton } from "@/components/SubmitButton";
import { db } from "@/lib/db";
import { completeSetup } from "./actions";
import { Brand } from "@/components/Brand";

export const metadata = { title: "First setup" };

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  code: "That setup code isn't right. Copy it from the server log (the newest one, if the app restarted).",
  nocode: "There's no setup code yet. Restart the app (docker compose restart app) and look for it in the log.",
  email: "Enter a valid email address.",
  short: "Use a password of at least 10 characters.",
  match: "The two passwords don't match.",
  rate: "Too many attempts. Try again in 15 minutes.",
};

/** First-run setup: only reachable while the database has no users. */
export default async function SetupPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if ((await db.user.count()) > 0) redirect("/login");
  const { error } = await searchParams;

  return (
    <main className="center-page">
      <div className="center-brand"><Brand height={30} /></div>
      <div className="card setup-card">
        <h1>Welcome to TV Tender</h1>
        <p className="muted" style={{ marginTop: 0 }}>
          Create the admin account. You&apos;ll add people, playlists and players after this.
        </p>
        <form action={completeSetup} className="stack">
          <label>
            Setup code
            <input name="code" required autoFocus autoComplete="off" spellCheck={false} placeholder="ABCD-EFGH" maxLength={12} className="mono" />
            <span className="hint">
              Printed in the server log when the app starts:{" "}
              <code>docker compose logs app | grep &quot;Setup code&quot;</code>
            </span>
          </label>
          <label>
            Your email
            <input name="email" type="email" autoComplete="username" required />
          </label>
          <label>
            Password
            <input name="password" type="password" autoComplete="new-password" minLength={10} required />
          </label>
          <label>
            Password again
            <input name="confirm" type="password" autoComplete="new-password" minLength={10} required />
          </label>
          {error && ERRORS[error] && <MessageBar tone="error" dismissible={false}>{ERRORS[error]}</MessageBar>}
          <SubmitButton pendingText="Creating…">Create admin account</SubmitButton>
        </form>
      </div>
    </main>
  );
}

import { randomUUID } from "node:crypto";
import { MessageBar } from "@/components/MessageBar";
import { Brand } from "@/components/Brand";
import { redirect } from "next/navigation";
import { TurnstileWidget } from "@/components/TurnstileWidget";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { turnstileSiteKey } from "@/lib/turnstile";
import { login } from "./actions";
import { SubmitButton } from "@/components/SubmitButton";

export const metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  invalid: "Wrong email or password.",
  rate: "Too many attempts. Try again in 15 minutes.",
  bot: "Couldn't confirm you're not a bot. Wait for the check to finish, then try again.",
  busy: "The server is busy. Try again in a moment.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getSession()) redirect("/");
  if ((await db.user.count()) === 0) redirect("/setup"); // a new install: create the first admin
  const { error } = await searchParams;
  const siteKey = turnstileSiteKey();

  return (
    <main className="center-page">
      <div className="center-brand"><Brand height={30} /></div>
      <div className="card" style={{ width: "100%", maxWidth: 380 }}>
        <h1>Sign in</h1>
        <form action={login} className="stack">
          <label>
            Email
            <input name="email" type="email" autoComplete="username" required autoFocus />
          </label>
          <label>
            Password
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          {siteKey && <TurnstileWidget key={randomUUID()} siteKey={siteKey} />}
          {error && ERRORS[error] && <MessageBar tone="error" dismissible={false}>{ERRORS[error]}</MessageBar>}
          <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
        </form>
      </div>
    </main>
  );
}

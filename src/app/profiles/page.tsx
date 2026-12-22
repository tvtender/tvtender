import Link from "next/link";
import { MessageBar } from "@/components/MessageBar";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { logout } from "../actions";
import { createProfile, selectProfile } from "./actions";

export const metadata = { title: "Profiles" };

const ERRORS: Record<string, string> = {
  name: "Enter a profile name.",
  limit: "You've reached the maximum of 5 profiles.",
};

export default async function ProfilesPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const session = await requireUser();
  const { error } = await searchParams;
  const profiles = await db.profile.findMany({ where: { userId: session.userId }, orderBy: { createdAt: "asc" } });

  return (
    <main className="center-page">
      <div style={{ width: "100%", maxWidth: 820, textAlign: "center" }}>
        <h1>Who&apos;s watching?</h1>

        <div className="profiles">
          {profiles.map((p) => (
            <form key={p.id} action={selectProfile}>
              <input type="hidden" name="profileId" value={p.id} />
              <button type="submit" className="profile-tile">
                <span className="avatar" aria-hidden>{p.name.slice(0, 1).toUpperCase()}</span>
                <span>{p.name}{p.isKids && <> <span className="badge">Kids</span></>}</span>
              </button>
            </form>
          ))}
        </div>

        {profiles.length === 0 && <p className="muted">Create your first profile to get started.</p>}

        <div className="card" style={{ marginTop: 16, textAlign: "left" }}>
          <form action={createProfile} className="inline">
            <input name="name" maxLength={40} required placeholder="New profile name" aria-label="Profile name" style={{ flex: 1, minWidth: 180 }} />
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, margin: 0 }}>
              <input type="checkbox" className="switch" role="switch" name="isKids" /> Kids profile
            </label>
            <button type="submit">Add profile</button>
          </form>
          {error && ERRORS[error] && <MessageBar tone="error" dismissible={false}>{ERRORS[error]}</MessageBar>}
        </div>

        <div style={{ marginTop: 16, display: "flex", gap: 16, justifyContent: "center", alignItems: "center", fontSize: 13 }}>
          <Link href="/account">Watch on your TV</Link>
          {session.user.role === "ADMIN" && <Link href="/admin">Admin</Link>}
          <form action={logout}>
            <button type="submit" className="link">Sign out</button>
          </form>
        </div>
      </div>
    </main>
  );
}

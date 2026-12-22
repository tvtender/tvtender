import { MessageBar } from "@/components/MessageBar";
import { ExpiryStatus } from "@/components/Status";
import { PlayerLoginDetails } from "@/components/PlayerLoginDetails";
import { TopBar } from "@/components/TopBar";
import { RenameSourceForm } from "@/components/RenameSourceForm";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const metadata = { title: "Players" };

const MESSAGES: Record<string, { text: string; error?: boolean }> = {
  renamed: { text: "Subscription renamed." },
  name: { text: "Enter a name.", error: true },
  rename: { text: "You can only rename your own subscriptions.", error: true },
};

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const session = await requireUser();
  const { error, ok } = await searchParams;
  const msg = MESSAGES[error ?? ok ?? ""];
  const owned = await db.source.findMany({
    where: { ownerUserId: session.userId },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, type: true, enabled: true },
  });
  const logins = await db.playerLogin.findMany({
    where: { userId: session.userId, revokedAt: null, source: { enabled: true } },
    orderBy: { createdAt: "asc" },
    include: { source: { select: { name: true, expiresAt: true } } },
  });

  return (
    <>
      <TopBar isAdmin={session.user.role === "ADMIN"} />
      <main className="container" style={{ maxWidth: 820 }}>
        <h1>Watch on your TV</h1>
        {msg && <MessageBar tone={msg.error ? "error" : "success"}>{msg.text}</MessageBar>}
        <p className="muted" style={{ marginTop: 0 }}>
          Install <strong>TiviMate</strong> (Android TV / Fire TV) or <strong>IPTV Smarters</strong> (most devices), choose{" "}
          <strong>Xtream Codes</strong> (Smarters: &quot;Login with Xtream Codes API&quot;), and enter the details below.
        </p>

        {logins.length === 0 ? (
          <div className="card">
            <p style={{ margin: 0 }}>No players have been set up for you yet. Ask your admin to create one.</p>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {logins.map((l) => (
              <div key={l.id} className="card">
                <div className="list-row" style={{ paddingTop: 0, minHeight: 32 }}>
                  <h2 style={{ margin: 0 }}>{l.name}</h2>
                  <span className="meta">{l.source.name}</span>
                  <span className="spacer" />
                  {l.source.expiresAt && <ExpiryStatus expiresAt={l.source.expiresAt} warnDays={14} />}
                </div>
                <PlayerLoginDetails login={l} />
              </div>
            ))}
          </div>
        )}
        {owned.length > 0 && (
          <>
            <h2>Your subscriptions</h2>
            <div className="card" style={{ display: "grid", gap: 8 }}>
              {owned.map((s) => (
                <div key={s.id} style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
                  <RenameSourceForm id={s.id} name={s.name} back="/account" />
                  <span className="muted">
                    {s.type === "M3U" ? "M3U playlist" : "Xtream Codes"}
                    {!s.enabled && " · disabled"}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
        <p className="hint">
          Keep these private: anyone with them can use your subscription. If a device is lost, ask your admin to revoke
          its login.
        </p>
      </main>
    </>
  );
}

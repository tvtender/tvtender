import Link from "next/link";
import { Tv } from "lucide-react";
import { MessageBar } from "@/components/MessageBar";
import { checkSourceNow } from "@/app/actions";
import { CheckNowButton } from "@/components/CheckNowButton";
import { ExpiryStatus, LEVEL_TONE, Status } from "@/components/Status";
import { TopBar } from "@/components/TopBar";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { visibleChannelWhere } from "@/lib/player";
import { serviceStatus, timeAgo, type StatusLevel } from "@/lib/status";

const SOON_DAYS = 14;
const ERRORS: Record<string, string> = {
  check: "You can't check that subscription.",
  checkrate: "That's a lot of checks. Wait a few minutes and try again.",
};
const BORDER: Record<StatusLevel, string> = {
  ok: "var(--ok)",
  problem: "var(--danger)",
  ended: "var(--danger)",
  unknown: "var(--border)",
};

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const session = await requireUser();
  const isAdmin = session.user.role === "ADMIN";
  const { error } = await searchParams;

  const [sources, admin] = await Promise.all([
    db.source.findMany({
      where: { ownerUserId: session.userId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        type: true,
        enabled: true,
        expiresAt: true,
        maxConnections: true,
        lastError: true,
        lastCheckedAt: true,
        lastSyncAt: true,
        syncEveryHours: true,
        urls: { select: { lastOkAt: true, lastError: true } },
        _count: { select: { playerLogins: { where: { revokedAt: null } } } },
      },
    }),
    db.user.findFirst({ where: { role: "ADMIN", disabled: false }, orderBy: { createdAt: "asc" }, select: { name: true } }),
  ]);
  const visible = await Promise.all(sources.map((s) => db.channel.count({ where: visibleChannelWhere(s.id) })));
  const logins = sources.reduce((n, s) => n + (s.enabled ? s._count.playerLogins : 0), 0);
  const firstName = (session.user.name || session.user.email?.split("@")[0] || "there").split(" ")[0];
  const contact = isAdmin ? null : (admin?.name ?? "your admin");
  const now = new Date();

  return (
    <>
      <TopBar isAdmin={isAdmin} />
      <main className="container" style={{ maxWidth: 820 }}>
        <div className="page-head">
          <h1>Hi {firstName}</h1>
          <span className="spacer" />
          {isAdmin && <Link href="/admin" style={{ fontSize: 13 }}>Go to Admin →</Link>}
        </div>
        {error && ERRORS[error] && <MessageBar tone="error">{ERRORS[error]}</MessageBar>}

        <div className="card list-row" style={{ padding: "8px 16px" }}>
          <Tv size={18} aria-hidden="true" className="muted" />
          {logins > 0 ? (
            <>
              <span>
                <strong>{logins}</strong> player{logins === 1 ? "" : "s"} (TV app logins). Channels, guide and server changes are
                handled here; nothing to change on the TV.
              </span>
              <span className="spacer" />
              <Link href="/account" style={{ fontSize: 13 }}>Login details →</Link>
            </>
          ) : (
            <span>No players have been set up for you yet. Ask your admin to create one.</span>
          )}
        </div>

        {sources.length > 0 && (
          <>
            <h2>Your subscriptions</h2>
            <div style={{ display: "grid", gap: 8 }}>
              {sources.map((s, i) => {
                const st = serviceStatus(s, contact, now);
                return (
                  <div key={s.id} id={`s-${s.id}`} className="card" style={{ borderLeft: `4px solid ${BORDER[st.level]}` }}>
                    <div className="list-row" style={{ paddingTop: 0, minHeight: 32 }}>
                      <strong>{s.name}</strong>
                      <span className="meta">{s.type === "M3U" ? "M3U playlist" : "Xtream Codes"}</span>
                      <span className="spacer" />
                      {s.enabled && (
                        <form action={checkSourceNow}>
                          <input type="hidden" name="id" value={s.id} />
                          <CheckNowButton />
                        </form>
                      )}
                    </div>
                    <p role="status" style={{ fontSize: 15, margin: "2px 0", display: "flex", gap: 8, alignItems: "center" }}>
                      <Status tone={LEVEL_TONE[st.level]} label="" iconOnly /> {st.headline}
                    </p>
                    {isAdmin && st.detail && (
                      <p className="hint" style={{ margin: "0 0 2px", wordBreak: "break-word" }}>Admin detail: {st.detail}</p>
                    )}
                    <div className="toolbar meta" style={{ gap: "4px 16px" }}>
                      <span>{st.checkedAt ? `Checked ${timeAgo(st.checkedAt, now)}` : "Not checked yet"}</span>
                      <span><strong>{visible[i].toLocaleString()}</strong> channels</span>
                      <span><strong>{s.maxConnections ?? "—"}</strong> streams at once</span>
                      <ExpiryStatus expiresAt={s.expiresAt} warnDays={SOON_DAYS} now={now} />
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="hint">
              &quot;Streams at once&quot; is your provider&apos;s limit across all your devices. You can rename a
              subscription on the <Link href="/account">Players</Link> page.
            </p>
          </>
        )}
      </main>
    </>
  );
}

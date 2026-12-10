// Streams in use (Settings → Alerts, off by default). Video never passes through this server, so it
// can't see when a TV stops watching; the provider can. About 20 seconds after a channel start (once the
// stream has connected) one account check asks the provider how many streams the subscription is using.
// When all of them are, that's recorded with the TVs that started a channel recently (the likely
// viewers) and the STREAMS_FULL alert opens. Starts that come while a check is waiting share it.
import { alertSettings, evaluateAlerts } from "./alerts";
import { db } from "./db";
import { redactLogin } from "./redact";
import { getAccountInfo, safeProviderError } from "./xtream";

const DELAY_MS = Number(process.env.STREAMS_CHECK_DELAY_MS) || 20_000;
/** TVs that started a channel this recently are listed as likely viewers. */
const RECENT_MS = 4 * 3_600_000;

/** Source id → player logins that started a channel while its check was waiting. */
const waiting = new Map<string, Set<string>>();

/** Called after a channel start on an Xtream playlist. Does nothing unless the setting is on. */
export function checkStreamsAfterPlay(sourceId: string, loginId: string) {
  const starters = waiting.get(sourceId);
  if (starters) {
    starters.add(loginId);
    return;
  }
  waiting.set(sourceId, new Set([loginId]));
  setTimeout(() => {
    const who = waiting.get(sourceId) ?? new Set<string>();
    waiting.delete(sourceId);
    void check(sourceId, who).catch((err) => console.error("[streams]", redactLogin(err instanceof Error ? err.message : String(err))));
  }, DELAY_MS).unref();
}

async function check(sourceId: string, starters: Set<string>) {
  if (!(await alertSettings()).streamsFull) return;
  const source = await db.source.findUnique({
    where: { id: sourceId },
    select: { id: true, type: true, enabled: true, username: true, passwordEnc: true, urls: true, maxConnections: true },
  });
  if (!source || source.type !== "XTREAM" || !source.enabled) return;
  // A failed account check is logged without the login or the server address.
  const info = await getAccountInfo(source).then(
    ({ result }) => result,
    (err) => {
      console.error("[streams]", safeProviderError(err, source));
      return null;
    },
  );
  if (!info) return;
  const now = new Date();
  const limit = info.maxConnections ?? source.maxConnections;
  const active = info.activeConnections;
  const full = limit != null && active != null && active >= limit;
  let detail: string | null = null;
  if (full) {
    const recent = await db.playerLogin.findMany({
      where: { sourceId, revokedAt: null, lastPlayAt: { gte: new Date(now.getTime() - RECENT_MS) } },
      orderBy: { lastPlayAt: "desc" },
      select: { id: true, name: true, lastPlayAt: true, lastChannel: true, user: { select: { name: true } } },
    });
    const label = (l: (typeof recent)[number]) => (l.user.name ? `${l.user.name}'s ${l.name}` : l.name);
    const started = recent.filter((l) => starters.has(l.id)).map(label);
    const others = recent.filter((l) => !starters.has(l.id)).map((l) => `${label(l)} (${l.lastChannel ?? "a channel"}, ${ago(l.lastPlayAt!, now)})`);
    detail =
      `${started.length ? started.join(" and ") : "A player"} started a channel while ${active} of ${limit} streams were in use` +
      (others.length ? `. Other recent starts: ${others.join("; ")}.` : ". No other player here started a channel recently: something outside TV Tender may be using the login.");
  }
  await db.source.update({
    where: { id: sourceId },
    data: {
      activeConnections: active,
      activeCheckedAt: now,
      ...(info.maxConnections != null ? { maxConnections: info.maxConnections } : {}),
      ...(full ? { streamsFullAt: now, streamsFullDetail: detail!.slice(0, 1000) } : {}),
    },
  });
  if (full) await evaluateAlerts();
}

/** How long a provider count stays worth showing. */
export const IN_USE_FRESH_MS = 15 * 60_000;

/** Streams in use from a recent check, or null when there's none in the last 15 minutes. */
export function streamsInUse(s: { activeConnections: number | null; activeCheckedAt: Date | null }, now = Date.now()) {
  if (s.activeConnections == null || !s.activeCheckedAt || now - s.activeCheckedAt.getTime() > IN_USE_FRESH_MS) return null;
  return s.activeConnections;
}

function ago(d: Date, now: Date) {
  const m = Math.max(1, Math.round((now.getTime() - d.getTime()) / 60_000));
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

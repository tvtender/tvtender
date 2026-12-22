// Alerts on the admin's phone, through ntfy (Settings → Phone notifications, off by default). The admin installs the
// ntfy app and subscribes to a private topic; new alerts are posted to it as they open, and again when fixed.
//
// ntfy.sh keeps messages for 12 hours and anyone who knows the topic can read them. So the topic is long and random,
// and unless the admin asks for details a message names nobody and carries no address.
import type { Alert, AlertKind } from "@prisma/client";
import { randomInt } from "node:crypto";
import { decryptSecret, encryptSecret } from "./crypto";
import { db } from "./db";
import { playedAgain } from "./playback";

export const DEFAULT_SERVER = "https://ntfy.sh";
/** More new alerts than this at once become one message. */
const ONE_BY_ONE = 3;
/** An alert that couldn't be sent is tried again with every check, for this long. */
const RETRY_MS = 24 * 3_600_000;

// Easy to read off a screen and type on a phone.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const newTopic = () => `tvtender-${Array.from({ length: 14 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;

export async function notifySettings() {
  const row = await db.notifySettings.findUnique({ where: { id: 1 } });
  return {
    enabled: row?.enabled ?? false,
    server: row?.server ?? DEFAULT_SERVER,
    topic: row?.topicEnc ? decryptSecret(row.topicEnc) : null,
    token: row?.tokenEnc ? decryptSecret(row.tokenEnc) : null,
    details: row?.details ?? false,
    resolved: row?.resolved ?? true,
    lastSentAt: row?.lastSentAt ?? null,
    lastError: row?.lastError ?? null,
  };
}
export type NotifyConfig = Awaited<ReturnType<typeof notifySettings>>;

export async function saveNotify(data: { enabled?: boolean; server?: string; topic?: string; token?: string | null; details?: boolean; resolved?: boolean }) {
  const { topic, token, ...rest } = data;
  const row = {
    ...rest,
    ...(topic ? { topicEnc: encryptSecret(topic) } : {}),
    ...(token !== undefined ? { tokenEnc: token ? encryptSecret(token) : null } : {}),
    lastError: null,
  };
  await db.notifySettings.upsert({ where: { id: 1 }, create: { id: 1, ...row }, update: row });
}

type Message = { title: string; message: string; click?: string; priority?: number; tags?: string[] };

/** Sends one message; the reason it failed, or null. Never contains the topic or token. */
export async function sendNtfy(cfg: NotifyConfig, m: Message): Promise<string | null> {
  if (!cfg.topic) return "No topic yet";
  let error: string | null = null;
  try {
    const res = await fetch(cfg.server, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
      body: JSON.stringify({ topic: cfg.topic, ...m }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    await res.body?.cancel();
    if (!res.ok) {
      error =
        res.status === 429 ? "The ntfy server says that's too many messages for now"
        : res.status === 401 || res.status === 403 ? "The ntfy server refused the message (access token?)"
        : `The ntfy server answered ${res.status}`;
    }
  } catch (err) {
    error = err instanceof Error && err.name === "TimeoutError" ? "The ntfy server didn't answer in 10 seconds" : "Couldn't reach the ntfy server";
  }
  await db.notifySettings.updateMany({ where: { id: 1 }, data: error ? { lastError: error } : { lastError: null, lastSentAt: new Date() } });
  return error;
}

/** What a message says when names and details are off. */
const PLAIN: Record<AlertKind, [open: string, fixed: string]> = {
  SOURCE_ERROR: ["A playlist has a problem.", "The playlist works again."],
  GUIDE_FAILING: ["The TV guide has a problem.", "The TV guide is fine again."],
  EXPIRING: ["A subscription is about to expire, or has expired.", "The subscription was renewed."],
  IDLE_DEVICE: ["A TV hasn't connected for a while.", "The TV connected again."],
  MIRROR_DOWN: ["A provider's backup address stopped working.", "The backup address works again."],
  STREAMS_FULL: ["All streams of a subscription were in use.", "Streams are free again."],
  NETWORK_UNDONE: ["A network change was undone.", "The network note is gone."],
  BACKUP_OLD: ["There's been no backup for a while.", "Backups work again."],
  TV_PLAYBACK: ["A TV has a problem playing.", "The TV is playing again."],
  CHANNEL_DOWN: ["A channel isn't playing.", "The channel plays again."],
};
const URGENT: AlertKind[] = ["TV_PLAYBACK", "SOURCE_ERROR"];
/** Alerts that end by themselves after a while: that isn't news. */
const NO_FIXED: AlertKind[] = ["STREAMS_FULL", "NETWORK_UNDONE"];

export function alertMessage(a: Pick<Alert, "kind" | "title" | "detail" | "href">, cfg: Pick<NotifyConfig, "details">, fixed = false): Message {
  if (!cfg.details) {
    const [open, done] = PLAIN[a.kind];
    return { title: "TV Tender", message: fixed ? `Fixed: ${done}` : `${open} Open TV Tender for details.`, priority: !fixed && URGENT.includes(a.kind) ? 4 : 3, tags: [fixed ? "white_check_mark" : "tv"] };
  }
  const base = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  return {
    title: fixed ? `Fixed: ${a.title}` : a.title,
    message: fixed ? PLAIN[a.kind][1] : (a.detail ?? "Open TV Tender for details."),
    ...(base && a.href ? { click: `${base}${a.href}` } : {}),
    priority: !fixed && URGENT.includes(a.kind) ? 4 : 3,
    tags: [fixed ? "white_check_mark" : "tv"],
  };
}

let queue: Promise<void> = Promise.resolve();

/** After every alert check: sends what's new. Runs behind the check, one at a time, so nothing waits for ntfy. */
export function pushAlerts() {
  queue = queue.then(push).catch((err) => console.error("[notify]", err instanceof Error ? err.name : "failed"));
  return queue;
}

async function push() {
  const cfg = await notifySettings();
  if (!cfg.enabled || !cfg.topic) return;
  const now = new Date();
  const recent = new Date(now.getTime() - RETRY_MS);
  const fresh = await db.alert.findMany({ where: { resolvedAt: null, notifiedAt: null, openedAt: { gte: recent } }, orderBy: { openedAt: "asc" } });
  const sent = (ids: string[]) => db.alert.updateMany({ where: { id: { in: ids } }, data: { notifiedAt: now } });
  if (fresh.length > ONE_BY_ONE) {
    const message = cfg.details ? fresh.map((a) => `• ${a.title}`).join("\n").slice(0, 3500) : "Open TV Tender for details.";
    if (await sendNtfy(cfg, { title: `TV Tender: ${fresh.length} new alerts`, message, priority: 4, tags: ["tv"] })) return;
    await sent(fresh.map((a) => a.id));
  } else {
    for (const a of fresh) {
      if (await sendNtfy(cfg, alertMessage(a, cfg))) return; // tried again with the next check
      await sent([a.id]);
    }
  }
  const fixed = await db.alert.findMany({ where: { resolvedAt: { gte: recent }, notifiedAt: { not: null }, fixedNotifiedAt: null }, orderBy: { resolvedAt: "asc" }, take: 20 });
  for (const a of fixed) {
    const quiet =
      !cfg.resolved || NO_FIXED.includes(a.kind) || ((a.kind === "TV_PLAYBACK" || a.kind === "CHANNEL_DOWN") && !(await playedAgain(a.key, a.openedAt)));
    if (!quiet && (await sendNtfy(cfg, alertMessage(a, cfg, true)))) return;
    await db.alert.update({ where: { id: a.id }, data: { fixedNotifiedAt: now } });
  }
}

/**
 * Turning notifications on isn't the moment for everything that was already open: only what comes next is sent,
 * and nobody is told that something is fixed that they were never told about.
 */
export async function markOpenAsKnown() {
  const now = new Date();
  await db.alert.updateMany({ where: { resolvedAt: null }, data: { notifiedAt: now, fixedNotifiedAt: now } });
}

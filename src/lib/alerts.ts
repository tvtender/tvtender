// Admin alerts: problems the admin should hear about before a remote user notices. The scheduler
// evaluates every rule; each problem opens one Alert row, which is updated while it lasts and
// resolved automatically once it clears. Alerts show in the admin pages and at /api/admin/alerts, and go
// to the admin's phone when that is turned on (notify.ts).
import type { AlertKind, AlertSettings } from "@prisma/client";
import { backupStatus } from "./backups";
import { db } from "./db";
import { readStatus, reasonText } from "./network";
import { pushAlerts } from "./notify";
import { playbackAlerts } from "./playback";
import { isWindowsInstall } from "./updates";
import { ownerLabel, possessive, userLabel } from "./users";

const DAY = 86_400_000;
const KEEP_RESOLVED_DAYS = 30;
const STREAMS_FULL_SHOW_MS = 3 * 3_600_000;

export type AlertConfig = Omit<AlertSettings, "id" | "updatedAt">;

export const ALERT_DEFAULTS: AlertConfig = {
  sourceErrors: true,
  sourceGraceHours: 2,
  guideFailing: true,
  guideFailures: 2,
  expiring: true,
  expiryDays: 7,
  mirrorDown: true,
  idleDevices: true,
  idleDays: 3,
  streamsFull: false,
  backupOld: true,
  backupDays: 3,
  playback: true,
};

/** Allowed range for each number setting (the settings form and the save action both use it). */
export const ALERT_LIMITS = {
  sourceGraceHours: [1, 72],
  guideFailures: [1, 10],
  expiryDays: [1, 60],
  idleDays: [1, 60],
  backupDays: [1, 60],
} as const satisfies Partial<Record<keyof AlertConfig, readonly [number, number]>>;

/** Settings from Admin -> Alerts; the defaults until they are first saved. */
export async function alertSettings(): Promise<AlertConfig> {
  const row = await db.alertSettings.findUnique({ where: { id: 1 } });
  if (!row) return { ...ALERT_DEFAULTS };
  const { id: _id, updatedAt: _u, ...config } = row;
  return config;
}

type Found = { key: string; kind: AlertKind; title: string; detail?: string; href?: string };

const days = (ms: number) => Math.max(1, Math.round(ms / DAY));
const date = (d: Date) => d.toISOString().slice(0, 10);
const sentence = (t: string) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);

async function detect(now: number, cfg: AlertConfig): Promise<Found[]> {
  const found: Found[] = [];
  const sources = await db.source.findMany({
    where: { enabled: true, OR: [{ ownerUserId: null }, { owner: { disabled: false } }] },
    select: {
      id: true,
      name: true,
      type: true,
      lastError: true,
      lastSyncAt: true,
      expiresAt: true,
      streamsFullAt: true,
      streamsFullDetail: true,
      shortListAt: true,
      shortListDetail: true,
      owner: { select: { name: true, email: true } },
      urls: { select: { url: true, lastOkAt: true, lastError: true } },
      syncLogs: { where: { type: "EPG", status: { not: "RUNNING" } }, orderBy: { startedAt: "desc" }, take: cfg.guideFailures, select: { status: true, message: true } },
    },
  });

  for (const s of sources) {
    const who = ownerLabel(s.owner);
    const href = `/admin/sources/${s.id}`;
    const lastOk = Math.max(0, s.lastSyncAt?.getTime() ?? 0, ...s.urls.map((u) => u.lastOkAt?.getTime() ?? 0));

    if (cfg.sourceErrors && s.lastError && now - lastOk > cfg.sourceGraceHours * 3_600_000) {
      found.push({
        key: `source:${s.id}`,
        kind: "SOURCE_ERROR",
        title: `${s.name} (${who}) isn't working`,
        detail: `${sentence(s.lastError)}${lastOk ? ` Last worked ${date(new Date(lastOk))}.` : ""}`,
        href,
      });
    }

    // A list that suddenly came back much shorter: the channels are kept, the admin decides (sync.ts).
    if (cfg.sourceErrors && s.shortListAt) {
      found.push({
        key: `short:${s.id}`,
        kind: "SOURCE_ERROR",
        title: `${s.name} (${who}) sent a much shorter channel list`,
        detail: `${s.shortListDetail ?? ""} The channels you have were kept.`.trim(),
        href,
      });
    }

    if (cfg.guideFailing && s.syncLogs.length === cfg.guideFailures && s.syncLogs.every((l) => l.status === "ERROR")) {
      found.push({
        key: `guide:${s.id}`,
        kind: "GUIDE_FAILING",
        title: `Guide refresh keeps failing for ${s.name} (${who})`,
        detail: s.syncLogs[0].message ?? undefined,
        href: `${href}#guide`,
      });
    }

    if (cfg.expiring && s.expiresAt && s.expiresAt.getTime() - now < cfg.expiryDays * DAY) {
      const left = s.expiresAt.getTime() - now;
      found.push({
        key: `expiry:${s.id}:${date(s.expiresAt)}`, // a renewal (new date) is a new alert
        kind: "EXPIRING",
        title: left <= 0 ? `${s.name} (${who}) subscription has expired` : `${s.name} (${who}) subscription expires in ${days(left)} day${days(left) === 1 ? "" : "s"}`,
        detail: `Expiry date ${date(s.expiresAt)}.`,
        href,
      });
    }

    // A backup server address failing while another one works: fix it before they all fail.
    if (cfg.mirrorDown && s.type === "XTREAM" && s.urls.length > 1) {
      const working = s.urls.some((u) => u.lastOkAt && now - u.lastOkAt.getTime() < DAY && !u.lastError);
      for (const u of s.urls) {
        if (!working || !u.lastError) continue;
        found.push({
          key: `mirror:${s.id}:${u.url}`,
          kind: "MIRROR_DOWN",
          title: `A server address for ${s.name} (${who}) stopped working`,
          detail: `${u.url.replace(/\/\/([^/@]*@)/, "//")}: ${u.lastError}. Other addresses still work.`,
          href: `${href}#edit`,
        });
      }
    }
  }

  if (cfg.guideFailing) found.push(...(await guideHealth(now, sources)));

  // A channel start that found every stream in use (streams.ts): shown for a few hours, then it clears.
  if (cfg.streamsFull) {
    for (const s of sources) {
      if (!s.streamsFullAt || now - s.streamsFullAt.getTime() > STREAMS_FULL_SHOW_MS) continue;
      found.push({
        key: `streams:${s.id}`,
        kind: "STREAMS_FULL",
        title: `All streams were in use on ${s.name} (${ownerLabel(s.owner)})`,
        detail: s.streamsFullDetail ?? undefined,
        href: `/admin/sources/${s.id}`,
      });
    }
  }

  if (cfg.playback) found.push(...(await playbackAlerts(now)));

  if (cfg.backupOld) {
    const b = await backupStatus();
    const age = b ? now - (b.okAt ?? b.since).getTime() : 0;
    if (b && age >= cfg.backupDays * DAY) {
      const log = isWindowsInstall()
        ? "See TVTender.out.log (Start menu → TV Tender logs)."
        : "On the server, in the TV Tender folder: docker compose logs backup";
      found.push({
        key: "backup",
        kind: "BACKUP_OLD",
        title: b.okAt ? `No backup for ${days(age)} days` : "TV Tender has no backups yet",
        detail: b.okAt
          ? `The last one that worked was ${date(b.okAt)}.${b.failedAt ? ` The last try, ${date(b.failedAt)}, failed: is the disk full?` : ""} ${log}`
          : b.failedAt
            ? `The last try, ${date(b.failedAt)}, failed: is the disk full? ${log}`
            : isWindowsInstall()
              ? log
              : "Run the installer again (Settings → Updates has the command): it turns on nightly backups.",
        href: "/admin/settings#about",
      });
    }
  }

  if (!cfg.idleDevices) return found;
  const logins = await db.playerLogin.findMany({
    where: { revokedAt: null, idleAlerts: true, user: { disabled: false }, source: { enabled: true } },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true, user: { select: { id: true, name: true, email: true } } },
  });
  for (const l of logins) {
    const seen = (l.lastUsedAt ?? l.createdAt).getTime();
    if (now - seen < cfg.idleDays * DAY) continue;
    found.push({
      key: `idle:${l.id}`,
      kind: "IDLE_DEVICE",
      title: `${possessive(userLabel(l.user))} ${l.name} hasn't connected for ${days(now - seen)} days`,
      detail: l.lastUsedAt ? `Last seen ${date(l.lastUsedAt)}.` : "Never used since it was created.",
      href: `/admin/users#user-${l.user.id}`,
    });
  }

  // Settings → Network: a switch that was undone by itself stays an alert for a day (or until the next change).
  const net = await readStatus();
  if (net?.result?.outcome === "rolledback" && now - net.result.at < DAY) {
    found.push({
      key: `network:${net.result.id}`,
      kind: "NETWORK_UNDONE",
      title: "A network change was undone",
      detail: reasonText(net.result.reason),
      href: "/admin/settings/network",
    });
  }
  return found;
}

// Provider guides reach ~1 day ahead right after a refresh and refreshes are 12 h apart, so a
// working feed stays above ~11 h; below 6 h it has stopped updating.
const FEED_LOW_MS = 6 * 3_600_000;
const DROP_WINDOW_MS = 4 * DAY;

/**
 * Guide trouble that isn't a failed refresh: a feed in use running out of data (it stopped updating,
 * or downloads fail), and a playlist whose share of matched channels fell well below its recent best
 * (a feed died, or the provider renamed its channels). Uses the share, so hiding categories is fine.
 */
async function guideHealth(now: number, sources: { id: string; name: string; owner: { name: string | null; email: string | null } | null }[]): Promise<Found[]> {
  const found: Found[] = [];
  const feeds = await db.epgSource.findMany({
    where: { enabled: true, programCount: { gt: 0 }, dataUntil: { lt: new Date(now + FEED_LOW_MS) }, OR: [{ sourceId: null }, { source: { enabled: true } }] },
    select: { id: true, name: true, url: true, sourceId: true, dataUntil: true, lastSyncAt: true, lastError: true, source: { select: { name: true } } },
  });
  for (const f of feeds) {
    const label = f.url ? f.name : `${f.source?.name ?? "A playlist"}'s provider guide`;
    const left = f.dataUntil!.getTime() - now;
    const hours = Math.max(1, Math.round(left / 3_600_000));
    found.push({
      key: `feeddata:${f.id}`,
      kind: "GUIDE_FAILING",
      title: left <= 0 ? `${label} has run out of guide data` : `${label} only has guide data for ${hours} more hour${hours === 1 ? "" : "s"}`,
      detail: f.lastError
        ? `Its last download failed: ${sentence(f.lastError)}`
        : `It hasn't published newer data${f.lastSyncAt ? ` (last downloaded ${date(f.lastSyncAt)})` : ""}. Its channels show no guide once it runs out.`,
      href: f.sourceId ? `/admin/sources/${f.sourceId}#guide` : "/admin/guides",
    });
  }

  const logs = await db.syncLog.findMany({
    where: { type: "EPG", status: "OK", sourceId: { in: sources.map((s) => s.id) }, startedAt: { gte: new Date(now - DROP_WINDOW_MS) } },
    orderBy: { startedAt: "desc" },
    select: { sourceId: true, startedAt: true, stats: true },
  });
  const bySource = new Map<string, { at: Date; matched: number; visible: number }[]>();
  for (const l of logs) {
    const st = (l.stats ?? {}) as { matched?: number; visible?: number };
    if (!l.sourceId || !st.visible) continue;
    bySource.set(l.sourceId, [...(bySource.get(l.sourceId) ?? []), { at: l.startedAt, matched: st.matched ?? 0, visible: st.visible }]);
  }
  for (const s of sources) {
    const runs = bySource.get(s.id);
    if (!runs || runs.length < 2) continue;
    const [latest, ...earlier] = runs;
    const share = (r: { matched: number; visible: number }) => r.matched / r.visible;
    const best = earlier.reduce((a, b) => (share(b) > share(a) ? b : a));
    if (share(latest) < share(best) * 0.75 && share(best) - share(latest) >= 0.05) {
      const pct = (r: { matched: number; visible: number }) => `${Math.round(share(r) * 100)}%`;
      found.push({
        key: `guidedrop:${s.id}`,
        kind: "GUIDE_FAILING",
        title: `Fewer channels have a guide on ${s.name} (${ownerLabel(s.owner)})`,
        detail: `${pct(latest)} of visible channels now, down from ${pct(best)} on ${date(best.at)}. A guide feed may have stopped working, or the provider renamed its channels.`,
        href: `/admin/sources/${s.id}/guide`,
      });
    }
  }
  return found;
}

let running: Promise<number> | null = null;
let again: Promise<number> | null = null;

/** Opens new alerts, refreshes ongoing ones and resolves those that cleared. Returns the open count. */
export function evaluateAlerts(): Promise<number> {
  // Never two at the same time (that could open duplicates). A check that's under way may have read its data before
  // the news this call is about, so it's followed by one more, shared by everyone who asked in the meantime.
  if (running) {
    again ??= running
      .catch(() => 0)
      .then(() => {
        again = null;
        return evaluateAlerts();
      });
    return again;
  }
  running = evaluate(Date.now()).finally(() => {
    running = null;
  });
  return running;
}

async function evaluate(now: number) {
  const found = await detect(now, await alertSettings());
  const open = await db.alert.findMany({ where: { resolvedAt: null } });
  const openByKey = new Map(open.map((a) => [a.key, a]));
  const at = new Date(now);
  const seen = new Set<string>();

  for (const f of found) {
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    const existing = openByKey.get(f.key);
    const data = { title: f.title.slice(0, 300), detail: f.detail?.slice(0, 1000) ?? null, href: f.href ?? null, lastSeenAt: at };
    if (existing) await db.alert.update({ where: { id: existing.id }, data });
    else await db.alert.create({ data: { key: f.key, kind: f.kind, openedAt: at, ...data } });
  }
  const cleared = open.filter((a) => !seen.has(a.key)).map((a) => a.id);
  if (cleared.length) await db.alert.updateMany({ where: { id: { in: cleared } }, data: { resolvedAt: at } });
  await db.alert.deleteMany({ where: { resolvedAt: { lt: new Date(now - KEEP_RESOLVED_DAYS * DAY) } } });
  void pushAlerts(); // to the admin's phone, when that's on
  return seen.size;
}

export function openAlerts() {
  return db.alert.findMany({ where: { resolvedAt: null }, orderBy: { openedAt: "desc" } });
}

export function resolvedAlerts(sinceDays = 7) {
  return db.alert.findMany({
    where: { resolvedAt: { gte: new Date(Date.now() - sinceDays * DAY) } },
    orderBy: { resolvedAt: "desc" },
    take: 100,
  });
}

// How often a playlist's channels are synced (playlist → Settings), and when the next sync is due. No database
// here: the scheduler, the status line and the pages all use the same rules.

const HOUR = 3_600_000;

/** The choices on the Settings tab. The default (12) is in prisma/schema.prisma. */
export const SYNC_EVERY = [
  { hours: 6, label: "6 hours" },
  { hours: 12, label: "12 hours (standard)" },
  { hours: 24, label: "24 hours" },
  { hours: 168, label: "week" },
];

/** The chosen hours from the form; undefined (leave it as it is) for anything that isn't one of the choices. */
export function syncEveryFrom(value: unknown): number | undefined {
  return SYNC_EVERY.find((o) => String(o.hours) === value)?.hours;
}

export type SyncTiming = {
  type: "XTREAM" | "M3U";
  syncEveryHours: number;
  lastSyncAt: Date | null;
  lastError: string | null;
  shortListAt: Date | null;
};

/**
 * When the next scheduled sync is due; null means right away. A much shorter list is looked at again without waiting
 * for the interval, and so is an M3U playlist with an error: only a sync checks those, so on a weekly interval the
 * error would stay up for days after the provider is back. (Failed syncs are tried once an hour, see runDueSyncs.)
 */
export function nextSyncAt(s: SyncTiming): Date | null {
  if (!s.lastSyncAt || s.shortListAt || (s.type === "M3U" && s.lastError)) return null;
  return new Date(s.lastSyncAt.getTime() + s.syncEveryHours * HOUR);
}

export function syncIsDue(s: SyncTiming, now = Date.now()): boolean {
  const next = nextSyncAt(s);
  return !next || next.getTime() <= now;
}

/** "Next sync in about 5 hours", for the Overview tab. */
export function nextSyncText(s: SyncTiming, now = Date.now()): string {
  const left = (nextSyncAt(s)?.getTime() ?? 0) - now;
  if (left < HOUR) return "Next sync within the hour";
  const hours = Math.round(left / HOUR);
  if (hours < 48) return `Next sync in about ${hours} hour${hours === 1 ? "" : "s"}`;
  return `Next sync in about ${Math.round(hours / 24)} days`;
}

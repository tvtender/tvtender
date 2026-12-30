// Plain-language "is it me or the provider?" status for a subscription, from data the app already
// keeps: the source's last error, when it was last checked, server URL health and expiry.

export type StatusLevel = "ok" | "problem" | "ended" | "unknown";

export type ServiceStatus = {
  level: StatusLevel;
  headline: string;
  /** Technical detail for the admin only. */
  detail: string | null;
  checkedAt: Date | null;
};

export type StatusInput = {
  type: "XTREAM" | "M3U";
  enabled: boolean;
  expiresAt: Date | null;
  lastError: string | null;
  lastCheckedAt: Date | null;
  lastSyncAt: Date | null;
  syncEveryHours: number;
  urls: { lastOkAt: Date | null; lastError: string | null }[];
};

// Xtream sources are checked hourly and M3U ones only when they sync; allow for some missed runs.
const staleMs = (s: StatusInput) => (s.type === "XTREAM" ? 3 : s.syncEveryHours + 14) * 3_600_000;

const latest = (...dates: (Date | null | undefined)[]) =>
  dates.reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);

/** `contact` is who the viewer should call (the admin's name); null when the viewer is the admin. */
export function serviceStatus(s: StatusInput, contact: string | null, now = new Date()): ServiceStatus {
  const lastUrlOk = latest(...s.urls.map((u) => u.lastOkAt));
  const checkedAt = latest(s.lastCheckedAt, s.lastSyncAt, lastUrlOk);
  const okUrls = s.urls.filter((u) => u.lastOkAt && !u.lastError).length;
  const urlLine = s.type === "XTREAM" && s.urls.length ? `${okUrls} of ${s.urls.length} server URLs answering` : null;
  const detail = (...parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || null;

  if (!s.enabled) {
    return { level: "ended", headline: `This subscription is paused. ${contact ? `Contact ${contact}.` : "Turn it back on under Admin → Playlists."}`, detail: null, checkedAt };
  }
  if (s.expiresAt && s.expiresAt < now) {
    return {
      level: "ended",
     
      headline: `This subscription expired on ${s.expiresAt.toLocaleDateString()}. ${contact ? `Contact ${contact} to renew it.` : "Renew it with the provider."}`,
      detail: null,
      checkedAt,
    };
  }
  // A player reaching the provider after the failed check means it has recovered.
  const recovered = lastUrlOk && (!s.lastCheckedAt || lastUrlOk > s.lastCheckedAt);
  if (s.lastError && !recovered) {
    return {
      level: "problem",
     
      headline: `Your provider is having problems right now. There's nothing to change on your TV${contact ? `, and ${contact} can see this too` : ""}.`,
      detail: detail(s.lastError, urlLine),
      checkedAt,
    };
  }
  if (!checkedAt) {
    return {
      level: "unknown",
     
      headline: "This subscription is still being set up. Check back in a few minutes.",
      detail: "never checked",
      checkedAt,
    };
  }
  if (now.getTime() - checkedAt.getTime() > staleMs(s)) {
    return {
      level: "unknown",
     
      headline: "This subscription hasn't been checked recently. Use \"Check now\" to test it.",
      detail: detail("scheduled checks are overdue: is the app's scheduler running?", urlLine),
      checkedAt,
    };
  }
  return { level: "ok", headline: "Your TV service is working normally.", detail: urlLine, checkedAt };
}

/** "5 minutes ago", "3 hours ago", "2 days ago". */
export function timeAgo(d: Date, now = new Date()): string {
  const mins = Math.max(0, Math.round((now.getTime() - d.getTime()) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

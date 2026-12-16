// Update check: asks GitHub for the newest TV Tender release. Only when an admin clicks "Check for updates" or has
// turned on the monthly check (off by default). It sends nothing about this server beyond the request itself.
// Nothing is installed: the admin updates by running the installer again (README → Updating).
import { db } from "./db";
import { appVersion } from "./version";

const LATEST = process.env.UPDATE_CHECK_URL || "https://api.github.com/repos/tvtender/tvtender/releases/latest";
export const UPDATE_COMMAND = "curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh";

/** Installed with the Windows installer (windows/launcher.mjs says so), not with Docker. */
export const isWindowsInstall = () => process.env.TVTENDER_INSTALL === "windows";

/** The Windows installer of a release (release.yml attaches it): running it over the old one updates in place. */
export const windowsSetupUrl = (version: string) =>
  `https://github.com/tvtender/tvtender/releases/download/v${version}/TVTender-${version}-setup.exe`;
const MONTH_MS = 30 * 24 * 60 * 60_000;

/** 1 when a is newer than b, -1 when older, 0 when the same ("1.10.0" > "1.9.2", "0.9.0" > "0.9.0-rc.2" > "0.9.0-rc.1"). */
export function compareVersions(a: string, b: string): number {
  const [ca, ra] = a.replace(/^v/, "").split("-", 2);
  const [cb, rb] = b.replace(/^v/, "").split("-", 2);
  const pa = ca.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = cb.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0) ? 1 : -1;
  // Same numbers: a pre-release comes before the release itself.
  if (ra === rb) return 0;
  if (!ra) return 1;
  if (!rb) return -1;
  return Math.sign(ra.localeCompare(rb, "en", { numeric: true }));
}

export async function updateState() {
  const row = await db.updateCheck.findUnique({ where: { id: 1 } });
  const current = appVersion().version;
  const latest = row?.latestVersion ?? null;
  return {
    autoCheck: row?.autoCheck ?? false,
    checkedAt: row?.checkedAt ?? null,
    error: row?.error ?? null,
    current,
    latest,
    latestUrl: row?.latestUrl ?? null,
    available: latest != null && compareVersions(latest, current) > 0,
  };
}

/** Asks GitHub now and saves the answer (or why it failed). */
export async function checkForUpdates(): Promise<void> {
  let data: { latestVersion: string | null; latestUrl: string | null; error: string | null };
  try {
    const res = await fetch(LATEST, {
      headers: { accept: "application/vnd.github+json", "user-agent": `TV-Tender/${appVersion().version}` },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const body = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
    const tag = typeof body.tag_name === "string" ? body.tag_name.replace(/^v/, "") : "";
    if (!/^\d+\.\d+\.\d+$/.test(tag)) throw new Error("GitHub's answer had no version");
    const url = typeof body.html_url === "string" && body.html_url.startsWith("https://github.com/") ? body.html_url : null;
    data = { latestVersion: tag, latestUrl: url, error: null };
  } catch (e) {
    const msg = e instanceof Error ? (e.name === "TimeoutError" ? "GitHub didn't answer in 10 seconds" : e.message) : String(e);
    console.warn(`[updates] check failed: ${msg}`);
    // Keep the last known version; only record the failure.
    data = { ...(await db.updateCheck.findUnique({ where: { id: 1 }, select: { latestVersion: true, latestUrl: true } })) ?? { latestVersion: null, latestUrl: null }, error: msg.slice(0, 200) };
  }
  const row = { ...data, checkedAt: new Date() };
  await db.updateCheck.upsert({ where: { id: 1 }, create: { id: 1, ...row }, update: row });
}

/** Scheduler: the monthly check, when an admin turned it on. */
export async function runDueUpdateCheck(): Promise<void> {
  const row = await db.updateCheck.findUnique({ where: { id: 1 }, select: { autoCheck: true, checkedAt: true } });
  if (!row?.autoCheck) return;
  if (row.checkedAt && Date.now() - row.checkedAt.getTime() < MONTH_MS) return;
  await checkForUpdates();
}

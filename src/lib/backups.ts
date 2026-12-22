// Whether backups work. The app doesn't make them (install/backup.sh and windows/launcher.mjs do); they write
// the outcome of each one to BackupStatus.
import { db } from "./db";

export async function backupStatus() {
  const row = await db.backupStatus.findUnique({ where: { id: 1 } });
  if (!row) return null;
  return {
    since: row.since,
    okAt: row.okAt,
    size: row.okBytes == null ? null : fileSize(Number(row.okBytes)),
    /** The last try, when it failed (a backup that works clears it). */
    failedAt: row.failedAt,
  };
}

function fileSize(bytes: number): string {
  return bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

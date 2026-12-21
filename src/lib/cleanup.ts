// Scheduler: rows nobody needs any more, so a small server's database stays small over the years.
import { db } from "./db";

const EVERY_MS = 6 * 3_600_000;
const DAY = 86_400_000;
const SYNC_LOG_DAYS = 30;
/** Newest runs kept per playlist and kind whatever their age: the pages and alerts show the last ones. */
const SYNC_LOG_KEEP = 10;
const AUDIT_DAYS = 365;

let lastAt = 0;

export async function runDueCleanup(now = Date.now()) {
  if (now - lastAt < EVERY_MS) return;
  lastAt = now;
  await db.session.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  await db.auditLog.deleteMany({ where: { createdAt: { lt: new Date(now - AUDIT_DAYS * DAY) } } });
  await db.$executeRaw`
    DELETE FROM "SyncLog" l USING (
      SELECT id FROM (
        SELECT id, "startedAt", row_number() OVER (PARTITION BY "sourceId", type ORDER BY "startedAt" DESC) AS n FROM "SyncLog"
      ) ranked WHERE n > ${SYNC_LOG_KEEP} AND "startedAt" < ${new Date(now - SYNC_LOG_DAYS * DAY)}
    ) old WHERE l.id = old.id`;
}

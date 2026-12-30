// Background channel-sync scheduler. Loaded once at server start from instrumentation.ts.
import { pruneActivity } from "./lib/activity";
import { evaluateAlerts } from "./lib/alerts";
import { runDueCleanup } from "./lib/cleanup";
import { db } from "./lib/db";
import { runDueGuides } from "./lib/epg/refresh";
import { loadGuideSettings } from "./lib/guide-settings";
import { failStaleRuns, runDueChecks, runDueSyncs } from "./lib/sync";
import { runDueUpdateCheck } from "./lib/updates";

if (process.env.NEXT_PHASE !== "phase-production-build" && process.env.DISABLE_SCHEDULER !== "1") {
  // On startup any RUNNING row is from a previous process.
  db.syncLog
    .updateMany({
      where: { status: "RUNNING" },
      data: { status: "ERROR", finishedAt: new Date(), message: "Interrupted (app restarted)" },
    })
    .catch(() => {});

  // Settings saved on Admin → Settings (logo library switch, guide days, ignore words).
  loadGuideSettings().catch((err) => console.error("[settings]", err));

  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await failStaleRuns();
      await runDueSyncs();
      await runDueChecks();
      await runDueGuides();
      await pruneActivity();
      await runDueCleanup();
      await evaluateAlerts();
      await runDueUpdateCheck(); // only when an admin turned on the monthly check
    } catch (err) {
      console.error("[scheduler]", err);
    } finally {
      busy = false;
    }
  };

  setTimeout(tick, 60_000).unref(); // first check a minute after boot
  setInterval(tick, 15 * 60_000).unref();
  // The e2e tests check guide requests more often than the 15-minute tick, so they don't have to wait for it.
  const guideEvery = Number(process.env.GUIDE_CHECK_MS) || 0;
  if (guideEvery) {
    setInterval(async () => {
      if (busy) return;
      busy = true;
      await runDueGuides()
        .catch((err) => console.error("[scheduler]", err))
        .finally(() => (busy = false));
    }, guideEvery).unref();
  }
  console.log("[scheduler] channel + guide scheduler started (checks every 15 min, guides refresh after 12 h, channels as set per playlist, status check hourly)");
}

"use server";

// Admin → Settings: the guide section (days kept, tv-logos library, ignore words) and update checks.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { requestFullGuideRefresh, requestGuideRefresh } from "@/lib/epg/refresh";
import { clampDays, guideSettings, loadGuideSettings, parseIgnoreWords } from "@/lib/guide-settings";
import { checkForUpdates } from "@/lib/updates";

export async function saveGuideSettings(formData: FormData) {
  const admin = await requireAdmin();
  const days = Number(formData.get("guideDays"));
  if (!Number.isFinite(days) || days < 1) redirect("/admin/settings?error=days#guide");
  const next = {
    guideDays: clampDays(days),
    logoLibrary: formData.get("logoLibrary") === "on",
    namedGuides: formData.get("namedGuides") === "on",
    ignoreWords: parseIgnoreWords(String(formData.get("words") ?? "")),
  };
  const before = await guideSettings();
  await db.guideSettings.upsert({ where: { id: 1 }, create: { id: 1, ...next }, update: next });
  const changed =
    before.guideDays !== next.guideDays ||
    before.logoLibrary !== next.logoLibrary ||
    before.namedGuides !== next.namedGuides ||
    JSON.stringify(before.ignoreWords) !== JSON.stringify(next.ignoreWords);
  await loadGuideSettings();
  if (changed) {
    await audit(admin.userId, "settings.guide", undefined, next);
    const sources = await db.source.findMany({ where: { enabled: true }, select: { id: true } });
    // More or fewer days to keep changes the programmes stored, not just the matching: a full refresh.
    if (before.guideDays !== next.guideDays) await requestFullGuideRefresh(sources.map((s) => s.id));
    else for (const s of sources) await requestGuideRefresh(s.id);
  }
  revalidatePath("/admin/settings");
  revalidatePath("/admin/guides");
  redirect(`/admin/settings?ok=${changed ? "guide" : "guideSame"}#guide`);
}

/** Settings → Updates → "Check for updates". */
export async function checkUpdatesNow() {
  await requireAdmin();
  await checkForUpdates();
  revalidatePath("/admin", "layout");
  redirect("/admin/settings?ok=checked#updates");
}

/** Settings → Updates → "Check automatically once a month". Turning it on checks straight away. */
export async function saveAutoCheck(formData: FormData) {
  const admin = await requireAdmin();
  const autoCheck = formData.get("autoCheck") === "on";
  const before = await db.updateCheck.findUnique({ where: { id: 1 }, select: { autoCheck: true } });
  if ((before?.autoCheck ?? false) === autoCheck) redirect("/admin/settings?ok=updatesSame#updates");
  await db.updateCheck.upsert({ where: { id: 1 }, create: { id: 1, autoCheck }, update: { autoCheck } });
  await audit(admin.userId, "settings.updates", undefined, { autoCheck });
  if (autoCheck) await checkForUpdates();
  revalidatePath("/admin", "layout");
  redirect(`/admin/settings?ok=${autoCheck ? "autoOn" : "autoOff"}#updates`);
}

/** Settings → TV Tender apps → "Use TV Tender apps". Turning it off cancels every unused setup code. */
export async function saveTvApps(formData: FormData) {
  const admin = await requireAdmin();
  const tvApps = formData.get("tvApps") === "on";
  const before = await db.appSettings.findUnique({ where: { id: 1 }, select: { tvApps: true } });
  if ((before?.tvApps ?? false) === tvApps) redirect("/admin/settings?ok=appsSame#apps");
  await db.appSettings.upsert({ where: { id: 1 }, create: { id: 1, tvApps }, update: { tvApps } });
  if (!tvApps) {
    await db.playerLogin.updateMany({
      where: { appCodeHash: { not: null } },
      data: { appCodeHash: null, appCodeEnc: null, appCodeExpiresAt: null },
    });
  }
  await audit(admin.userId, "settings.apps", undefined, { tvApps });
  revalidatePath("/admin/settings");
  revalidatePath("/admin/users");
  redirect(`/admin/settings?ok=${tvApps ? "appsOn" : "appsOff"}#apps`);
}

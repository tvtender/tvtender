"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ALERT_DEFAULTS, ALERT_LIMITS, evaluateAlerts } from "@/lib/alerts";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";

export async function checkAlertsNow() {
  await requireAdmin();
  await evaluateAlerts();
  revalidatePath("/admin");
  redirect("/admin/alerts?ok=checked");
}

/** Per-login switch: spare devices that sit unused shouldn't raise idle alerts. */
export async function setIdleAlerts(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const on = formData.get("on") === "1";
  await db.playerLogin.update({ where: { id }, data: { idleAlerts: on } });
  await audit(admin.userId, "player_login.idleAlerts", id, { on });
  await evaluateAlerts();
  revalidatePath("/admin/users");
  revalidatePath("/admin/alerts");
  revalidatePath("/admin");
}

/** Alert rules from the settings form on Admin -> Alerts. */
export async function saveAlertSettings(formData: FormData) {
  const admin = await requireAdmin();
  const on = (k: string) => formData.get(k) === "on";
  const num = (k: keyof typeof ALERT_LIMITS) => {
    const [min, max] = ALERT_LIMITS[k];
    const v = Math.round(Number(formData.get(k)));
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : ALERT_DEFAULTS[k];
  };
  const data = {
    sourceErrors: on("sourceErrors"),
    sourceGraceHours: num("sourceGraceHours"),
    guideFailing: on("guideFailing"),
    guideFailures: num("guideFailures"),
    expiring: on("expiring"),
    expiryDays: num("expiryDays"),
    mirrorDown: on("mirrorDown"),
    idleDevices: on("idleDevices"),
    idleDays: num("idleDays"),
    streamsFull: on("streamsFull"),
    backupOld: on("backupOld"),
    backupDays: num("backupDays"),
    playback: on("playback"),
  };
  await db.alertSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
  await audit(admin.userId, "alerts.settings", undefined, data);
  await evaluateAlerts();
  revalidatePath("/admin", "layout");
  revalidatePath("/admin/settings");
  redirect("/admin/settings?ok=alerts#alerts");
}

"use server";

// Settings → Phone notifications (lib/notify.ts).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { DEFAULT_SERVER, markOpenAsKnown, newTopic, notifySettings, saveNotify, sendNtfy } from "@/lib/notify";
import { rateLimit } from "@/lib/ratelimit";

/** The server's address without a path, or null when it isn't one. */
function serverFrom(v: string): string | null {
  if (!v.trim()) return DEFAULT_SERVER;
  try {
    const u = new URL(v.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

export async function saveNotifySettings(formData: FormData) {
  const admin = await requireAdmin();
  const before = await notifySettings();
  const server = serverFrom(String(formData.get("server") ?? ""));
  if (!server) redirect("/admin/settings?error=ntfyServer#phone");
  const token = String(formData.get("token") ?? "").trim();
  const enabled = formData.get("enabled") === "on";
  const data = { enabled, server, details: formData.get("details") === "on", resolved: formData.get("resolved") === "on" };
  // A token belongs to its server: never sent to another one.
  const changed = server !== before.server;
  await saveNotify({ ...data, ...(token ? { token } : changed ? { token: null } : {}), ...(before.topic ? {} : { topic: newTopic() }) });
  if (enabled && !before.enabled) await markOpenAsKnown();
  await audit(admin.userId, "settings.notify", undefined, data);
  revalidatePath("/admin/settings");
  redirect(`/admin/settings?ok=${enabled ? (before.enabled ? "ntfy" : "ntfyOn") : "ntfyOff"}#phone`);
}

/** The old topic is simply not used any more: phones subscribed to it get nothing new. */
export async function newNotifyTopic() {
  const admin = await requireAdmin();
  await saveNotify({ topic: newTopic() });
  await audit(admin.userId, "settings.notify_topic");
  revalidatePath("/admin/settings");
  redirect("/admin/settings?ok=ntfyTopic#phone");
}

export async function sendTestNotification() {
  const admin = await requireAdmin();
  if (!rateLimit(`ntfy-test:${admin.userId}`, 10, 10 * 60_000)) redirect("/admin/settings?error=ntfyRate#phone");
  await sendNtfy(await notifySettings(), { title: "TV Tender", message: "It works: alerts will arrive here.", tags: ["tv"] });
  revalidatePath("/admin/settings");
  redirect("/admin/settings?ok=ntfyTest#phone");
}

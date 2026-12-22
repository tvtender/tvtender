"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { requestGuideRefresh } from "@/lib/epg/refresh";

/** Hides one channel from the playlist's TVs, or shows it again. Syncs keep the choice. */
async function save(id: string, hidden: boolean): Promise<string> {
  const admin = await requireAdmin();
  const channel = await db.channel.update({ where: { id }, data: { hidden }, select: { sourceId: true, name: true } });
  // Hidden channels get no guide, so one that's back needs its programs loaded.
  if (!hidden) await requestGuideRefresh(channel.sourceId);
  await audit(admin.userId, hidden ? "channel.hide" : "channel.show", id, { name: channel.name });
  return channel.sourceId;
}

/** From a row: the page isn't made again, so the row can stay in place with its Undo. */
export async function setChannelHidden(id: string, hidden: boolean): Promise<boolean> {
  await save(String(id), hidden === true);
  return true;
}

/** "Show" on the Hidden tab. */
export async function showChannel(formData: FormData) {
  const sourceId = await save(String(formData.get("id") ?? ""), false);
  revalidatePath(`/admin/sources/${sourceId}/guide`);
}

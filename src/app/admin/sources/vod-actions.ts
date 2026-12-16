"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { refreshVodCategories } from "@/lib/vod";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** The playlist's Films & series switch. Players also need their own switch on (setPlayerVod). */
export async function setVodEnabled(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const on = formData.get("on") === "1";
  const source = await db.source.findUniqueOrThrow({ where: { id: sourceId }, select: { type: true } });
  // Only Xtream playlists have films and series; a plain M3U playlist has no API behind it.
  if (source.type !== "XTREAM") redirect(`/admin/sources/${sourceId}?error=vodtype#films`);
  await db.source.update({ where: { id: sourceId }, data: { vodEnabled: on } });
  await audit(admin.userId, "source.vodEnabled", sourceId, { on });
  // The picker shouldn't wait for the next channel sync: read the lists now. A list that fails is retried by the next sync.
  if (on) await refreshVodCategories(sourceId).catch((err) => console.error("[vod] categories after switch on:", err));
  revalidatePath(`/admin/sources/${sourceId}`);
  revalidatePath(`/admin/sources/${sourceId}/players`);
  redirect(`/admin/sources/${sourceId}?ok=${on ? "vodOn" : "vodOff"}#films`);
}

/** A player's own Films & series switch, on the playlist's Players tab. */
export async function setPlayerVod(formData: FormData) {
  const admin = await requireAdmin();
  const id = str(formData, "id");
  const sourceId = str(formData, "sourceId");
  const on = formData.get("on") === "1";
  await db.playerLogin.update({ where: { id }, data: { vodEnabled: on } });
  await audit(admin.userId, "player_login.vodEnabled", id, { on });
  revalidatePath(`/admin/sources/${sourceId}/players`);
  revalidatePath(`/admin/sources/${sourceId}`);
}

/** Turns films & series on for every working player on the playlist (the Overview card and the Players tab). */
export async function setAllPlayersVod(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const res = await db.playerLogin.updateMany({ where: { sourceId, revokedAt: null, vodEnabled: false }, data: { vodEnabled: true } });
  await audit(admin.userId, "player_login.vodEnabled", sourceId, { on: true, all: true, count: res.count });
  revalidatePath(`/admin/sources/${sourceId}/players`);
  revalidatePath(`/admin/sources/${sourceId}`);
  redirect(str(formData, "back") === "players" ? `/admin/sources/${sourceId}/players?ok=vodAll` : `/admin/sources/${sourceId}?ok=vodAll#films`);
}

/** One film or series category shown or hidden, from the picker. */
export async function toggleVodCategory(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "id");
  const cat = await db.vodCategory.findUniqueOrThrow({ where: { id } });
  await db.vodCategory.update({ where: { id }, data: { hidden: !cat.hidden } });
  revalidatePath(`/admin/sources/${cat.sourceId}/vod`);
}

/**
 * Shows or hides every category of one kind that matches the picker's search (all of them without one).
 * The search is applied here again rather than trusting a list of ids from the page.
 */
export async function setVodCategoriesHidden(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const series = str(formData, "kind") === "series";
  const kind = series ? "SERIES" : "FILM";
  const hidden = formData.get("hidden") === "1";
  const q = str(formData, "q");
  const terms = q.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean);
  const res = await db.vodCategory.updateMany({
    where: {
      sourceId,
      kind,
      hidden: !hidden,
      ...(terms.length ? { OR: terms.map((t) => ({ name: { contains: t, mode: "insensitive" as const } })) } : {}),
    },
    data: { hidden },
  });
  await audit(admin.userId, "vod.categories", sourceId, { kind, hidden, count: res.count, search: q.slice(0, 100) });
  revalidatePath(`/admin/sources/${sourceId}/vod`);
  const params = new URLSearchParams({ kind: series ? "series" : "films", n: String(res.count), done: hidden ? "hidden" : "shown" });
  if (q) params.set("q", q);
  redirect(`/admin/sources/${sourceId}/vod?${params}`);
}

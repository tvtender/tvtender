"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { PRO_TEAM_LEAGUES, teamOptions } from "@/lib/team-logos";

const VALID = new Set(PRO_TEAM_LEAGUES.flatMap((l) => teamOptions(l).map((t) => t.id)));

/** Settings form on Admin → Sports. */
export async function saveSportsSettings(formData: FormData) {
  const admin = await requireAdmin();
  const data = {
    eventGuide: formData.get("eventGuide") === "on",
    favoriteTeams: [...new Set(formData.getAll("team").map(String))].filter((t) => VALID.has(t)),
  };
  await db.sportsSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
  await audit(admin.userId, "sports.settings", undefined, data);
  revalidatePath("/admin/sports");
  const source = String(formData.get("source") ?? "");
  redirect(`/admin/sports?${source ? `source=${encodeURIComponent(source)}&` : ""}ok=saved`);
}

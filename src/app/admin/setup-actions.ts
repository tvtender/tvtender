"use server";

// Setup links for a TV (/tv/<token>), and the steps of "Set up your first TV" on Home.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { makeSetupLink, NO_APP_CODE, NO_SETUP_LINK } from "@/lib/setup-link";
import { isSkippable } from "@/lib/first-setup";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function backTo(formData: FormData, login: { id: string; userId: string }, ok: string): never {
  if (str(formData, "back") === "home") {
    revalidatePath("/admin");
    redirect("/admin");
  }
  redirect(`/admin/users?ok=${ok}&tv=${login.id}#user-${login.userId}`);
}

export async function createSetupLink(formData: FormData) {
  const admin = await requireAdmin();
  const login = await makeSetupLink(str(formData, "id"));
  await audit(admin.userId, "player_login.setup_link", login.id);
  backTo(formData, login, "setupLink");
}

/** The link, and the TV Tender Player code it showed. */
export async function cancelSetupLink(formData: FormData) {
  const admin = await requireAdmin();
  const login = await db.playerLogin.update({ where: { id: str(formData, "id") }, data: { ...NO_SETUP_LINK, ...NO_APP_CODE }, select: { id: true, userId: true } });
  await audit(admin.userId, "player_login.setup_link_cancel", login.id);
  backTo(formData, login, "setupLinkCancelled");
}

/** Home, "Who is it for?": a person without a website login, like Add person on People. */
export async function addFirstPerson(formData: FormData) {
  const admin = await requireAdmin();
  const name = str(formData, "name").slice(0, 100);
  if (!name) redirect("/admin");
  const user = await db.user.create({ data: { name, role: "USER", passwordHash: null, profiles: { create: { name } } } });
  await audit(admin.userId, "user.create", user.id, { managed: true, name });
  revalidatePath("/admin");
  redirect("/admin");
}

/** Home: "Keep everything", "It's my own TV" and "Hide this". */
export async function skipSetupStep(formData: FormData) {
  await requireAdmin();
  const step = str(formData, "step");
  if (isSkippable(step)) {
    const row = await db.appSettings.findUnique({ where: { id: 1 }, select: { setupSkipped: true } });
    const setupSkipped = [...new Set([...(row?.setupSkipped ?? []), step])];
    await db.appSettings.upsert({ where: { id: 1 }, create: { id: 1, setupSkipped }, update: { setupSkipped } });
  }
  revalidatePath("/admin");
  redirect("/admin");
}

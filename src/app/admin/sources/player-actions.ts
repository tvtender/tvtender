"use server";

import { revalidatePath } from "next/cache";
import { carriedParam, carryFixes } from "@/lib/carry-fixes";
import { keepTvIds, snapshotTvIds, tvIdsParam } from "@/lib/tv-ids";
import { relinkLists } from "@/lib/channel-list";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { categoryGroup } from "@/lib/categories";
import { encryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { requestGuideRefresh } from "@/lib/epg/refresh";
import { isSyncRunning, startChannelSync } from "@/lib/sync";
import { generatePlayerPassword, generatePlayerUsername } from "@/lib/player";
import { makeSetupLink, NO_SETUP_LINK } from "@/lib/setup-link";
import { userLabel } from "@/lib/users";
import { CODE_DAYS, newSetupCode, normalizeSetupCode, setupCodeHash, tvAppsOn } from "@/lib/tv-apps";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

// ---------- Player logins ----------

export async function createPlayerLogin(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const name = str(formData, "name").slice(0, 60) || "TV";
  const userId = str(formData, "userId");
  const source = await db.source.findUniqueOrThrow({ where: { id: sourceId }, include: { owner: true } });
  // Players belong to a person. From People, picking an unassigned playlist gives it to that person;
  // from the playlist's own page an unassigned playlist must be given to someone first.
  let owner = source.owner;
  let claimed = false;
  if (!owner && userId) {
    const n = await db.source.updateMany({ where: { id: sourceId, ownerUserId: null }, data: { ownerUserId: userId } });
    if (n.count === 0) redirect(`/admin/users?error=move#user-${userId}`);
    await db.playerLogin.deleteMany({ where: { sourceId, revokedAt: { not: null } } });
    await audit(admin.userId, "source.assign", sourceId, { from: null, to: userId, via: "player" });
    owner = await db.user.findUniqueOrThrow({ where: { id: userId } });
    claimed = true;
  }
  if (!owner) redirect(`/admin/sources/${sourceId}?error=unassigned#owner`);
  if (userId && owner.id !== userId) redirect(`/admin/users?error=move#user-${userId}`);

  const login = await db.playerLogin.create({
    data: {
      userId: owner.id,
      sourceId,
      name,
      username: await generatePlayerUsername(userLabel(owner)),
      passwordEnc: encryptSecret(generatePlayerPassword()),
      // A new player gets films & series when its playlist has them on, so nobody has to find the player's own switch.
      vodEnabled: source.type === "XTREAM" && source.vodEnabled,
    },
  });
  await audit(admin.userId, "player_login.create", login.id, { sourceId, name });
  if (claimed) {
    revalidatePath("/admin/sources");
    revalidatePath("/admin");
  }
  if (str(formData, "back") === "home") {
    // "Set up your first TV" on Home goes straight on to connecting it.
    await makeSetupLink(login.id);
    revalidatePath("/admin");
    redirect("/admin");
  }
  if (str(formData, "back") === "users") redirect(`/admin/users?ok=${claimed ? "tvClaimed" : "tv"}&tv=${login.id}#user-${owner.id}`);
  redirect(`/admin/sources/${sourceId}/players?ok=login`);
}

export async function revokePlayerLogin(formData: FormData) {
  const admin = await requireAdmin();
  const id = str(formData, "id");
  const login = await db.playerLogin.update({ where: { id }, data: { revokedAt: new Date(), ...NO_SETUP_LINK } });
  await audit(admin.userId, "player_login.revoke", id);
  revalidatePath(`/admin/sources/${login.sourceId}`);
  revalidatePath("/admin/users");
}

export async function deletePlayerLogin(formData: FormData) {
  const admin = await requireAdmin();
  const id = str(formData, "id");
  const login = await db.playerLogin.delete({ where: { id } });
  await audit(admin.userId, "player_login.delete", id);
  revalidatePath(`/admin/sources/${login.sourceId}`);
}

/**
 * Points a player login at another of its person's playlists, or at an unassigned one, which then
 * becomes theirs. The username and password stay the same, so the TV app keeps working without being
 * set up again (it just reloads the channel list).
 */
export async function movePlayerLogin(formData: FormData) {
  const admin = await requireAdmin();
  const id = str(formData, "id");
  const to = str(formData, "sourceId");
  const back = ["from", "users"].includes(str(formData, "back")) ? str(formData, "back") : "to";
  const login = await db.playerLogin.findUniqueOrThrow({ where: { id }, select: { id: true, userId: true, sourceId: true, name: true } });
  const target = await db.source.findUnique({ where: { id: to }, select: { id: true, ownerUserId: true } });
  const fail = (): never =>
    redirect(back === "users" ? `/admin/users?error=move#user-${login.userId}` : `/admin/sources/${login.sourceId}/players?error=move`);
  // Logins belong to their person, so they point only at that person's playlists. An unassigned
  // playlist is claimed for the person on the way: picking it for their TV gives it to them.
  if (!target || (target.ownerUserId !== null && target.ownerUserId !== login.userId)) return fail();
  let claimed = false;
  let fixes: string | null = null;
  let ids: string | null = null;
  if (target.id !== login.sourceId) {
    // The ids the TV sees now, so its favourites can follow it (taken before it points elsewhere).
    const snap = await snapshotTvIds(id).catch((err) => (console.error("[tv ids]", err), []));
    if (target.ownerUserId === null) {
      claimed = await db.$transaction(async (tx) => {
        // Only if it's still unassigned (someone may have given it away meanwhile).
        const n = await tx.source.updateMany({ where: { id: target.id, ownerUserId: null }, data: { ownerUserId: login.userId } });
        if (n.count === 0) return false;
        await tx.playerLogin.deleteMany({ where: { sourceId: target.id, revokedAt: { not: null } } });
        await tx.playerLogin.update({ where: { id }, data: { sourceId: target.id } });
        return true;
      });
      if (!claimed) return fail();
      await audit(admin.userId, "source.assign", target.id, { from: null, to: login.userId, via: "player" });
    } else {
      await db.playerLogin.update({ where: { id }, data: { sourceId: target.id } });
    }
    await audit(admin.userId, "player_login.move", id, { name: login.name, from: login.sourceId, to: target.id });
    // The admin's fixes on the old playlist come along (fills blanks only; never fails the move).
    fixes = carriedParam(await carryFixes(login.sourceId, target.id).catch((err) => (console.error("[fixes]", err), null)));
    // Its own channel list, if any, is matched to the new playlist's channels by name.
    await relinkLists(target.id, [id]).catch((err) => console.error("[lists]", err));
    // The new playlist's matching channels keep their old ids on this TV.
    ids = tvIdsParam(await keepTvIds(id, target.id, snap).catch((err) => (console.error("[tv ids]", err), null)));
  }
  revalidatePath(`/admin/sources/${login.sourceId}`);
  revalidatePath(`/admin/sources/${target.id}`);
  revalidatePath("/admin/users");
  revalidatePath("/admin/sources");
  revalidatePath("/admin");
  const ok = `${claimed ? "movedClaimed" : "moved"}${fixes ? `&fixes=${fixes}` : ""}${ids ? `&ids=${ids}` : ""}`;
  if (back === "users") redirect(`/admin/users?ok=${ok}#user-${login.userId}`);
  redirect(`/admin/sources/${back === "from" ? login.sourceId : target.id}/players?ok=${ok}`);
}

// ---------- Categories ----------

/**
 * "Don't import": the categories stay listed (hidden) but their channels are deleted now and skipped by
 * every sync. Own-list entries for those channels show as missing until the category is imported again.
 */
async function skipCategories(sourceId: string, ids: string[]) {
  if (!ids.length) return 0;
  const [res] = await db.$transaction([
    db.category.updateMany({ where: { sourceId, id: { in: ids } }, data: { hidden: true, skipped: true } }),
    db.channel.deleteMany({ where: { sourceId, categoryId: { in: ids } } }),
  ]);
  // A sync already under way read the old choices and may write these channels back: run it again.
  if (isSyncRunning(sourceId)) startChannelSync(sourceId, true);
  return res.count;
}

/** Shows categories, importing the ones that weren't (their channels arrive with a sync started now). */
async function showCategories(sourceId: string, ids: string[]) {
  if (!ids.length) return 0;
  const imported = await db.category.count({ where: { sourceId, id: { in: ids }, skipped: true } });
  const res = await db.category.updateMany({ where: { sourceId, id: { in: ids } }, data: { hidden: false, skipped: false } });
  if (imported) startChannelSync(sourceId, true);
  return res.count;
}

/** "Don't import any hidden category": the one-click clean-up. */
export async function skipHiddenCategories(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const ids = (await db.category.findMany({ where: { sourceId, hidden: true, skipped: false }, select: { id: true } })).map((c) => c.id);
  const count = await skipCategories(sourceId, ids);
  await audit(admin.userId, "categories.skip", sourceId, { scope: "hidden", count });
  await requestGuideRefresh(sourceId);
  redirect(`/admin/sources/${sourceId}/categories?ok=${count}&did=skip`);
}

/**
 * Bulk show/hide/don't import. Optional `group` limits it to one group code (e.g. US); `q` is a comma-separated
 * keyword filter. scope: "matching" (group + q), "others" (in the group/source but NOT matching q), "all".
 */
export async function bulkCategories(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const q = str(formData, "q");
  const group = str(formData, "group");
  const mode = str(formData, "mode");
  const hidden = mode !== "show";
  const scope = str(formData, "scope");
  const terms = q.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean);
  const matches = (name: string) => terms.length === 0 || terms.some((t) => name.toLowerCase().includes(t));

  const cats = await db.category.findMany({ where: { sourceId }, select: { id: true, name: true } });
  const ids = cats
    .filter((c) => !group || categoryGroup(c.name) === group)
    .filter((c) => (scope === "others" ? terms.length > 0 && !matches(c.name) : scope === "all" || matches(c.name)))
    .map((c) => c.id);
  const count =
    mode === "skip"
      ? await skipCategories(sourceId, ids)
      : mode === "show"
        ? await showCategories(sourceId, ids)
        : (await db.category.updateMany({ where: { sourceId, id: { in: ids } }, data: { hidden: true } })).count;
  await audit(admin.userId, "categories.bulk", sourceId, { q, group, hidden, mode, scope, count });
  await requestGuideRefresh(sourceId);
  const back = new URLSearchParams({
    ...(group ? { group } : {}),
    ...(q ? { q } : {}),
    ok: String(count),
    ...(mode === "skip" ? { did: "skip" } : {}),
  });
  redirect(`/admin/sources/${sourceId}/categories?${back}`);
}

/** Group picker save: groups newly ticked are shown in full, groups newly unticked are hidden. */
export async function applyCategoryGroups(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const show = new Set(formData.getAll("show").map(String));
  const was = new Set(formData.getAll("was").map(String));

  const cats = await db.category.findMany({ where: { sourceId }, select: { id: true, name: true } });
  const toShow: string[] = [];
  const toHide: string[] = [];
  for (const c of cats) {
    const g = categoryGroup(c.name);
    if (show.has(g) && !was.has(g)) toShow.push(c.id);
    else if (!show.has(g) && was.has(g)) toHide.push(c.id);
  }
  await showCategories(sourceId, toShow);
  await db.category.updateMany({ where: { id: { in: toHide } }, data: { hidden: true } });
  await audit(admin.userId, "categories.groups", sourceId, { show: [...show], shown: toShow.length, hidden: toHide.length });
  await requestGuideRefresh(sourceId);
  redirect(`/admin/sources/${sourceId}/categories?ok=${toShow.length + toHide.length}`);
}

export async function toggleCategory(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "id");
  const cat = await db.category.findUniqueOrThrow({ where: { id } });
  if (cat.hidden) await showCategories(cat.sourceId, [id]);
  else await db.category.update({ where: { id }, data: { hidden: true } });
  await requestGuideRefresh(cat.sourceId);
  revalidatePath(`/admin/sources/${cat.sourceId}/categories`);
}

/** One category to "Don't import". */
export async function skipCategory(formData: FormData) {
  const admin = await requireAdmin();
  const id = str(formData, "id");
  const cat = await db.category.findUniqueOrThrow({ where: { id } });
  await skipCategories(cat.sourceId, [id]);
  await audit(admin.userId, "categories.skip", cat.sourceId, { name: cat.name });
  await requestGuideRefresh(cat.sourceId);
  revalidatePath(`/admin/sources/${cat.sourceId}/categories`);
}

/** New categories start visible, hidden, or not imported. */
export async function setNewCategories(formData: FormData) {
  await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const value = str(formData, "value");
  await db.source.update({
    where: { id: sourceId },
    data: { hideNewCategories: value === "hidden", skipNewCategories: value === "skip" },
  });
  revalidatePath(`/admin/sources/${sourceId}/categories`);
}

// ---------- TV Tender app setup codes (Settings → TV Tender apps) ----------

/** People → player details → "Create setup code" (or "New code"): replaces any code the player had. */
export async function createAppCode(formData: FormData) {
  const admin = await requireAdmin();
  const id = str(formData, "id");
  if (!(await tvAppsOn())) redirect("/admin/users?error=appsOff");
  const code = newSetupCode();
  const login = await db.playerLogin.update({
    where: { id, revokedAt: null },
    data: {
      appCodeHash: setupCodeHash(normalizeSetupCode(code)!),
      appCodeEnc: encryptSecret(code),
      appCodeExpiresAt: new Date(Date.now() + CODE_DAYS * 86_400_000),
    },
    select: { id: true, userId: true },
  });
  await audit(admin.userId, "player_login.app_code", login.id);
  redirect(`/admin/users?ok=appCode&tv=${login.id}#user-${login.userId}`);
}

/** People → player details → "Cancel code". */
export async function cancelAppCode(formData: FormData) {
  const admin = await requireAdmin();
  const id = str(formData, "id");
  const login = await db.playerLogin.update({
    where: { id },
    data: { appCodeHash: null, appCodeEnc: null, appCodeExpiresAt: null },
    select: { id: true, userId: true },
  });
  await audit(admin.userId, "player_login.app_code_cancel", login.id);
  redirect(`/admin/users?ok=appCodeCancelled&tv=${login.id}#user-${login.userId}`);
}

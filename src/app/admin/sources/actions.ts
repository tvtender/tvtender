"use server";

import { revalidatePath } from "next/cache";
import { carriedParam, carryFixes } from "@/lib/carry-fixes";
import { keepTvIds, snapshotTvIds } from "@/lib/tv-ids";
import { relinkLists } from "@/lib/channel-list";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { startChannelSync, testSource } from "@/lib/sync";
import { syncEveryFrom } from "@/lib/sync-interval";
import { parseServerInput } from "@/lib/xtream";

const MAX_URLS = 20;

/** One server URL (or pasted M3U link) per line. Returns base URLs + any credentials found. */
function parseUrlList(text: string) {
  const urls: string[] = [];
  let username: string | undefined;
  let password: string | undefined;
  for (const line of text.split(/[\r\n]+/)) {
    const parsed = parseServerInput(line.replace(/\(.*?\)/g, "").trim()); // drop notes like "(work with all VPN)"
    if (!parsed) continue;
    if (!urls.includes(parsed.url)) urls.push(parsed.url);
    username ??= parsed.username;
    password ??= parsed.password;
  }
  return { urls: urls.slice(0, MAX_URLS), username, password };
}

/** Owner from the form: blank means unassigned (null); "bad" when the user doesn't exist. */
async function ownerFrom(formData: FormData): Promise<string | null | "bad"> {
  const id = String(formData.get("ownerUserId") ?? "").trim();
  if (!id) return null;
  return (await db.user.findUnique({ where: { id }, select: { id: true } })) ? id : "bad";
}

export async function createSource(formData: FormData) {
  const admin = await requireAdmin();
  const ownerUserId = await ownerFrom(formData);
  const name = String(formData.get("name") ?? "").trim().slice(0, 80) || "Xtream";
  const parsed = parseUrlList(String(formData.get("urls") ?? ""));
  const username = String(formData.get("username") ?? "").trim() || parsed.username;
  const password = String(formData.get("password") ?? "") || parsed.password;

  if (ownerUserId === "bad") redirect("/admin/sources?error=owner#add-source");
  if (parsed.urls.length === 0) redirect("/admin/sources?error=urls#add-source");
  if (!username || !password) redirect("/admin/sources?error=credentials#add-source");

  const source = await db.source.create({
    data: {
      ownerUserId,
      name,
      notes: notesFrom(formData),
      username,
      passwordEnc: encryptSecret(password),
      urls: { create: parsed.urls.map((url, priority) => ({ url, priority })) },
      epgSources: { create: { name: `${name} guide` } },
    },
  });
  await audit(admin.userId, "source.create", source.id, { ownerUserId, name, urls: parsed.urls.length });

  const test = await testSource(source.id);
  if (test.ok) startChannelSync(source.id);
  redirect(`/admin/sources/${source.id}?${test.ok ? "ok=created" : "error=test"}`);
}

/** Admin notes from the form: trimmed, capped, empty means none. */
function notesFrom(formData: FormData): string | null {
  const v = String(formData.get("notes") ?? "").replace(/\r\n/g, "\n").trim().slice(0, 2000);
  return v || null;
}

function parsePlaylistUrl(input: string): URL | null {
  try {
    const u = new URL(input.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

/**
 * M3U / M3U Plus / M3U8 playlist by URL. A provider "get.php?username=…&password=…" link is an
 * Xtream login in disguise: it's added as Xtream Codes when that login works (better guide and
 * catch-up), and as a plain playlist otherwise.
 */
export async function createPlaylistSource(formData: FormData) {
  const admin = await requireAdmin();
  const ownerUserId = await ownerFrom(formData);
  const name = String(formData.get("name") ?? "").trim().slice(0, 80) || "Playlist";
  const url = parsePlaylistUrl(String(formData.get("url") ?? ""));
  const maxConnections = Number(formData.get("maxConnections"));

  if (ownerUserId === "bad") redirect("/admin/sources?error=owner&type=m3u#add-source");
  if (!url) redirect("/admin/sources?error=playlisturl&type=m3u#add-source");

  const xtream = parseServerInput(url.toString());
  if (/\/get\.php$/i.test(url.pathname) && xtream?.username && xtream.password && formData.get("plain") !== "on") {
    const asXtream = await db.source.create({
      data: {
        ownerUserId,
        name,
        notes: notesFrom(formData),
        username: xtream.username,
        passwordEnc: encryptSecret(xtream.password),
        urls: { create: [{ url: xtream.url, priority: 0 }] },
        epgSources: { create: { name: `${name} guide` } },
      },
    });
    const test = await testSource(asXtream.id);
    if (test.ok) {
      await audit(admin.userId, "source.create", asXtream.id, { ownerUserId, name, type: "XTREAM", from: "m3u" });
      startChannelSync(asXtream.id);
      redirect(`/admin/sources/${asXtream.id}?ok=createdXtream`);
    }
    await db.source.delete({ where: { id: asXtream.id } }); // fall through to a plain playlist
  }

  const source = await db.source.create({
    data: {
      ownerUserId,
      name,
      notes: notesFrom(formData),
      type: "M3U",
      username: "",
      passwordEnc: encryptSecret(""),
      playlistUrlEnc: encryptSecret(url.toString()),
      maxConnections: Number.isSafeInteger(maxConnections) && maxConnections > 0 ? Math.min(maxConnections, 99) : null,
    },
  });
  await audit(admin.userId, "source.create", source.id, { ownerUserId, name, type: "M3U" });
  const test = await testSource(source.id);
  if (test.ok) startChannelSync(source.id);
  redirect(`/admin/sources/${source.id}?${test.ok ? "ok=created" : "error=test"}`);
}

export async function updateSource(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const syncEveryHours = syncEveryFrom(formData.get("syncEveryHours"));
  const kind = await db.source.findUniqueOrThrow({ where: { id }, select: { type: true, name: true } });
  if (kind.type === "M3U") {
    const raw = String(formData.get("url") ?? "").trim();
    const url = raw ? parsePlaylistUrl(raw) : null;
    if (raw && !url) redirect(`/admin/sources/${id}/settings?error=playlisturl`);
    const max = Number(formData.get("maxConnections"));
    await db.source.update({
      where: { id },
      data: {
        name: name || kind.name,
        notes: notesFrom(formData),
        enabled: formData.get("enabled") === "on",
        syncEveryHours,
        maxConnections: Number.isSafeInteger(max) && max > 0 ? Math.min(max, 99) : null,
        ...(url ? { playlistUrlEnc: encryptSecret(url.toString()) } : {}),
      },
    });
    await audit(admin.userId, "source.update", id, { type: "M3U", urlChanged: !!url, syncEveryHours });
    redirect(`/admin/sources/${id}/settings?ok=saved`);
  }
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const enabled = formData.get("enabled") === "on";
  const parsed = parseUrlList(String(formData.get("urls") ?? ""));
  if (parsed.urls.length === 0) redirect(`/admin/sources/${id}/settings?error=urls`);

  const existing = await db.source.findUniqueOrThrow({ where: { id }, include: { urls: true } });
  const keep = new Map(existing.urls.map((u) => [u.url, u]));

  await db.$transaction([
    db.source.update({
      where: { id },
      data: {
        name: name || existing.name,
        notes: notesFrom(formData),
        username: username || existing.username,
        ...(password ? { passwordEnc: encryptSecret(password) } : {}),
        enabled,
        syncEveryHours,
      },
    }),
    db.sourceUrl.deleteMany({ where: { sourceId: id, url: { notIn: parsed.urls } } }),
    ...parsed.urls.map((url, priority) =>
      keep.has(url)
        ? db.sourceUrl.update({ where: { id: keep.get(url)!.id }, data: { priority } })
        : db.sourceUrl.create({ data: { sourceId: id, url, priority } }),
    ),
  ]);
  await audit(admin.userId, "source.update", id, { urls: parsed.urls.length, passwordChanged: !!password, enabled, syncEveryHours });
  redirect(`/admin/sources/${id}/settings?ok=saved`);
}

/**
 * Back to the playlist tab the button was on. Categories, Guide and Logos use ok/error for their own
 * messages, so the shared header reads note/err there.
 */
function tabRedirect(id: string, tab: string, ok: string | null, error: string | null): never {
  const own = ["categories", "guide", "logos"].includes(tab);
  const path = ["players", "settings", "categories", "guide", "logos"].includes(tab) ? `/${tab}` : "";
  const q = error ? `${own ? "err" : "error"}=${error}` : `${own ? "note" : "ok"}=${ok}`;
  redirect(`/admin/sources/${id}${path}?${q}`);
}

export async function testSourceAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const test = await testSource(id);
  tabRedirect(id, String(formData.get("tab") ?? ""), "test", test.ok ? null : "test");
}

export async function syncSourceAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  startChannelSync(id);
  await audit(admin.userId, "source.sync", id);
  // Give the sync a moment to create its log row so the page shows it as running.
  await new Promise((r) => setTimeout(r, 400));
  revalidatePath(`/admin/sources/${id}`);
  tabRedirect(id, String(formData.get("tab") ?? ""), "sync", null);
}

/** "Use the new list": the provider really did drop most of its channels. */
export async function acceptShortList(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  startChannelSync(id, false, true);
  await audit(admin.userId, "source.accept_short_list", id);
  await new Promise((r) => setTimeout(r, 400)); // as above: the page then shows it running
  revalidatePath(`/admin/sources/${id}`);
  tabRedirect(id, String(formData.get("tab") ?? ""), "sync", null);
}

export async function deleteSource(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (formData.get("confirm") !== "on") redirect(`/admin/sources/${id}/settings?error=confirm`);
  const source = await db.source.findUnique({ where: { id }, select: { ownerUserId: true } });
  if (!source) redirect("/admin/sources");
  // TV logins outlive the source: they move to the owner's newest other source, so a TV set up
  // once keeps the same username and password when the playlist behind it is replaced.
  // An unassigned playlist has no players, and other unassigned playlists aren't "the owner's".
  const next = source.ownerUserId
    ? await db.source.findFirst({
        where: { ownerUserId: source.ownerUserId, id: { not: id } },
        orderBy: [{ enabled: "desc" }, { createdAt: "desc" }],
        select: { id: true },
      })
    : null;
  let moved = 0;
  const snaps = new Map<string, Awaited<ReturnType<typeof snapshotTvIds>>>();
  let fixes: string | null = null;
  if (next) {
    // Each TV's ids now, so favourites can follow it to the next playlist.
    const logins = await db.playerLogin.findMany({ where: { sourceId: id }, select: { id: true } });
    for (const l of logins) snaps.set(l.id, await snapshotTvIds(l.id).catch((err) => (console.error("[tv ids]", err), [])));
    moved = (await db.playerLogin.updateMany({ where: { sourceId: id }, data: { sourceId: next.id } })).count;
    if (moved) fixes = carriedParam(await carryFixes(id, next.id).catch((err) => (console.error("[fixes]", err), null)));
  }
  await db.source.delete({ where: { id } });
  if (moved && next) await relinkLists(next.id).catch((err) => console.error("[lists]", err));
  if (moved && next) for (const [loginId, snap] of snaps) await keepTvIds(loginId, next.id, snap).catch((err) => console.error("[tv ids]", err));
  await audit(admin.userId, "source.delete", id, moved ? { movedLogins: moved, to: next?.id } : undefined);
  redirect(`/admin/sources?ok=${moved ? "deletedMoved" : "deleted"}${fixes ? `&fixes=${fixes}` : ""}`);
}

/**
 * Gives a playlist to a person, takes it back into the unassigned pool (blank owner), or hands it to
 * someone else. Players belong to their person, so a playlist that players use can't change owner:
 * move those players to another of the owner's playlists (or revoke them) first.
 */
export async function assignSource(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const back = String(formData.get("back") ?? "");
  const owner = await ownerFrom(formData);
  const source = await db.source.findUnique({
    where: { id },
    select: { ownerUserId: true, playerLogins: { where: { revokedAt: null }, select: { id: true } } },
  });
  const backTo = (q: string, userId?: string | null) =>
    back === "users" ? `/admin/users?${q}${userId ? `#user-${userId}` : ""}` : `/admin/sources/${id}?${q}#owner`;
  if (!source) redirect("/admin/sources");
  if (owner === "bad") redirect(backTo("error=owner"));
  if (owner === source.ownerUserId) redirect(backTo("ok=assigned", owner));
  if (source.playerLogins.length > 0) redirect(backTo("error=hasPlayers", source.ownerUserId));

  await db.$transaction([
    // Revoked players belonged to the old owner: clear them out rather than hand them over.
    db.playerLogin.deleteMany({ where: { sourceId: id, revokedAt: { not: null } } }),
    db.source.update({ where: { id }, data: { ownerUserId: owner } }),
  ]);
  await audit(admin.userId, owner ? "source.assign" : "source.unassign", id, { from: source.ownerUserId, to: owner });
  revalidatePath("/admin/sources");
  revalidatePath("/admin");
  redirect(backTo(owner ? "ok=assigned" : "ok=unassigned", owner ?? source.ownerUserId));
}

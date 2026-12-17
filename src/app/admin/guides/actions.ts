"use server";

// Guide feeds (shared, or one source's own) and per-channel guide matches.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { GUIDE_PRESETS } from "@/lib/epg/presets";
import { clearPreview, startPreview } from "@/lib/epg/preview";
import { feedsForSource, requestFullGuideRefresh, requestGuideRefresh, startGuideRefresh } from "@/lib/epg/refresh";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** Where to send the admin back to after a feed change. */
function feedPage(sourceId: string | null) {
  return sourceId ? `/admin/sources/${sourceId}` : "/admin/guides";
}

function revalidateFeed(sourceId: string | null) {
  revalidatePath("/admin/guides");
  if (sourceId) revalidatePath(`/admin/sources/${sourceId}`);
}

async function nextPriority(sourceId: string | null) {
  const max = await db.epgSource.aggregate({ where: { sourceId }, _max: { priority: true } });
  return (max._max.priority ?? 0) + 1;
}

/** The feed a form names (typed URL or a preset), or a redirect back with an error. */
function feedFromForm(formData: FormData) {
  const sourceId = str(formData, "sourceId") || null;
  const preset = GUIDE_PRESETS.find((p) => p.key === str(formData, "preset"));
  const url = preset?.url ?? str(formData, "url");
  const name = (preset?.name ?? str(formData, "name")).slice(0, 80) || "Custom guide";
  const back = feedPage(sourceId);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    redirect(`${back}?error=epgurl#guide`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") redirect(`${back}?error=epgurl#guide`);
  return { sourceId, url: parsed.toString(), name, back };
}

export async function addFeed(formData: FormData) {
  const admin = await requireAdmin();
  const { sourceId, url, name, back } = feedFromForm(formData);
  const exists = await db.epgSource.findFirst({ where: { sourceId, url } });
  if (!exists) {
    await db.epgSource.create({ data: { sourceId, name, url, priority: await nextPriority(sourceId) } });
    await audit(admin.userId, "epg.add", sourceId ?? "shared", { name });
  }
  clearPreview(sourceId);
  redirect(`${back}?ok=epg#guide`);
}

/** Preview → downloads and matches the feed in the background; the page shows the result (preview.ts). */
export async function previewFeed(formData: FormData) {
  await requireAdmin();
  const { sourceId, url, name, back } = feedFromForm(formData);
  const why = startPreview(url, name, sourceId);
  redirect(why ? `${back}?error=preview${why}#guide` : `${back}#preview`);
}

export async function dismissFeedPreview(formData: FormData) {
  await requireAdmin();
  const sourceId = str(formData, "sourceId") || null;
  clearPreview(sourceId);
  redirect(`${feedPage(sourceId)}#guide`);
}

export async function toggleFeed(formData: FormData) {
  await requireAdmin();
  const epg = await db.epgSource.findUniqueOrThrow({ where: { id: str(formData, "id") } });
  await db.epgSource.update({ where: { id: epg.id }, data: { enabled: !epg.enabled } });
  revalidateFeed(epg.sourceId);
}

const MAX_SHIFT_MINUTES = 12 * 60; // the same range as the form (FeedTable)

/** Renames a feed and sets its time shift. A new shift is applied on the next refresh, which this asks for. */
export async function editFeed(formData: FormData) {
  const admin = await requireAdmin();
  const epg = await db.epgSource.findUniqueOrThrow({ where: { id: str(formData, "id") } });
  const name = str(formData, "name").slice(0, 80) || epg.name;
  const raw = Math.round(Number(str(formData, "shiftMinutes")) / 15) * 15;
  const shiftMinutes = Number.isFinite(raw) ? Math.max(-MAX_SHIFT_MINUTES, Math.min(MAX_SHIFT_MINUTES, raw)) : 0;
  await db.epgSource.update({ where: { id: epg.id }, data: { name: epg.url ? name : epg.name, shiftMinutes } });
  if (shiftMinutes !== epg.shiftMinutes) {
    // Every playlist using the feed: the next scheduler tick reloads its programmes with the new times (a full
    // refresh, since the programmes already stored have the old ones).
    const using = await db.source.findMany({ where: epg.sourceId ? { id: epg.sourceId } : { enabled: true }, select: { id: true } });
    await requestFullGuideRefresh(using.map((s) => s.id));
  }
  await audit(admin.userId, "epg.edit", epg.sourceId ?? "shared", { id: epg.id, name, shiftMinutes });
  redirect(`${feedPage(epg.sourceId)}?ok=epgedit#guide`);
}

/** Moves a feed up one place. Earlier feeds win when several have the same channel. */
export async function moveFeedUp(formData: FormData) {
  const admin = await requireAdmin();
  const epg = await db.epgSource.findUniqueOrThrow({ where: { id: str(formData, "id") } });
  const all = await db.epgSource.findMany({ where: { sourceId: epg.sourceId }, orderBy: [{ priority: "asc" }, { id: "asc" }] });
  const i = all.findIndex((e) => e.id === epg.id);
  if (i > 0) [all[i - 1], all[i]] = [all[i], all[i - 1]];
  await db.$transaction(all.map((e, n) => db.epgSource.update({ where: { id: e.id }, data: { priority: n } })));
  await audit(admin.userId, "epg.move", epg.sourceId ?? "shared", { id: epg.id });
  revalidateFeed(epg.sourceId);
}

export async function deleteFeed(formData: FormData) {
  const admin = await requireAdmin();
  const epg = await db.epgSource.findUniqueOrThrow({ where: { id: str(formData, "id") } });
  if (!epg.url) redirect(`${feedPage(epg.sourceId)}?error=epgbuiltin#guide`); // provider's own: disable instead
  await db.epgSource.delete({ where: { id: epg.id } });
  await audit(admin.userId, "epg.delete", epg.sourceId ?? "shared", { name: epg.name });
  revalidateFeed(epg.sourceId);
}

export async function refreshGuideNow(formData: FormData) {
  await requireAdmin();
  startGuideRefresh();
  const back = str(formData, "back");
  redirect(back.startsWith("/admin/") ? back : "/admin/guides");
}

// ---------- Channel matches ----------

/**
 * Sets a channel's guide by hand. `value` is either "feedId|xmltvId" (a suggestion) or a bare
 * xmltv id typed by the admin, resolved case-insensitively against the source's feeds.
 */
export async function setChannelGuide(formData: FormData) {
  const admin = await requireAdmin();
  const channel = await db.channel.findUniqueOrThrow({ where: { id: str(formData, "id") }, select: { id: true, sourceId: true } });
  const value = str(formData, "value").slice(0, 300);
  if (!value) return clearChannelGuide(formData);

  const [feedPart, idPart] = value.includes("|") ? value.split("|", 2) : [null, value];
  const feeds = await feedsForSource(channel.sourceId);
  let match: { epgSourceId: string; xmltvId: string } | null = null;
  if (feedPart && feeds.some((f) => f.id === feedPart)) {
    match = await db.epgChannel.findFirst({ where: { epgSourceId: feedPart, xmltvId: idPart }, select: { epgSourceId: true, xmltvId: true } });
  }
  if (!match) {
    for (const f of feeds) {
      match = await db.epgChannel.findFirst({
        where: { epgSourceId: f.id, xmltvId: { equals: idPart, mode: "insensitive" } },
        select: { epgSourceId: true, xmltvId: true },
      });
      if (match) break;
    }
  }
  await db.channel.update({
    where: { id: channel.id },
    data: {
      epgOverride: match?.xmltvId ?? idPart,
      epgMatch: match?.xmltvId ?? null,
      epgMatchFeedId: match?.epgSourceId ?? null,
      epgMatchHow: "manual",
    },
  });
  await requestGuideRefresh(channel.sourceId); // programmes for the new id are loaded on the next refresh
  await audit(admin.userId, "channel.guide", channel.id, { value: idPart, found: !!match });
  revalidatePath(`/admin/sources/${channel.sourceId}/guide`);
}

export async function clearChannelGuide(formData: FormData) {
  await requireAdmin();
  const channel = await db.channel.update({
    where: { id: str(formData, "id") },
    data: { epgOverride: null, epgMatch: null, epgMatchFeedId: null, epgMatchHow: null },
    select: { sourceId: true },
  });
  await requestGuideRefresh(channel.sourceId); // re-runs automatic matching
  revalidatePath(`/admin/sources/${channel.sourceId}/guide`);
}

/** Match guides now → Apply: every chosen "pick_<channelId>" = "feedId|xmltvId", saved as set by the admin. */
export async function applyGuideMatches(formData: FormData) {
  const admin = await requireAdmin();
  const sourceId = str(formData, "sourceId");
  const feedIds = new Set((await feedsForSource(sourceId)).map((f) => f.id));
  const picks = new Map<string, { feedId: string; xmltvId: string }>();
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("pick_") || typeof value !== "string" || !value.includes("|")) continue;
    const [feedId, xmltvId] = value.split("|", 2);
    if (feedIds.has(feedId) && xmltvId) picks.set(key.slice(5), { feedId, xmltvId: xmltvId.slice(0, 300) });
  }
  // Only this playlist's channels, and only guide ids that are really in those feeds.
  const channels = await db.channel.findMany({ where: { sourceId, id: { in: [...picks.keys()] } }, select: { id: true } });
  const known = await db.epgChannel.findMany({
    where: { OR: [...picks.values()].map((p) => ({ epgSourceId: p.feedId, xmltvId: p.xmltvId })) },
    select: { epgSourceId: true, xmltvId: true },
  });
  const ok = new Set(known.map((k) => `${k.epgSourceId}|${k.xmltvId}`));
  const updates = channels
    .map((c) => ({ id: c.id, pick: picks.get(c.id)! }))
    .filter((u) => ok.has(`${u.pick.feedId}|${u.pick.xmltvId}`));
  await db.$transaction(
    updates.map((u) =>
      db.channel.update({
        where: { id: u.id },
        data: { epgOverride: u.pick.xmltvId, epgMatch: u.pick.xmltvId, epgMatchFeedId: u.pick.feedId, epgMatchHow: "manual" },
      }),
    ),
  );
  if (updates.length) {
    await requestGuideRefresh(sourceId); // programmes for the new ids are loaded on the next refresh
    await audit(admin.userId, "channel.guide.bulk", sourceId, { count: updates.length });
  }
  revalidatePath(`/admin/sources/${sourceId}/guide`);
  redirect(`/admin/sources/${sourceId}/guide?show=manual&ok=bulk&n=${updates.length}`);
}

/** "No guide" on purpose: stops the matcher from guessing for this channel. */
export async function setNoGuide(formData: FormData) {
  formData.set("value", "none");
  return setChannelGuide(formData);
}


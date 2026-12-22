// "Set up your first TV" on Home: six steps read from what's really there, so each ticks itself off however it was
// done. Shown until a first TV has connected, or the admin hides it.
import { db } from "./db";
import { visibleChannelWhere } from "./player";
import { isSyncRunning } from "./sync";

const SKIPPABLE = ["channels", "person", "all"] as const;
export const isSkippable = (s: string): s is (typeof SKIPPABLE)[number] => (SKIPPABLE as readonly string[]).includes(s);

/** Up to this many channels are fine on a remote: nothing to choose. */
const FEW_CHANNELS = 500;

export async function firstSetup(adminId: string) {
  const [connected, settings] = await Promise.all([
    db.playerLogin.count({ where: { revokedAt: null, lastUsedAt: { not: null } } }),
    db.appSettings.findUnique({ where: { id: 1 }, select: { setupSkipped: true, tvApps: true } }),
  ]);
  const skipped = settings?.setupSkipped ?? [];
  if (connected > 0 || skipped.includes("all")) return null;

  const [source, tv, firstPerson] = await Promise.all([
    // The playlist being set up: one that has channels, if any does.
    db.source.findFirst({
      orderBy: [{ lastSyncAt: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }],
      select: { id: true, name: true, lastError: true, _count: { select: { channels: true, categories: true } } },
    }),
    db.playerLogin.findFirst({
      where: { revokedAt: null },
      orderBy: { createdAt: "desc" },
      include: { user: { select: { id: true, name: true, email: true } } },
    }),
    db.user.findFirst({ where: { role: { not: "ADMIN" }, disabled: false }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true } }),
  ]);
  const [shownCategories, shownChannels, guide] = source
    ? await Promise.all([
        db.category.count({ where: { sourceId: source.id, hidden: false } }),
        db.channel.count({ where: visibleChannelWhere(source.id) }),
        db.syncLog.findFirst({ where: { sourceId: source.id, type: "EPG", status: "OK" }, orderBy: { startedAt: "desc" }, select: { stats: true } }),
      ])
    : [0, 0, null];
  const channels = source?._count.channels ?? 0;
  const categories = source?._count.categories ?? 0;
  const stats = (guide?.stats ?? null) as { visible?: number; matched?: number; built?: number } | null;
  const withGuide = (stats?.matched ?? 0) + (stats?.built ?? 0);
  const person = tv?.user ?? firstPerson ?? (skipped.includes("person") ? { id: adminId, name: null, email: null } : null);
  // Playlists the TV can use: the person's own, or one nobody has yet (it becomes theirs).
  const usable = person
    ? await db.source.findMany({
        where: { enabled: true, OR: [{ ownerUserId: person.id }, { ownerUserId: null }] },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true },
      })
    : [];

  const done = {
    playlist: channels > 0,
    channels: channels > 0 && (channels <= FEW_CHANNELS || shownCategories < categories || skipped.includes("channels")),
    guide: !!stats?.visible && withGuide * 2 >= stats.visible,
    person: person != null,
    tv: tv != null,
    connect: false,
  };
  return {
    source,
    // Running now, or about to: without an error the first sync starts by itself.
    loading: !!source && channels === 0 && (isSyncRunning(source.id) || !source.lastError),
    channels,
    categories,
    shownCategories,
    shownChannels,
    guide: stats?.visible ? { withGuide, visible: stats.visible } : null,
    person: person && { ...person, me: person.id === adminId },
    usable,
    tv,
    tvApps: settings?.tvApps ?? false,
    done,
    // The one step that's open. The guide is optional and fills itself in, so it never holds up the rest.
    open: (["playlist", "channels", "person", "tv", "connect"] as const).find((s) => !done[s])!,
  };
}

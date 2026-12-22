import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ChannelListEditor } from "@/components/ChannelListEditor";
import { requireAdmin } from "@/lib/auth";
import { MAX_CUSTOM_CHANNELS } from "@/lib/channel-list";
import { db } from "@/lib/db";
import { playerLogo } from "@/lib/logos";
import { visibleChannelWhere } from "@/lib/player";
import type { ListItem } from "./actions";

export const metadata = { title: "Channels" };

export const dynamic = "force-dynamic";

export default async function PlayerChannelsPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const login = await db.playerLogin.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true, email: true } },
      source: { select: { id: true, name: true, preferFreeLogos: true } },
      channels: {
        orderBy: { position: "asc" },
        include: {
          channel: {
            select: {
              id: true,
              sourceId: true,
              name: true,
              displayName: true,
              hidden: true,
              logo: true,
              libraryLogo: true,
              orgLogo: true,
              guideLogo: true,
              teamLogo: true,
              logoOverride: true,
              category: { select: { name: true, hidden: true } },
            },
          },
        },
      },
    },
  });
  if (!login) notFound();

  const [visibleCount, categories, others] = await Promise.all([
    db.channel.count({ where: visibleChannelWhere(login.sourceId) }),
    db.category.findMany({
      where: { sourceId: login.sourceId, skipped: false }, // not-imported ones have no channels to pick
      orderBy: [{ hidden: "asc" }, { sortOrder: "asc" }],
      select: { id: true, name: true, hidden: true, _count: { select: { channels: true } } },
    }),
    // Other players with a list of their own, to copy from.
    db.playerLogin.findMany({
      where: { id: { not: id }, revokedAt: null, channels: { some: {} } },
      orderBy: [{ user: { name: "asc" } }, { name: "asc" }],
      select: { id: true, name: true, user: { select: { name: true, email: true } }, _count: { select: { channels: true } } },
    }),
  ]);

  // Saved list -> editor items: a heading wherever the group changes.
  const items: ListItem[] = [];
  let group: string | null = null;
  for (const e of login.channels) {
    if (e.group !== group) {
      group = e.group;
      if (group) items.push({ kind: "group", name: group, key: `g${e.id}` });
    }
    const c = e.channel && e.channel.sourceId === login.sourceId ? e.channel : null;
    items.push({
      kind: "channel",
      key: e.id,
      channelId: c?.id ?? null,
      name: c ? (c.displayName ?? c.name) : e.name,
      category: c ? (c.category?.name ?? null) : e.categoryName,
      logo: c ? playerLogo(c, login.source.preferFreeLogos) : null,
      hidden: c ? c.hidden || !!c.category?.hidden : false,
    });
  }
  const person = login.user.name || login.user.email || "Person";

  return (
    <>
      <Link href={`/admin/users#user-${login.user.id}`} className="back-link">
        <ArrowLeft size={14} aria-hidden="true" /> People
      </Link>
      <div className="page-head">
        <h1>
          {person} · {login.name} — Channels
        </h1>
        <span className="meta">
          Playlist <strong>{login.source.name}</strong>
        </span>
      </div>
      <ChannelListEditor
        loginId={login.id}
        playerName={login.name}
        initialCustom={login.customList}
        initialItems={items}
        max={MAX_CUSTOM_CHANNELS}
        visibleCount={visibleCount}
        categories={categories.map((c) => ({ id: c.id, name: c.name, hidden: c.hidden, count: c._count.channels }))}
        copyFrom={others.map((o) => ({ id: o.id, label: `${o.user.name || o.user.email || "Person"} · ${o.name} (${o._count.channels})` }))}
        hasSaved={login.channels.length > 0}
      />
    </>
  );
}

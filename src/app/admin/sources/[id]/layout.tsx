import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";

/** The playlist's name in the browser tab, on all its pages. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireAdmin();
  const source = await db.source.findUnique({ where: { id: (await params).id }, select: { name: true } });
  return { title: source?.name ?? "Playlist" };
}

export default function PlaylistLayout({ children }: { children: React.ReactNode }) {
  return children;
}

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { MAX_SCAN_URLS } from "@/lib/scan";
import { createPlaylistSource } from "../actions";
import { logScan, scanOne } from "./actions";
import { PlaylistScanner } from "./PlaylistScanner";

export const metadata = { title: "Test playlists" };

export default async function ScanPage() {
  await requireAdmin();
  const users = await db.user.findMany({
    where: { disabled: false },
    orderBy: [{ name: "asc" }, { email: "asc" }],
    select: { id: true, email: true, name: true },
  });

  return (
    <>
      <Link href="/admin/sources" className="back-link"><ArrowLeft size={14} aria-hidden="true" /> Playlists</Link>
      <div className="page-head">
        <div className="page-title">
          <h1>Test playlists</h1>
          <p>Up to {MAX_SCAN_URLS} M3U or Xtream links, checked live. Nothing is saved and no video is played.</p>
        </div>
      </div>
      <PlaylistScanner users={users} scan={scanOne} logScan={logScan} addSource={createPlaylistSource} max={MAX_SCAN_URLS} />
    </>
  );
}

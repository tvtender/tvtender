import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { NavLink } from "@/components/NavLink";
import { NavProgress } from "@/components/NavProgress";
import { Brand } from "@/components/Brand";
import { LoaderCircle } from "lucide-react";
import { guideStatus } from "@/lib/epg/refresh";
import { logout } from "../actions";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();
  const alertCount = await db.alert.count({ where: { resolvedAt: null } });

  return (
    <>
      <header className="topbar">
        <NavProgress />
        <Link href="/admin" className="brand"><Brand /><span className="brand-tag">Admin</span></Link>
        <nav>
          <NavLink href="/admin" exact>Home</NavLink>
          <NavLink href="/admin/users">People</NavLink>
          <NavLink href="/admin/sources">Playlists</NavLink>
          <NavLink href="/admin/guides" title={guideStatus().running ? "Guide refresh running" : undefined}>
            EPG{guideStatus().running && <LoaderCircle size={14} className="spin nav-busy" aria-label="refreshing" />}
          </NavLink>
          <NavLink href="/admin/alerts" title={alertCount ? `${alertCount} open alert${alertCount === 1 ? "" : "s"}` : undefined}>
            Alerts{alertCount > 0 && <span className="alert-dot" aria-label={`${alertCount} open`} />}
          </NavLink>
          <NavLink href="/admin/help">How to</NavLink>
          <NavLink href="/admin/settings">Settings</NavLink>
        </nav>
        <span className="spacer" />
        <span className="muted">{session.user.email}</span>
        <Link href="/">Exit admin</Link>
        <form action={logout}>
          <button type="submit" className="link">Sign out</button>
        </form>
      </header>
      <main className="container">{children}</main>
    </>
  );
}

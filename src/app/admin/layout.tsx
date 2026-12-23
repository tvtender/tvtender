import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { NavLink } from "@/components/NavLink";
import { NavProgress } from "@/components/NavProgress";
import { SideMenu } from "@/components/SideMenu";
import { Brand } from "@/components/Brand";
import { Bell, CalendarDays, CircleHelp, House, ListVideo, LoaderCircle, Settings, Users } from "lucide-react";
import { guideStatus } from "@/lib/epg/refresh";
import { logout } from "../actions";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();
  const alertCount = await db.alert.count({ where: { resolvedAt: null } });
  const refreshing = guideStatus().running;
  const icon = { size: 18, "aria-hidden": true } as const;

  return (
    <div className="admin-shell">
      <NavProgress />
      <SideMenu brand={<Link href="/admin" className="brand"><Brand height={26} /></Link>}>
        <nav aria-label="Main">
          <NavLink href="/admin" exact><House {...icon} />Home</NavLink>
          <NavLink href="/admin/users"><Users {...icon} />People</NavLink>
          <NavLink href="/admin/sources"><ListVideo {...icon} />Playlists</NavLink>
          <NavLink href="/admin/guides" title={refreshing ? "Guide refresh running" : undefined}>
            <CalendarDays {...icon} />Guide{refreshing && <LoaderCircle size={14} className="spin nav-busy" aria-label="refreshing" />}
          </NavLink>
          <NavLink href="/admin/alerts" title={alertCount ? `${alertCount} open alert${alertCount === 1 ? "" : "s"}` : undefined}>
            <Bell {...icon} />Alerts{alertCount > 0 && <span className="nav-count" aria-label={`${alertCount} open`}>{alertCount}</span>}
          </NavLink>
          <NavLink href="/admin/settings"><Settings {...icon} />Settings</NavLink>
          <NavLink href="/admin/help"><CircleHelp {...icon} />How to</NavLink>
        </nav>
        <div className="sidebar-foot">
          <span className="sidebar-user" title={session.user.email ?? undefined}>{session.user.email}</span>
          <Link href="/">Exit admin</Link>
          <form action={logout}>
            <button type="submit" className="link">Sign out</button>
          </form>
        </div>
      </SideMenu>
      <main className="container">{children}</main>
    </div>
  );
}

import Link from "next/link";
import { logout } from "@/app/actions";
import { NavLink } from "./NavLink";
import { NavProgress } from "./NavProgress";
import { Brand } from "./Brand";

/** Header for signed-in, non-admin pages. */
export function TopBar({ isAdmin }: { isAdmin: boolean }) {
  return (
    <header className="topbar">
      <NavProgress />
      <Link href="/" className="brand"><Brand /></Link>
      <nav>
        <NavLink href="/" exact>Home</NavLink>
        <NavLink href="/account">Players</NavLink>
        {isAdmin && <NavLink href="/admin">Admin</NavLink>}
      </nav>
      <span className="spacer" />
      <form action={logout}>
        <button type="submit" className="link">Sign out</button>
      </form>
    </header>
  );
}

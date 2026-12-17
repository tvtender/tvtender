"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePendingPath } from "./NavProgress";

/**
 * Top-bar link that marks itself as the current page (underline indicator in globals.css). While a click is
 * on its way to another page, that page's link takes the underline at once (see NavProgress).
 */
export function NavLink({ href, exact, title, children }: { href: string; exact?: boolean; title?: string; children: React.ReactNode }) {
  const current = usePathname() ?? "";
  const pending = usePendingPath();
  const path = pending ?? current;
  const active = exact ? path === href : path === href || path.startsWith(`${href}/`);
  return (
    <Link href={href} title={title} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
      {children}
    </Link>
  );
}

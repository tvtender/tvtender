"use client";

import { Menu as MenuIcon, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * The admin's side menu. On narrow screens it's a bar with the logo and a button that opens the rest; it closes
 * when the next page shows, when the current page is picked again, or with Escape. `brand` stays in view, `children` is what the button opens.
 */
export function SideMenu({ brand, children }: { brand: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const Icon = open ? X : MenuIcon;
  return (
    <header className={open ? "sidebar open" : "sidebar"}>
      <div className="sidebar-head">
        {brand}
        <button type="button" className="icon-btn menu-toggle" aria-label="Menu" aria-expanded={open} aria-controls="admin-menu" onClick={() => setOpen(!open)}>
          <Icon size={20} aria-hidden="true" />
        </button>
      </div>
      <div
        className="sidebar-body"
        id="admin-menu"
        onClick={(e) => {
          const link = (e.target as Element).closest("a");
          if (link && link.pathname === path) setOpen(false); // the path won't change, so nothing else would close it
        }}
      >
        {children}
      </div>
    </header>
  );
}

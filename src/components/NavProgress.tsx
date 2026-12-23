"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

// While the next page is being made on the server, the old one stays on screen with no sign that the click
// did anything. A click on a link to another page, or to this one with another filter or tab (?group=US), starts a
// thin bar along the top edge, and that page's tab in the top bar takes the underline at once (see NavLink). Search
// forms start it too. Both go when the new page is there.

let pending: string | null = null;
const listeners = new Set<() => void>();
function setPending(path: string | null) {
  if (pending === path) return;
  pending = path;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The path a link click is taking us to, until that page shows; null otherwise. */
export function usePendingPath(): string | null {
  return useSyncExternalStore(subscribe, () => pending, () => null);
}

/** The bar itself, once per top bar. Watches link clicks anywhere on the page. */
export function NavProgress() {
  const path = usePathname();
  const query = useSearchParams().toString();
  const to = usePendingPath();

  // The new page is showing: done.
  useEffect(() => setPending(null), [path, query]);

  // On a phone the top bar (not the admin's side menu) and a playlist's tabs scroll sideways: bring the current one into view.
  useEffect(() => {
    for (const row of document.querySelectorAll<HTMLElement>(".topbar nav, .page-tabs")) {
      const tab = row.querySelector<HTMLElement>(".active");
      if (tab) row.scrollLeft += tab.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - tab.offsetWidth) / 2;
    }
  }, [path]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || !a.href || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      // Only something this site has to make: not another site, not a #section or this very page again.
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return;
      setPending(url.pathname);
    };
    // A search or filter form loads the page again with its fields in the address.
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (!e.defaultPrevented && form.getAttribute("method")?.toLowerCase() === "get") setPending(location.pathname);
    };
    // Capture phase: Next's <Link> calls preventDefault on the click (it navigates itself), so by the time the click
    // bubbles up to the document it looks cancelled.
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit);
    };
  }, []);

  // A page that never comes (an error, a lost connection) doesn't leave the bar running for good.
  useEffect(() => {
    if (!to) return;
    const t = setTimeout(() => setPending(null), 20_000);
    return () => clearTimeout(t);
  }, [to]);

  return to ? <div className="nav-progress" role="progressbar" aria-label="Loading page" /> : null;
}

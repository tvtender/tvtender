"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

type Section = { id: string; label: string; content: React.ReactNode };

/**
 * Settings: a list of sections, one shown at a time. The #hash in the address picks it, so links and redirects to
 * /admin/settings#alerts open the right one. All of them stay in the page: what you typed in one is still there
 * after a look at another. Until this has loaded, CSS shows the linked one (.settings-body in globals.css).
 * `open` is the section just saved: the page comes back from a save before the address has its #hash again.
 */
export function SettingsSections({ sections, open }: { sections: Section[]; open?: string }) {
  const [current, setCurrent] = useState<string | null>(open ?? null);
  const params = useSearchParams(); // changes after a save, which doesn't fire a hashchange event
  const ids = sections.map((s) => s.id).join(" ");
  useEffect(() => {
    const known = ids.split(" ");
    const read = () => {
      const id = window.location.hash.slice(1);
      setCurrent(known.includes(id) ? id : open ?? known[0]);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [params, ids, open]);

  return (
    <div className="settings-layout">
      <nav className="side-tabs" aria-label="Sections">
        {sections.map((s) => (
          <a key={s.id} href={`#${s.id}`} className={s.id === current ? "active" : undefined} aria-current={s.id === current ? "true" : undefined}>
            {s.label}
          </a>
        ))}
      </nav>
      <div className="settings-body" data-ready={current ? "" : undefined}>
        {sections.map((s) => (
          <section key={s.id} id={s.id} aria-label={s.label} hidden={current !== null && current !== s.id}>
            {s.content}
          </section>
        ))}
      </div>
    </div>
  );
}

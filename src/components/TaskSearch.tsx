"use client";

import { useRef, useState } from "react";

/** How to → Everyday tasks: a search box over the fold-out answers. Matches the whole answer, not just its title. */
export function TaskSearch({ title, children }: { title: string; children: React.ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [none, setNone] = useState(false);
  function search(q: string) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const task of list.current?.querySelectorAll<HTMLElement>("details.task") ?? []) {
      const text = task.textContent?.toLowerCase() ?? "";
      task.hidden = !words.every((w) => text.includes(w));
      if (!task.hidden) shown++;
    }
    setNone(shown === 0);
  }
  return (
    <section className="card list-card">
      <div className="list-card-head">
        <h2>{title}</h2>
        <div className="list-tools">
          <input type="search" placeholder="Search" aria-label="Search the tasks" onChange={(e) => search(e.target.value)} />
        </div>
      </div>
      <div ref={list}>{children}</div>
      {none && <p className="empty" role="status">Nothing here matches. Try another word.</p>}
    </section>
  );
}

"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { CategoryGroupSummary } from "@/lib/categories";
import { SubmitButton } from "@/components/SubmitButton";

type Props = {
  sourceId: string;
  groups: CategoryGroupSummary[];
  action: (formData: FormData) => Promise<void>;
};

/** Checkbox per country/group code. Only groups whose checkbox changed are touched on save. */
export function GroupPicker({ sourceId, groups, action }: Props) {
  const initial = useMemo(() => new Set(groups.filter((g) => g.visibleCategories > 0).map((g) => g.key)), [groups]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initial));
  const [filter, setFilter] = useState("");

  const toggle = (key: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const channelsSelected = groups.reduce(
    (n, g) => n + (selected.has(g.key) ? (initial.has(g.key) ? g.visibleChannels : g.channels) : 0),
    0,
  );
  const changed = groups.some((g) => selected.has(g.key) !== initial.has(g.key));
  const shown = groups.filter((g) => !filter || g.key.includes(filter.trim().toUpperCase()));

  return (
    <form action={action}>
      <input type="hidden" name="sourceId" value={sourceId} />
      {[...selected].map((k) => (
        <input key={k} type="hidden" name="show" value={k} />
      ))}
      {[...initial].map((k) => (
        <input key={k} type="hidden" name="was" value={k} />
      ))}

      <div className="card-body">
      <div className="toolbar">
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Find a code, e.g. US"
          aria-label="Find group"
        />
        <button type="button" className="secondary" onClick={() => setSelected(new Set(groups.map((g) => g.key)))}>
          Select all
        </button>
        <button type="button" className="secondary" onClick={() => setSelected(new Set())}>Select none</button>
      </div>

      <div className="group-grid">
        {shown.map((g) => {
          const on = selected.has(g.key);
          const partial = initial.has(g.key) && on && g.visibleCategories < g.categories;
          return (
            <label key={g.key} className={`group-chip ${on ? "on" : ""}`} title={g.sample.join("\n")}>
              <input type="checkbox" checked={on} onChange={() => toggle(g.key)} />
              <span className="code">{g.key}</span>
              <span className="muted">
                {g.channels.toLocaleString("en-US")} channel{g.channels === 1 ? "" : "s"} · {g.categories} categor{g.categories === 1 ? "y" : "ies"}
                {partial && ` · ${g.visibleCategories} shown`}
              </span>
              <Link
                href={`/admin/sources/${sourceId}/categories?group=${encodeURIComponent(g.key)}`}
                onClick={(e) => e.stopPropagation()}
                className="fine-tune"
              >
                fine-tune
              </Link>
            </label>
          );
        })}
      </div>
      <p className="hint">
        Tick the groups to keep and click Apply. Groups you don&apos;t change keep any fine-tuning you&apos;ve done.
        Hover over a group to see example categories (e.g. <code>AR</code> is Arabic, not Argentina).
      </p>
      </div>
      <div className="home-row">
        <span className="home-row-main muted">
          {selected.size} group{selected.size === 1 ? "" : "s"} selected, about {channelsSelected.toLocaleString("en-US")} channels
        </span>
        <button type="button" className="secondary" onClick={() => setSelected(new Set(initial))} disabled={!changed}>
          Undo changes
        </button>
        <SubmitButton disabled={!changed} pendingText="Applying…">Apply</SubmitButton>
      </div>
    </form>
  );
}

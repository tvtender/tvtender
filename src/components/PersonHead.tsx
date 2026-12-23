"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";

type Panel = { key: string; text: string; label: string; content: React.ReactNode };

/**
 * The top of a person's card on People: who they are, and buttons that open a panel underneath (Account,
 * + New player). One panel at a time; closed ones stay in the page, hidden.
 */
export function PersonHead({ head, panels }: { head: React.ReactNode; panels: Panel[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const id = useId();
  return (
    <>
      <div className="person-head">
        {head}
        <div className="person-buttons">
          {panels.map((p) => (
            <button
              key={p.key}
              type="button"
              className={`secondary text-toggle${open === p.key ? " open" : ""}`}
              aria-expanded={open === p.key}
              aria-controls={`${id}-${p.key}`}
              title={p.label}
              onClick={() => setOpen(open === p.key ? null : p.key)}
            >
              {p.text}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>
      {panels.map((p) => (
        <div key={p.key} id={`${id}-${p.key}`} className="person-panel" hidden={open !== p.key}>
          {p.content}
        </div>
      ))}
    </>
  );
}

"use client";

import { useId, useState } from "react";

/**
 * One TV on People. `head` is its name, state and ⋯ menu; `actions` are its buttons, followed by the one that
 * shows the login. The login and details stay in the page while closed, hidden.
 */
export function TvCard({
  name,
  head,
  actions,
  defaultOpen = false,
  children,
}: {
  name: string;
  head: React.ReactNode;
  actions: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="player-row tv-card">
      {head}
      <div className="tv-actions">
        {actions}
        <button
          type="button"
          className="secondary"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? "Hide" : "Show"} login and details for ${name}`}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide login" : "Show login"}
        </button>
      </div>
      <div className="row-detail" id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

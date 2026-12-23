"use client";

import { createContext, useContext, useState, useTransition } from "react";
import { EyeOff, LoaderCircle } from "lucide-react";
import { ChannelLogo } from "@/components/ChannelLogo";
import { Status } from "@/components/Status";
import { setChannelHidden } from "./actions";

const HideContext = createContext<() => void>(() => {});

/**
 * A channel's row that can be hidden from its ⋯ menu. The row stays where it is, saying so, with an Undo: a list that
 * jumps up under the pointer makes hiding several in a row error-prone. It's gone the next time the page loads.
 */
export function HideableRow({ id, name, category, logo, children }: { id: string; name: string; category: string | null; logo: string | null; children: React.ReactNode }) {
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, start] = useTransition();
  const save = (to: boolean) => {
    setHidden(to);
    setFailed(false);
    start(async () => {
      const ok = await setChannelHidden(id, to).catch(() => false);
      if (ok) return;
      setHidden(!to);
      setFailed(true);
    });
  };
  if (hidden) {
    return (
      <tr className="off">
        <td>
          <div className="channel-cell">
            <ChannelLogo src={logo} />
            <span>
              <span className="cell-name">{name}</span>
              <span className="sub">{category}</span>
            </span>
          </div>
        </td>
        <td>
          <Status tone="neutral" icon={EyeOff} label="Hidden from TVs" />
          <span className="sub">A TV with its own channel list keeps it.</span>
        </td>
        <td>
          <div className="cell-actions">
            <button type="button" className="secondary" disabled={saving} aria-busy={saving} onClick={() => save(false)}>
              {saving ? <LoaderCircle size={14} className="spin" aria-label="Saving" /> : "Undo"}
            </button>
          </div>
        </td>
      </tr>
    );
  }
  return (
    <HideContext.Provider value={() => save(true)}>
      <tr>{children}</tr>
      {failed && (
        <tr>
          <td colSpan={3} className="error">Couldn&apos;t save that. Try again.</td>
        </tr>
      )}
    </HideContext.Provider>
  );
}

/** "Hide channel" in the row's ⋯ menu. */
export function HideChannelItem() {
  const hide = useContext(HideContext);
  return (
    <button type="button" className="menu-item" onClick={hide} title="TVs stop getting this channel. You can show it again under Hidden.">
      Hide channel
    </button>
  );
}

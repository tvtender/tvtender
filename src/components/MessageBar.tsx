"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { TONE_ICON, type Tone } from "./Status";

// Query parameters that only carry a one-off message; dropped when the message is dismissed so a
// refresh doesn't bring it back.
const MESSAGE_PARAMS = ["ok", "error", "n", "tv", "fixes", "ids", "note", "err"];

/** Fluent-style message bar: tinted strip with an icon, text and an optional close button. */
export function MessageBar({
  tone,
  title,
  children,
  action,
  dismissible = true,
}: {
  tone: Tone;
  title?: React.ReactNode;
  children?: React.ReactNode;
  /** A button or link shown at the right end of the bar. */
  action?: React.ReactNode;
  dismissible?: boolean;
}) {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  const Icon = TONE_ICON[tone];
  const dismiss = () => {
    setOpen(false);
    const url = new URL(window.location.href);
    MESSAGE_PARAMS.forEach((p) => url.searchParams.delete(p));
    window.history.replaceState(window.history.state, "", url);
  };
  return (
    <div className={`msgbar ${tone}`} role={tone === "error" || tone === "warning" ? "alert" : "status"}>
      <Icon className="msgbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
      <div className="msgbar-body">
        {title && <strong>{title}</strong>}
        {children && <span>{children}</span>}
      </div>
      {action && <div className="msgbar-action">{action}</div>}
      {dismissible && (
        <button type="button" className="icon-btn" onClick={dismiss} aria-label="Dismiss">
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

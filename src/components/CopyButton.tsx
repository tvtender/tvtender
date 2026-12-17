"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";

type Outcome = "copied" | "manual";

/**
 * Put `value` on the clipboard and report what happened.
 *
 * navigator.clipboard only exists in a secure context (https, or localhost). TV Tender is often opened at
 * http://<lan-ip>:3100 at home, where it is missing, so the fallback has to work there too: select the text
 * that is on screen and ask the browser to copy the selection (execCommand("copy") is allowed from a click).
 * If that is refused as well, the text stays selected and the user presses Ctrl+C themselves.
 */
async function copyValue(value: string, target: HTMLElement | null): Promise<Outcome> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(value);
      return "copied";
    } catch {
      // Refused (permission, or the page lost focus): use the selection fallback below.
    }
  }
  if (target) {
    selectText(target);
    if (document.execCommand("copy")) return "copied";
  }
  return "manual";
}

function selectText(el: HTMLElement) {
  // An input's text has to be selected through the input itself; a range would not select it.
  if (el instanceof HTMLInputElement) {
    el.focus();
    el.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/**
 * The copy button for one value. It sits next to the field, never inside its <label>: a label's text is
 * the button's accessible name, and a click on a label moves focus to its control. Keeping them apart keeps
 * the field's name just the field label, and keeps clicks on the button from doing anything else.
 */
export function CopyButton({ label, value, target }: { label: string; value: string; target: RefObject<HTMLElement | null> }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const [announcement, setAnnouncement] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function onClick() {
    // Clear the live region first, so the same message said again is announced again.
    setAnnouncement("");
    const before = document.activeElement;
    const outcome = await copyValue(value, target.current);
    if (outcome === "copied") {
      // Copying must not move focus. The fallback focuses the input to select it, so put focus back.
      if (before instanceof HTMLElement && document.activeElement !== before) before.focus({ preventScroll: true });
      setState("copied");
      setAnnouncement(`${label} copied`);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 2000);
    } else {
      // Focus stays in the selected input on purpose: Ctrl+C copies the selection only while it has focus.
      setState("manual");
      setAnnouncement("Press Ctrl+C to copy");
    }
  }

  return (
    <>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        onClick={onClick}
        className="secondary"
        style={{ flex: "none", whiteSpace: "nowrap" }}
      >
        {state === "copied" ? "Copied" : "Copy"}
      </button>
      {state === "manual" && (
        <span className="muted" aria-hidden="true" style={{ flex: "none", fontSize: "0.9rem" }}>
          Press Ctrl+C to copy
        </span>
      )}
      {/* Never contains the value: a password must not be read out. */}
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );
}

/** A read-only field: the label is associated with the input by id, and the copy button sits beside it. */
export function CopyField({ label, value }: { label: string; value: string }) {
  // useId gives each field its own id, so the same page can show many logins without clashes.
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
      <label htmlFor={id} style={{ display: "block" }}>
        {label}
      </label>
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        {/* min-width: 0 lets the input shrink below its default width; the button keeps its size. */}
        <input
          id={id}
          ref={input}
          readOnly
          value={value}
          style={{ flex: "1 1 auto", minWidth: 0, fontFamily: "ui-monospace, Consolas, monospace" }}
        />
        <CopyButton label={label} value={value} target={input} />
      </div>
    </div>
  );
}

/** A value shown inline in running text (the plain-http server address), with a copy button after it. */
export function CopyCode({ label, value }: { label: string; value: string }) {
  const code = useRef<HTMLElement>(null);
  return (
    <>
      <code ref={code}>{value}</code>{" "}
      <CopyButton label={label} value={value} target={code} />
    </>
  );
}

/** A block of text to send someone (the TV Tender app setup message), with a copy button after it. */
export function CopyBlock({ label, value }: { label: string; value: string }) {
  const pre = useRef<HTMLPreElement>(null);
  return (
    <>
      <pre ref={pre} aria-label={label}>{value}</pre>
      <CopyButton label={label} value={value} target={pre} />
    </>
  );
}

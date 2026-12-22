"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";

/**
 * Submit button that shows it's busy while its form's server action runs, so slow actions (sync, test,
 * guide refresh) don't look ignored and can't be clicked twice.
 */
export function SubmitButton({
  children,
  pendingText = "Working…",
  className,
  style,
  disabled,
  title,
  confirm,
  formAction,
  shared,
}: {
  children: React.ReactNode;
  pendingText?: string;
  className?: string;
  style?: React.CSSProperties;
  disabled?: boolean;
  title?: string;
  /** Asks first; the form isn't sent unless the admin agrees. */
  confirm?: string;
  /** Runs this action instead of the form's own, e.g. Preview next to Add. */
  formAction?: (formData: FormData) => void | Promise<void>;
  /** The form has more than one button: only the clicked one shows busy. Implied by formAction. */
  shared?: boolean;
}) {
  const status = useFormStatus();
  const [clicked, setClicked] = useState(false);
  useEffect(() => {
    if (!status.pending) setClicked(false);
  }, [status.pending]);
  const pending = status.pending && (formAction || shared ? clicked : true);
  return (
    <button type="submit" formAction={formAction} className={className} style={style} disabled={disabled || status.pending} aria-busy={pending} title={title}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) return e.preventDefault();
        setClicked(true);
      }}>
      {pending ? (
        <>
          <LoaderCircle size={14} className="spin" aria-hidden="true" /> {pendingText}
        </>
      ) : (
        children
      )}
    </button>
  );
}

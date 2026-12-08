"use client";

import Link from "next/link";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { keepNetwork } from "@/app/admin/settings/network/actions";
import type { SwitchView } from "@/lib/network";
import { MessageBar } from "./MessageBar";
import { SubmitButton } from "./SubmitButton";

const FINAL = ["kept", "rolledback", "refused", "unavailable"];
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * Follows one switch on Settings → Network: applying, waiting to be kept (with the time left), then the
 * outcome. TV Tender restarts during a switch and this address may stop working, so it keeps the Keep link for
 * the new address once it has seen it.
 */
export function NetworkSwitch({ id, initial }: { id: string; initial: SwitchView }) {
  const [view, setView] = useState<SwitchView>(initial);
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const keepUrl = useRef<string | null>(initial.phase === "pending" ? initial.keepUrl : null);
  const done = FINAL.includes(view.phase);

  useEffect(() => {
    if (done) return;
    const t = setInterval(async () => {
      try {
        const r = await fetch(`/api/admin/network?id=${id}`, { cache: "no-store" });
        if (!r.ok || !r.headers.get("content-type")?.includes("json")) throw new Error("not ready");
        const v = (await r.json()) as SwitchView;
        if (v.phase === "pending" && v.keepUrl) keepUrl.current = v.keepUrl;
        setView(v);
        setOffline(false);
      } catch {
        setOffline(true);
      }
    }, 2000);
    return () => clearInterval(t);
  }, [id, done]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const back = (
    <p style={{ margin: "12px 0 0" }}>
      <Link href="/admin/settings/network" className="button-link secondary">Back to Network</Link>
    </p>
  );

  if (view.phase === "kept") {
    return (
      <div className="card">
        <MessageBar tone="success" dismissible={false} title="Kept">
          The new setup stays. TVs set up with an address that changed need the new one.
        </MessageBar>
        {back}
      </div>
    );
  }
  if (view.phase === "rolledback" || view.phase === "refused") {
    return (
      <div className="card">
        <MessageBar tone={view.phase === "refused" ? "error" : "warning"} dismissible={false} title={view.phase === "refused" ? "Not changed" : "Switched back"}>
          {view.text}
        </MessageBar>
        {back}
      </div>
    );
  }
  if (view.phase === "unavailable") {
    return (
      <div className="card">
        <MessageBar tone="warning" dismissible={false}>The applier stopped answering. Check it with: docker compose logs applier</MessageBar>
        {back}
      </div>
    );
  }

  return (
    <div className="card network-switch">
      {offline ? (
        <MessageBar tone="info" dismissible={false} title="Can't reach TV Tender at this address right now">
          It may be restarting, or this address doesn&apos;t work with the new setup.
          {keepUrl.current ? (
            <>
              {" "}Open the new address and keep the change there: <a href={keepUrl.current}>{keepUrl.current.replace(/\/network\/keep.*$/, "")}</a>
            </>
          ) : (
            " This page keeps trying."
          )}
        </MessageBar>
      ) : view.phase === "pending" ? (
        <>
          <h3 className="network-switch-head">Switched to {view.label ?? "the new setup"}. Does it work?</h3>
          <p className="muted" style={{ margin: "4px 0 12px" }}>
            Keep it, or do nothing and the previous setup comes back by itself in{" "}
            <strong className="network-countdown">{clock(view.deadline - now)}</strong>.
          </p>
          <ul className="network-addresses">
            {view.addresses.map((a) => (
              <li key={a.where}>
                <span className="muted">{a.where}</span> <code>{a.url}</code>
              </li>
            ))}
          </ul>
          <div className="row-form" style={{ marginTop: 12, alignItems: "center" }}>
            <form action={keepNetwork}>
              <input type="hidden" name="id" value={id} />
              <SubmitButton pendingText="Keeping…">Keep this setup</SubmitButton>
            </form>
            {view.keepUrl && (
              <span className="muted" style={{ fontSize: 13 }}>
                or open <a href={view.keepUrl}>the new address</a> and keep it there
              </span>
            )}
          </div>
        </>
      ) : (
        <p className="network-switch-head" style={{ margin: 0 }}>
          <LoaderCircle size={16} className="spin" aria-hidden="true" />{" "}
          {view.phase === "rolling_back"
            ? "Switching back to the previous setup…"
            : `Switching${"label" in view && view.label ? ` to ${view.label}` : ""}… TV Tender restarts, which takes up to a minute.`}
        </p>
      )}
    </div>
  );
}

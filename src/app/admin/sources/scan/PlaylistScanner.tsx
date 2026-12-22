"use client";

import { useRef, useState } from "react";
import { Copy, LoaderCircle } from "lucide-react";
import { ExpiryStatus, Status } from "@/components/Status";
import type { ScanResult } from "@/lib/scan";
import { accountKey, extractUrls } from "@/lib/scan-urls";
import { SubmitButton } from "@/components/SubmitButton";

type User = { id: string; email: string | null; name: string | null };
type Row = { url: string; duplicateOf: number | null; result?: ScanResult; running?: boolean };

const CONCURRENCY = 3;


function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Playlist";
  }
}

export function PlaylistScanner({
  users,
  scan,
  logScan,
  addSource,
  max,
}: {
  users: User[];
  scan: (url: string, countChannels: boolean) => Promise<ScanResult>;
  logScan: (count: number) => Promise<void>;
  addSource: (formData: FormData) => void | Promise<void>;
  max: number;
}) {
  const [text, setText] = useState("");
  const [countChannels, setCountChannels] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [onlyWorking, setOnlyWorking] = useState(false);
  const [copied, setCopied] = useState(false);
  const stop = useRef(false);

  const found = extractUrls(text);
  const tooMany = found.length > max;

  async function run() {
    const urls = found.slice(0, max);
    if (!urls.length) return;
    const seen = new Map<string, number>();
    const initial: Row[] = urls.map((url, i) => {
      const key = accountKey(url);
      const dup = seen.get(key);
      if (dup == null) seen.set(key, i);
      return { url, duplicateOf: dup ?? null };
    });
    setRows(initial);
    setBusy(true);
    stop.current = false;
    void logScan(urls.length).catch(() => {});

    const queue = initial.map((r, i) => i).filter((i) => initial[i].duplicateOf == null);
    const update = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    async function worker() {
      for (let i = queue.shift(); i != null && !stop.current; i = queue.shift()) {
        update(i, { running: true });
        let result: ScanResult;
        try {
          result = await scan(initial[i].url, countChannels);
        } catch {
          result = { label: hostOf(initial[i].url), ok: false, kind: null, error: "The check itself failed (signed out or server busy?)", ms: 0 };
        }
        update(i, { running: false, result });
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    setBusy(false);
  }

  const done = rows.filter((r) => r.result).length;
  const toCheck = rows.filter((r) => r.duplicateOf == null).length;
  const working = rows.filter((r) => r.result?.ok);
  const shown = rows.map((r, i) => ({ r, i })).filter(({ r }) => !onlyWorking || r.result?.ok);

  async function copyWorking() {
    try {
      await navigator.clipboard.writeText(working.map((r) => r.url).join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  }

  return (
    <>
      <div className="card">
        <textarea
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Links"
          placeholder={"Paste links or any text containing them, e.g.\nhttp://provider.example:8080/get.php?username=…&password=…&type=m3u_plus\nhttps://example.com/playlist.m3u"}
          spellCheck={false}
          style={{ fontFamily: "monospace", fontSize: "12px", width: "100%" }}
        />
        <div className="toolbar" style={{ marginTop: 8 }}>
          <button type="button" onClick={run} disabled={busy || found.length === 0}>
            {busy ? "Testing…" : `Test ${Math.min(found.length, max) || ""} link${found.length === 1 ? "" : "s"}`}
          </button>
          {busy && (
            <button type="button" className="secondary" onClick={() => (stop.current = true)}>
              Stop
            </button>
          )}
          <span className="meta">
            {found.length === 0 ? "No links found yet." : `${found.length} link${found.length === 1 ? "" : "s"} found`}
            {tooMany && <span className="error"> · only the first {max} will be tested</span>}
          </span>
          <span className="spacer" />
          <label className="meta" style={{ display: "inline-flex", alignItems: "center", gap: 6, margin: 0 }} title="Slower. Plain M3U links are always counted.">
            <input type="checkbox" className="switch" role="switch" checked={countChannels} onChange={(e) => setCountChannels(e.target.checked)} />
            Count Xtream channels too
          </label>
        </div>
      </div>

      {rows.length > 0 && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="toolbar">
            <span style={{ fontSize: 13 }}>
              <strong>{done} / {toCheck} checked</strong> · <span className="notice">{working.length} working</span>
              {done - working.length > 0 && <span className="error"> · {done - working.length} failed</span>}
            </span>
            <span className="spacer" />
            {working.length > 0 && (
              <button type="button" className="link" style={{ fontSize: 13 }} onClick={copyWorking}>
                {copied ? "Copied ✓" : "Copy working links"}
              </button>
            )}
            <label className="meta" style={{ display: "inline-flex", alignItems: "center", gap: 6, margin: 0 }}>
              <input type="checkbox" className="switch" role="switch" checked={onlyWorking} onChange={(e) => setOnlyWorking(e.target.checked)} /> Only working
            </label>
          </div>
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table className="dense">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Link</th>
                  <th>Result</th>
                  <th>Expires</th>
                  <th>Streams</th>
                  <th>Channels</th>
                  <th><span className="sr-only">Add</span></th>
                </tr>
              </thead>
              <tbody>
                {shown.map(({ r, i }) => {
                  const res = r.result;
                  return (
                    <tr key={i}>
                      <td className="muted num">{i + 1}</td>
                      <td style={{ wordBreak: "break-all", maxWidth: 260 }}>
                        {res?.label ?? hostOf(r.url)}
                        {res?.kind && <span className="sub">{res.kind === "xtream" ? "Xtream Codes" : "M3U playlist"}</span>}
                      </td>
                      <td>
                        {r.duplicateOf != null ? (
                          <Status tone="neutral" icon={Copy} label={`same account as #${r.duplicateOf + 1}`} />
                        ) : r.running ? (
                          <Status tone="info" icon={LoaderCircle} label="testing…" />
                        ) : !res ? (
                          <Status tone="neutral" label={busy ? "waiting" : "not tested"} />
                        ) : res.ok ? (
                          <Status tone="success" label={`${res.status ?? "works"}${res.trial ? " (trial)" : ""}`} />
                        ) : (
                          <Status tone="error" label={res.error ?? "failed"} />
                        )}
                        {(res?.note || res) && (
                          <span className="sub">
                            {[res?.note, res && res.ms ? `${(res.ms / 1000).toFixed(1)}s` : null].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </td>
                      <td>
                        {res?.expiresAt ? (
                          <ExpiryStatus expiresAt={new Date(res.expiresAt)} />
                        ) : res?.kind === "xtream" && res.status ? (
                          <span className="muted">no expiry</span>
                        ) : (
                          <span className="muted dash">—</span>
                        )}
                      </td>
                      <td>
                        {res?.maxConnections != null ? (
                          <>
                            {res.maxConnections}
                            <span className="m-label"> stream{res.maxConnections === 1 ? "" : "s"}</span>
                            <span className="sub">{res.activeConnections ?? "?"} in use</span>
                          </>
                        ) : (
                          <span className="muted dash">—</span>
                        )}
                      </td>
                      <td>
                        {res?.channels != null ? (
                          <>
                            {res.channels.toLocaleString()}
                            <span className="m-label"> channels</span>
                            <span className="sub">{res.groups} group{res.groups === 1 ? "" : "s"}{res.hasGuide ? " · guide" : ""}</span>
                          </>
                        ) : res?.categories != null ? (
                          <span className="muted">{res.categories} categories</span>
                        ) : (
                          <span className="muted dash">—</span>
                        )}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        {res?.ok && (
                          <details className="menu">
                            <summary className="button-summary">+ Add</summary>
                            <div className="menu-pop" style={{ padding: 10, minWidth: 240 }}>
                              <form action={addSource} style={{ display: "grid", gap: 8 }}>
                                <input type="hidden" name="url" value={r.url} />
                                <input name="name" defaultValue={hostOf(r.url)} maxLength={80} aria-label="Name" />
                                <select name="ownerUserId" defaultValue="" aria-label="Owner">
                                  <option value="">Unassigned (decide later)</option>
                                  {users.map((u) => (
                                    <option key={u.id} value={u.id}>{u.name || u.email}</option>
                                  ))}
                                </select>
                                <SubmitButton pendingText="Adding…">Add as playlist</SubmitButton>
                              </form>
                            </div>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

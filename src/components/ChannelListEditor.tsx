"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Download, Ellipsis, GripVertical, Plus, Search, Upload, X } from "lucide-react";
import { channelsOf, dropOn, manyToGroup, numbering, step, toEnd, toGroup, toNumber, type Pos } from "@/lib/channel-list-ops";
import {
  copyList,
  findChannels,
  importM3u,
  saveChannelList,
  type ListItem,
  type PickChannel,
} from "@/app/admin/players/[id]/channels/actions";
import { MessageBar } from "./MessageBar";

type Category = { id: string; name: string; hidden: boolean; count: number };
type Note = { tone: "success" | "warning" | "error" | "info"; text: string } | null;

const newKey = () => Math.random().toString(36).slice(2, 10);
const snapshot = (custom: boolean, items: ListItem[]) =>
  JSON.stringify([custom, items.map((i) => (i.kind === "group" ? ["g", i.name] : ["c", i.channelId, i.name]))]);

function Logo({ src }: { src: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="cl-logo" aria-hidden="true">
      {src && !broken && (
        // eslint-disable-next-line @next/next/no-img-element -- hotlinked logo, by design
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      )}
    </span>
  );
}

export function ChannelListEditor({
  loginId,
  playerName,
  initialCustom,
  initialItems,
  max,
  visibleCount,
  categories,
  copyFrom,
  hasSaved,
}: {
  loginId: string;
  playerName: string;
  initialCustom: boolean;
  initialItems: ListItem[];
  max: number;
  visibleCount: number;
  categories: Category[];
  copyFrom: { id: string; label: string }[];
  hasSaved: boolean;
}) {
  const [custom, setCustom] = useState(initialCustom);
  const [items, setItems] = useState<ListItem[]>(initialItems);
  const [saved, setSaved] = useState(() => snapshot(initialCustom, initialItems));
  const [savedAny, setSavedAny] = useState(hasSaved);
  const [note, setNote] = useState<Note>(null);
  const [saving, startSaving] = useTransition();
  const [busy, setBusy] = useState(false);

  // Find pane
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [target, setTarget] = useState("end"); // heading key to add under, or "end"
  const [results, setResults] = useState<PickChannel[]>([]);
  const [more, setMore] = useState(false);
  const [searching, setSearching] = useState(false);
  const reqId = useRef(0);

  // Drag and drop
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [over, setOver] = useState<{ key: string; pos: Pos } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const channels = items.filter((i): i is Extract<ListItem, { kind: "channel" }> => i.kind === "channel");
  const count = channels.length;
  const room = max - count;
  const listed = useMemo(() => new Set(channels.map((c) => c.channelId).filter(Boolean) as string[]), [channels]);
  const headings = items.filter((i) => i.kind === "group");
  const dirty = snapshot(custom, items) !== saved;
  const missing = channels.filter((c) => !c.channelId).length;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // Search as you type (debounced); a category on its own lists the whole category.
  useEffect(() => {
    if (!custom) return;
    const id = ++reqId.current;
    if (!q.trim() && !cat) {
      setResults([]);
      setMore(false);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await findChannels(loginId, q, cat);
        if (id !== reqId.current) return;
        setResults(r.channels);
        setMore(r.more);
      } catch {
        if (id === reqId.current) setNote({ tone: "error", text: "Search failed. Try again." });
      } finally {
        if (id === reqId.current) setSearching(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q, cat, custom, loginId]);

  // ---------- list edits ----------

  /** Index to insert at for the chosen "Add to" heading: the end of that heading's block. */
  const insertIndex = (list: ListItem[]) => {
    if (target === "end") return list.length;
    const h = list.findIndex((i) => i.key === target);
    if (h < 0) return list.length;
    let i = h + 1;
    while (i < list.length && list[i].kind !== "group") i++;
    return i;
  };

  const add = (picks: PickChannel[]) => {
    const fresh = picks.filter((p) => p.channelId && !listed.has(p.channelId)).slice(0, Math.max(0, room));
    if (!fresh.length) return;
    setItems((list) => {
      const at = insertIndex(list);
      const next = [...list];
      next.splice(at, 0, ...fresh.map((p) => ({ ...p, kind: "channel" as const, key: newKey() })));
      return next;
    });
    if (picks.length > fresh.length && fresh.length === room) setNote({ tone: "warning", text: `The list is full: a player can have up to ${max} channels.` });
  };

  const removeKey = (key: string) => setItems((list) => list.filter((i) => i.key !== key));
  const removeChannel = (channelId: string) => setItems((list) => list.filter((i) => i.kind !== "channel" || i.channelId !== channelId));

  // Moves (see src/lib/channel-list-ops.ts): a category always moves with its channels.
  const move = (key: string, delta: -1 | 1) => setItems((list) => step(list, key, delta));
  const moveTo = (key: string, toKey: string, pos: Pos) => setItems((list) => dropOn(list, key, toKey, pos, collapsed));
  const flash = (key: string) =>
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-row="${key}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      el.classList.remove("flash");
      void el.offsetWidth;
      el.classList.add("flash");
    }, 0);
  const menuMove = (key: string, f: (list: ListItem[]) => ListItem[]) => {
    setItems(f);
    setMenuFor(null);
    flash(key);
  };

  // Collapsed categories show just their row; a channel dropped on one goes to its end.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  // Ticked channels, for moving or removing several at once. Shift-click ticks a range.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastTicked = useRef<string | null>(null);
  const tick = (key: string, on: boolean, range: boolean) => {
    // Worked out now: the updater below runs later, after lastTicked has moved on.
    const keys = items.filter((i) => i.kind === "channel").map((i) => i.key);
    const a = range && lastTicked.current ? keys.indexOf(lastTicked.current) : -1;
    const b = keys.indexOf(key);
    const span = a >= 0 && b >= 0 ? keys.slice(Math.min(a, b), Math.max(a, b) + 1) : [key];
    setSelected((s) => {
      const n = new Set(s);
      for (const k of span) {
        if (on) n.add(k);
        else n.delete(k);
      }
      return n;
    });
    lastTicked.current = key;
  };
  const tickGroup = (groupKey: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      for (const k of channelsOf(items, groupKey)) {
        if (on) n.add(k);
        else n.delete(k);
      }
      return n;
    });
  const moveSelected = (groupKey: string | null) => {
    const keys = new Set(selected);
    setItems((l) => manyToGroup(l, keys, groupKey));
    setSelected(new Set());
    if (groupKey) {
      setCollapsed((c) => {
        const n = new Set(c);
        n.delete(groupKey);
        return n;
      });
    }
    const first = items.find((i) => keys.has(i.key));
    if (first) flash(first.key);
  };
  const removeSelected = () => {
    const keys = new Set(selected);
    setItems((l) => l.filter((i) => !(i.kind === "channel" && keys.has(i.key))));
    setSelected(new Set());
  };

  // Row menu (one at a time) and typing a channel number.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [numFor, setNumFor] = useState<string | null>(null);
  useEffect(() => {
    if (!menuFor) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element).closest?.(".cl-menu, .cl-menu-btn")) setMenuFor(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menuFor]);
  const applyNumber = (key: string, value: string) => {
    setNumFor(null);
    const n = Number(value);
    if (!value.trim() || !Number.isInteger(n) || n < 1) return;
    setItems((list) => toNumber(list, key, n));
    flash(key);
  };

  // While dragging, the page scrolls by itself near the top and bottom of the window.
  useEffect(() => {
    if (!dragKey) return;
    let y = -1;
    let raf = 0;
    const track = (e: DragEvent) => (y = e.clientY);
    const tick = () => {
      const edge = 90;
      if (y >= 0 && y < edge) window.scrollBy(0, -Math.ceil((edge - y) / 4));
      else if (y > window.innerHeight - edge) window.scrollBy(0, Math.ceil((y - (window.innerHeight - edge)) / 4));
      raf = requestAnimationFrame(tick);
    };
    document.addEventListener("dragover", track);
    raf = requestAnimationFrame(tick);
    return () => {
      document.removeEventListener("dragover", track);
      cancelAnimationFrame(raf);
    };
  }, [dragKey]);

  const addHeading = () => {
    const key = newKey();
    setItems((list) => [...list, { kind: "group", name: "", key }]);
    setTimeout(() => document.querySelector<HTMLInputElement>(`[data-heading="${key}"]`)?.focus(), 0);
  };

  const rename = (key: string, name: string) =>
    setItems((list) => list.map((i) => (i.key === key && i.kind === "group" ? { ...i, name } : i)));

  // ---------- load / save ----------

  const load = (r: { items: ListItem[]; missing: string[]; cut: number } | { error: string }, from: string) => {
    if ("error" in r) return setNote({ tone: "error", text: r.error });
    setItems(r.items);
    const n = r.items.filter((i) => i.kind === "channel").length;
    const parts = [`Loaded ${n} channel${n === 1 ? "" : "s"} from ${from}.`];
    if (r.missing.length)
      parts.push(
        `${r.missing.length} not found on this playlist: ${r.missing.slice(0, 8).join(", ")}${r.missing.length > 8 ? "…" : ""}.`,
      );
    if (r.cut) parts.push(`${r.cut} left out (over ${max}).`);
    parts.push("Check the list, then press Save.");
    setNote({ tone: r.missing.length || r.cut ? "warning" : "info", text: parts.join(" ") });
  };

  const confirmReplace = () => count === 0 || window.confirm(`Replace the ${count} channels in the list below? Nothing is saved until you press Save.`);

  const onFile = async (file: File | undefined) => {
    if (!file || !confirmReplace()) return;
    setBusy(true);
    try {
      load(await importM3u(loginId, await file.text()), file.name);
    } catch {
      setNote({ tone: "error", text: "Couldn't read that file." });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const onCopy = async (fromId: string) => {
    if (!fromId || !confirmReplace()) return;
    setBusy(true);
    try {
      load(await copyList(loginId, fromId), copyFrom.find((c) => c.id === fromId)?.label.replace(/ \(\d+\)$/, "") ?? "that player");
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    startSaving(async () => {
      const r: { ok?: true; error?: string } = await saveChannelList(loginId, custom, items).catch(() => ({ error: "Saving failed. Try again." }));
      if (r.error) return setNote({ tone: "error", text: r.error });
      setSaved(snapshot(custom, items));
      setSavedAny(items.some((i) => i.kind === "channel"));
      setNote({
        tone: "success",
        text: custom
          ? `Saved. ${playerName} gets these ${count} channels the next time its app reloads the channel list.`
          : `Saved. ${playerName} gets the playlist's channels again the next time its app reloads the channel list.${count ? " Its own list is kept in case you switch back." : ""}`,
      });
    });

  const discard = () => {
    const [c] = JSON.parse(saved) as [boolean];
    setCustom(c);
    setItems(initialItemsRef.current);
    setNote(null);
  };
  // Discard goes back to the last save: keep the saved items around.
  const initialItemsRef = useRef(initialItems);
  useEffect(() => {
    if (!dirty) initialItemsRef.current = items;
  }, [dirty, items]);

  // ---------- render ----------

  const { number: numberOf, counts: groupCounts } = numbering(items);
  const firstGroupKey = headings[0]?.key;
  const lastIndex = items.length - 1;
  const groupName = (h: ListItem) => (h.kind === "group" && h.name.trim()) || "(unnamed category)";
  const selCount = channels.filter((c) => selected.has(c.key)).length;

  const saveButtons = (
    <>
      {dirty && (
        <button type="button" className="secondary" onClick={discard} disabled={saving}>
          Discard
        </button>
      )}
      <button type="button" onClick={save} disabled={!dirty || saving} aria-busy={saving}>
        {saving ? "Saving…" : "Save"}
      </button>
    </>
  );
  const catName = categories.find((c) => c.id === cat)?.name;
  const addable = results.filter((r) => r.channelId && !listed.has(r.channelId));

  return (
    <div className="cl">
      {note && (
        <MessageBar key={note.text} tone={note.tone}>
          {note.text}
        </MessageBar>
      )}

      <div className="card cl-mode" role="radiogroup" aria-label="Channels this player gets">
        <label className={`cl-choice${!custom ? " on" : ""}`}>
          <input type="radio" name="mode" checked={!custom} onChange={() => setCustom(false)} />
          <span>
            <strong>Same as the playlist</strong>
            <span className="sub">
              {visibleCount.toLocaleString()} channels, with the playlist&apos;s categories and order. Changes you make to the
              playlist reach this player too.
            </span>
          </span>
        </label>
        <label className={`cl-choice${custom ? " on" : ""}`}>
          <input type="radio" name="mode" checked={custom} onChange={() => setCustom(true)} />
          <span>
            <strong>Its own channel list</strong>
            <span className="sub">
              Up to {max} channels you pick, in your order, numbered 1, 2, 3… Categories you add become the folders on the TV, and
              the TV guide covers only these channels.
            </span>
          </span>
        </label>
      </div>

      {custom && (
        <div className="cl-panes">
          {/* ---------- Find ---------- */}
          <section className="card cl-find" aria-label="Find channels">
            <h2>Find channels</h2>
            <div className="cl-search">
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Channel name, e.g. fox news"
                aria-label="Search channels"
                autoFocus={count === 0}
              />
            </div>
            <div className="cl-filters">
              <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Playlist category">
                <option value="">All playlist categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.count.toLocaleString()}){c.hidden ? " · hidden" : ""}
                  </option>
                ))}
              </select>
              {headings.length > 0 && (
                <label className="cl-target">
                  Add to
                  <select value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="end">End of the list</option>
                    {headings.map((h) => (
                      <option key={h.key} value={h.key}>
                        {(h.kind === "group" && h.name.trim()) || "(unnamed category)"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {cat && !q.trim() && addable.length > 1 && (
              <button type="button" className="secondary cl-addall" disabled={room <= 0} onClick={() => add(addable)}>
                <Plus size={16} aria-hidden="true" /> Add all {Math.min(addable.length, room)} from {catName}
                {addable.length > room && room > 0 && <span className="muted"> (room for {room})</span>}
              </button>
            )}

            <ul className="cl-results" aria-busy={searching}>
              {results.map((r) => {
                const on = !!r.channelId && listed.has(r.channelId);
                return (
                  <li key={r.channelId} className={on ? "on" : undefined}>
                    <Logo src={r.logo} />
                    <span className="cl-name">
                      {r.name}
                      <span className="sub">
                        {r.category ?? "No category"}
                        {r.hidden && " · hidden on the playlist"}
                      </span>
                    </span>
                    {on ? (
                      <button type="button" className="secondary sm cl-added" onClick={() => removeChannel(r.channelId!)} title="Remove from the list">
                        <Check size={14} aria-hidden="true" /> Added
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="secondary sm"
                        disabled={room <= 0}
                        title={room <= 0 ? `The list is full (${max})` : undefined}
                        onClick={() => add([r])}
                        aria-label={`Add ${r.name}`}
                      >
                        <Plus size={14} aria-hidden="true" /> Add
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {!searching && (q.trim() || cat) && results.length === 0 && <p className="empty">No channels match.</p>}
            {!q.trim() && !cat && <p className="empty">Type part of a channel&apos;s name, or pick a category to see all of its channels.</p>}
            {more && <p className="hint">Showing the first {results.length}. Type more of the name to narrow it down.</p>}
          </section>

          {/* ---------- The list ---------- */}
          <section className="card cl-list" aria-label={`${playerName}'s channels`}>
            {/* Stays at the top of the window while scrolling the list. */}
            <div className={`cl-sticky${dirty ? " dirty" : ""}`}>
              <div className="cl-list-head">
                <h2>
                  On this player <span className={`count-pill${room <= 0 ? " full" : ""}`}>{count} / {max}</span>
                </h2>
                <span className="spacer" />
                <span className="cl-save-state">{dirty ? "Unsaved changes" : "All changes saved"}</span>
                {saveButtons}
              </div>
              <div className="cl-meter" aria-hidden="true">
                <span style={{ width: `${Math.min(100, (count / max) * 100)}%` }} />
              </div>
              {selCount > 0 && (
                <div className="cl-selbar" role="toolbar" aria-label="Selected channels">
                  <strong>{selCount} selected</strong>
                  <select
                    value=""
                    aria-label="Move the selected channels to a category"
                    onChange={(e) => e.target.value && moveSelected(e.target.value === "__lead" ? null : e.target.value)}
                  >
                    <option value="">Move to category…</option>
                    {headings.map((h) => (
                      <option key={h.key} value={h.key}>
                        {groupName(h)}
                      </option>
                    ))}
                    <option value="__lead">My channels (above the first category)</option>
                  </select>
                  <button type="button" className="secondary sm" onClick={removeSelected}>
                    <X size={14} aria-hidden="true" /> Remove
                  </button>
                  <span className="spacer" />
                  <button type="button" className="link" onClick={() => setSelected(new Set())}>
                    Clear selection
                  </button>
                </div>
              )}
            </div>
            <div className="cl-tools">
              <button type="button" className="secondary sm" onClick={addHeading} title="Adds a category (a folder on the TV) for the channels below it">
                <Plus size={14} aria-hidden="true" /> Category
              </button>
              <button type="button" className="link" disabled={busy} onClick={() => fileRef.current?.click()}>
                <Upload size={14} aria-hidden="true" /> Load from file
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".m3u,.m3u8,.txt,audio/x-mpegurl"
                hidden
                onChange={(e) => onFile(e.target.files?.[0])}
              />
              {savedAny ? (
                <a href={`/admin/players/${loginId}/channels/export`} download title={dirty ? "Downloads the last saved list" : undefined}>
                  <Download size={14} aria-hidden="true" /> Download backup (.m3u)
                </a>
              ) : (
                <span className="muted" title="Save the list first">
                  <Download size={14} aria-hidden="true" /> Download backup (.m3u)
                </span>
              )}
              {copyFrom.length > 0 && (
                <select value="" disabled={busy} onChange={(e) => onCopy(e.target.value)} aria-label="Copy another player's list" className="sm">
                  <option value="">Copy another player&apos;s list…</option>
                  {copyFrom.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              )}
              {headings.length > 0 &&
                (collapsed.size < headings.length ? (
                  <button type="button" className="link" onClick={() => setCollapsed(new Set(headings.map((h) => h.key)))}>
                    <ChevronsDownUp size={14} aria-hidden="true" /> Collapse all
                  </button>
                ) : (
                  <button type="button" className="link" onClick={() => setCollapsed(new Set())}>
                    <ChevronsUpDown size={14} aria-hidden="true" /> Expand all
                  </button>
                ))}
              {count > 0 && (
                <button
                  type="button"
                  className="link danger-link"
                  onClick={() => window.confirm("Remove every channel and category from the list? Nothing is saved until you press Save.") && setItems([])}
                >
                  Clear
                </button>
              )}
            </div>
            {missing > 0 && (
              <p className="hint warn-text">
                {missing} channel{missing === 1 ? " is" : "s are"} no longer on the playlist (shown faded). The TV skips
                {missing === 1 ? " it" : " them"}; {missing === 1 ? "it comes" : "they come"} back by itself if the provider lists
                {missing === 1 ? " it" : " them"} again.
              </p>
            )}

            {items.length === 0 ? (
              <p className="empty">No channels yet. Find them on the left and press Add, or load a saved .m3u file.</p>
            ) : (
              <ol className="cl-items" onDragEnd={() => (setDragKey(null), setOver(null), setArmed(null))}>
                {(() => {
                  let hidden = false; // inside a collapsed category
                  return items.map((it, idx) => {
                    if (it.kind === "group") hidden = collapsed.has(it.key);
                    else if (hidden) return null;
                    const isGroup = it.kind === "group";
                    const isCollapsed = isGroup && collapsed.has(it.key);
                    const isOver = over?.key === it.key && dragKey !== it.key;
                    const cls = [
                      isGroup ? "cl-heading" : "cl-channel",
                      isCollapsed ? "collapsed" : "",
                      dragKey === it.key ? "dragging" : "",
                      isOver ? (isCollapsed && !headings.some((h) => h.key === dragKey) ? "drop-into" : `drop-${over!.pos}`) : "",
                      it.kind === "channel" && !it.channelId ? "missing" : "",
                      menuFor === it.key ? "menu-open" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    const label = isGroup ? `category ${it.name || "(unnamed)"}` : it.name;
                    const upOff = isGroup ? it.key === firstGroupKey : idx === 0;
                    const downOff = isGroup ? !items.slice(idx + 1).some((r) => r.kind === "group") : idx === lastIndex;
                    const num = numberOf.get(it.key);
                    // The category a channel sits in (null = before the first category).
                    let inGroup: string | null = null;
                    if (!isGroup) for (let j = idx; j >= 0; j--) if (items[j].kind === "group") { inGroup = items[j].key; break; }
                    return (
                      <li
                        key={it.key}
                        data-row={it.key}
                        className={cls}
                        draggable={armed === it.key}
                        onDragStart={(e) => {
                          setDragKey(it.key);
                          setMenuFor(null);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", it.key);
                        }}
                        onDragOver={(e) => {
                          if (!dragKey) return;
                          e.preventDefault();
                          const r = e.currentTarget.getBoundingClientRect();
                          const pos: Pos = e.clientY < r.top + r.height / 2 ? "before" : "after";
                          if (over?.key !== it.key || over.pos !== pos) setOver({ key: it.key, pos });
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragKey && over) {
                            moveTo(dragKey, over.key, over.pos);
                            flash(dragKey);
                          }
                          setDragKey(null);
                          setOver(null);
                          setArmed(null);
                        }}
                      >
                        {isGroup ? (
                          (() => {
                            const own = channelsOf(items, it.key);
                            const n = own.filter((k) => selected.has(k)).length;
                            return (
                              <input
                                type="checkbox"
                                className="cl-check"
                                disabled={own.length === 0}
                                checked={own.length > 0 && n === own.length}
                                ref={(el) => {
                                  if (el) el.indeterminate = n > 0 && n < own.length;
                                }}
                                onChange={(e) => tickGroup(it.key, e.currentTarget.checked)}
                                aria-label={`Select all channels in ${label}`}
                                title="Select all its channels"
                              />
                            );
                          })()
                        ) : (
                          <input
                            type="checkbox"
                            className="cl-check"
                            checked={selected.has(it.key)}
                            onClick={(e) => tick(it.key, e.currentTarget.checked, e.shiftKey)}
                            onChange={() => {}}
                            aria-label={`Select ${it.name}`}
                            title="Select (Shift-click selects a range)"
                          />
                        )}
                        <span
                          className="cl-grip"
                          title={isGroup ? "Drag to move this category and its channels" : "Drag to move"}
                          onPointerDown={() => setArmed(it.key)}
                          onPointerUp={() => !dragKey && setArmed(null)}
                        >
                          <GripVertical size={16} aria-hidden="true" />
                        </span>
                        {isGroup ? (
                          <>
                            <button
                              type="button"
                              className="icon-btn cl-fold"
                              onClick={() => toggle(it.key)}
                              aria-expanded={!isCollapsed}
                              aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${label}`}
                            >
                              {isCollapsed ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                            </button>
                            <input
                              data-heading={it.key}
                              className="cl-heading-name"
                              value={it.name}
                              maxLength={40}
                              placeholder="Category name, e.g. News"
                              aria-label="Category name"
                              onChange={(e) => rename(it.key, e.target.value)}
                            />
                            <span className="muted cl-heading-count">
                              {groupCounts.get(it.key) ?? 0}
                              <span className="sr-only"> channels</span>
                            </span>
                          </>
                        ) : (
                          <>
                            {numFor === it.key ? (
                              <input
                                className="cl-num-input"
                                type="number"
                                min={1}
                                max={count}
                                defaultValue={num}
                                autoFocus
                                aria-label={`New number for ${it.name}`}
                                onFocus={(e) => e.currentTarget.select()}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") applyNumber(it.key, e.currentTarget.value);
                                  if (e.key === "Escape") setNumFor(null);
                                }}
                                onBlur={(e) => applyNumber(it.key, e.currentTarget.value)}
                              />
                            ) : (
                              <button type="button" className="cl-num" onClick={() => setNumFor(it.key)} title="Type a new number to move this channel">
                                {num}
                              </button>
                            )}
                            <Logo src={it.logo} />
                            <span className="cl-name">
                              {it.name}
                              <span className="sub">
                                {!it.channelId ? "No longer on the playlist" : (it.category ?? "No category")}
                                {it.hidden && " · hidden on the playlist"}
                              </span>
                            </span>
                          </>
                        )}
                        <span className="cl-row-actions">
                          <button type="button" className="icon-btn cl-step" disabled={upOff} onClick={() => (move(it.key, -1), flash(it.key))} aria-label={`Move ${label} up`}>
                            <ArrowUp size={16} aria-hidden="true" />
                          </button>
                          <button type="button" className="icon-btn cl-step" disabled={downOff} onClick={() => (move(it.key, 1), flash(it.key))} aria-label={`Move ${label} down`}>
                            <ArrowDown size={16} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn cl-menu-btn"
                            aria-haspopup="menu"
                            aria-expanded={menuFor === it.key}
                            onClick={() => setMenuFor(menuFor === it.key ? null : it.key)}
                            aria-label={`More moves for ${label}`}
                            title="Move to…"
                          >
                            <Ellipsis size={16} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => removeKey(it.key)}
                            aria-label={`Remove ${label}`}
                            title={isGroup ? "Remove the category (its channels stay, under the category above)" : "Remove"}
                          >
                            <X size={16} aria-hidden="true" />
                          </button>
                        </span>
                        {menuFor === it.key && (
                          <div className="cl-menu" role="menu">
                            {/* Phones hide the ↑ ↓ buttons to leave room for the name; these take their place. */}
                            <button type="button" role="menuitem" className="menu-item cl-step-item" disabled={upOff} onClick={() => menuMove(it.key, (l) => step(l, it.key, -1))}>
                              Move up
                            </button>
                            <button type="button" role="menuitem" className="menu-item cl-step-item" disabled={downOff} onClick={() => menuMove(it.key, (l) => step(l, it.key, 1))}>
                              Move down
                            </button>
                            <button type="button" role="menuitem" className="menu-item" disabled={upOff} onClick={() => menuMove(it.key, (l) => toEnd(l, it.key, "top"))}>
                              Move to top
                            </button>
                            <button type="button" role="menuitem" className="menu-item" disabled={downOff} onClick={() => menuMove(it.key, (l) => toEnd(l, it.key, "bottom"))}>
                              Move to bottom
                            </button>
                            {!isGroup && (
                              <>
                                <button type="button" role="menuitem" className="menu-item" onClick={() => (setMenuFor(null), setNumFor(it.key))}>
                                  Move to number…
                                </button>
                                {headings.length > 0 && <div className="cl-menu-label">Move to category</div>}
                                {headings.map((h) => (
                                  <button
                                    key={h.key}
                                    type="button"
                                    role="menuitem"
                                    className="menu-item"
                                    disabled={inGroup === h.key}
                                    onClick={() => menuMove(it.key, (l) => toGroup(l, it.key, h.key))}
                                  >
                                    {groupName(h)}
                                    {inGroup === h.key && <span className="muted"> · here now</span>}
                                  </button>
                                ))}
                                {headings.length > 0 && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="menu-item"
                                    disabled={inGroup === null}
                                    onClick={() => menuMove(it.key, (l) => toGroup(l, it.key, null))}
                                  >
                                    My channels <span className="muted">(above the first category)</span>
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  });
                })()}
              </ol>
            )}
            {items.length > 0 && items[0].kind === "channel" && headings.length > 0 && (
              <p className="hint">Channels above the first category go in “My channels”.</p>
            )}
          </section>
        </div>
      )}

      {!custom && (
        <div className={`cl-savebar${dirty ? " dirty" : ""}`}>
          <span className="muted">{dirty ? "Unsaved changes. The player doesn't see them until you save." : "All changes saved."}</span>
          <span className="spacer" />
          {saveButtons}
        </div>
      )}
    </div>
  );
}

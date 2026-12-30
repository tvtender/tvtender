"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";

type User = { id: string; email: string | null; name: string | null };
type Action = (formData: FormData) => void | Promise<void>;

/** One "Add source" form: the Type dropdown decides which fields follow. */
export function AddSourceForm({
  users,
  initialType,
  createXtream,
  createPlaylist,
  initialOwner,
}: {
  users: User[];
  /** Coming from a person's card on People: "Belongs to" starts on them. */
  initialOwner?: string;
  initialType: "XTREAM" | "M3U";
  createXtream: Action;
  createPlaylist: Action;
}) {
  const [type, setType] = useState(initialType);
  const m3u = type === "M3U";

  return (
    <form action={m3u ? createPlaylist : createXtream} className="edit-grid" style={{ marginTop: 0 }}>
      <label>
        Type
        <select name="type" value={type} onChange={(e) => setType(e.target.value as "XTREAM" | "M3U")}>
          <option value="XTREAM">Xtream Codes (server + username + password)</option>
          <option value="M3U">M3U playlist URL</option>
        </select>
      </label>
      <label>
        Belongs to
        <select name="ownerUserId" defaultValue={users.some((u) => u.id === initialOwner) ? initialOwner : ""}>
          <option value="">Nobody yet (give it to someone later)</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>{u.name && u.email ? `${u.name} (${u.email})` : u.name || u.email}</option>
          ))}
        </select>
      </label>
      <label>
        Name
        <input name="name" placeholder={m3u ? "e.g. My provider (M3U)" : "e.g. My provider"} maxLength={80} />
      </label>

      {m3u ? (
        <>
          <label>
            Playlist URL
            <input name="url" type="url" required placeholder="http://provider.example/get.php?username=…&type=m3u_plus" />
          </label>
          <label>
            Streams at once <span className="muted">(optional)</span>
            <input name="maxConnections" type="number" min={1} max={99} placeholder="1" style={{ width: 120 }} />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6, alignSelf: "end", minHeight: 32 }}>
            <input type="checkbox" className="switch" role="switch" name="plain" /> Plain playlist only (don&apos;t try Xtream)
          </label>
        </>
      ) : (
        <>
          <label className="tall">
            <span>
              Server URLs <span className="muted">(one per line, best first; a DNS list or M3U link is fine)</span>
            </span>
            <textarea name="urls" rows={3} required placeholder={"http://provider.example\nhttp://backup-domain.example"} />
          </label>
          <label>
            Username
            <input name="username" autoComplete="off" />
          </label>
          <label>
            Password
            <input name="password" type="password" autoComplete="new-password" />
          </label>
        </>
      )}

      <label className="wide">
        Notes <span className="muted">(optional, only admins see them)</span>
        <input name="notes" maxLength={2000} placeholder="e.g. account no., renewal date, who pays" />
      </label>

      <div className="wide list-row" style={{ padding: 0 }}>
        <p className="hint" style={{ margin: 0, flex: 1, minWidth: 220 }}>
          {m3u ? (
            <>
              Channels refresh every 12 hours (you can change that later); movies and series are skipped. A <code>get.php?username=…&amp;password=…</code>{" "}
              link is added as Xtream Codes when that login works. The URL is stored encrypted.
            </>
          ) : (
            <>The password is stored encrypted. The login is checked and the first sync starts right away.</>
          )}
        </p>
        <SubmitButton pendingText="Adding & testing…">Add, test &amp; sync</SubmitButton>
      </div>
    </form>
  );
}

import { decryptSecret } from "@/lib/crypto";
import { pageBaseUrl } from "@/lib/page-url";
import { playerHttpUrl } from "@/lib/player";
import { CopyCode, CopyField } from "@/components/CopyButton";

type Login = { username: string; passwordEnc: string };

/** What a user types into TiviMate / IPTV Smarters ("Xtream Codes" login), plus M3U/EPG links. */
export async function PlayerLoginDetails({ login }: { login: Login }) {
  const base = await pageBaseUrl();
  const password = decryptSecret(login.passwordEnc);
  const http = playerHttpUrl();
  const q = `username=${encodeURIComponent(login.username)}&password=${encodeURIComponent(password)}`;
  return (
    <div style={{ display: "grid", gap: "0.6rem" }}>
      <div style={{ display: "grid", gap: "0.6rem", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <CopyField label="Server" value={base} />
        <CopyField label="Username" value={login.username} />
        <CopyField label="Password" value={password} />
      </div>
      {http && (
        <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
          If the app logs in but channels won&apos;t play (common with Android&apos;s built-in player), use server{" "}
          <CopyCode label="Server (plain http)" value={http} /> instead: same username and password.
        </p>
      )}
      <details>
        <summary className="muted" style={{ cursor: "pointer" }}>M3U and EPG links (for apps without Xtream login)</summary>
        <div style={{ display: "grid", gap: "0.6rem", marginTop: "0.6rem" }}>
          <CopyField label="M3U playlist" value={`${base}/get.php?${q}&type=m3u_plus&output=ts`} />
          <CopyField label="EPG (XMLTV)" value={`${base}/xmltv.php?${q}`} />
          {http && (
            <CopyField label="M3U playlist (plain http, if channels won't play)" value={`${http}/get.php?${q}&type=m3u_plus&output=ts`} />
          )}
        </div>
      </details>
    </div>
  );
}

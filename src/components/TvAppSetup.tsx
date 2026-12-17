import { headers } from "next/headers";
import { cancelAppCode, createAppCode } from "@/app/admin/sources/player-actions";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyBlock } from "@/components/CopyButton";
import { decryptSecret } from "@/lib/crypto";
import { CODE_DAYS, typedServerAddress } from "@/lib/tv-apps";

type Login = { id: string; appCodeEnc: string | null; appCodeExpiresAt: Date | null };

async function baseUrl() {
  const env = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  if (env) return env;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}

/** People → player details, when Settings → TV Tender apps is on: a one-time code to set up a TV running the app. */
export async function TvAppSetup({ login }: { login: Login }) {
  const live = login.appCodeEnc && login.appCodeExpiresAt && login.appCodeExpiresAt > new Date();
  const code = live ? decryptSecret(login.appCodeEnc!) : null;
  const expired = !live && login.appCodeEnc != null;
  const message = code ? `Server address: ${typedServerAddress(await baseUrl())}\nSetup code: ${code}` : "";
  const until = login.appCodeExpiresAt?.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  return (
    <div className="app-setup">
      <div className="app-setup-head">
        <strong>TV Tender Player</strong>
        <span className="muted">Set up a TV running TV Tender Player with a one-time code.</span>
      </div>
      {code ? (
        <>
          <div className="app-setup-code">
            <span className="big">{code}</span>
            <div className="app-setup-meta">
              Valid until {until} · works once
              <br />
              Text this to whoever sets up the TV:
            </div>
          </div>
          <div className="app-setup-line">
            <CopyBlock label="Message for the TV" value={message} />
            <form action={cancelAppCode}>
              <input type="hidden" name="id" value={login.id} />
              <SubmitButton className="link" pendingText="Canceling…">Cancel code</SubmitButton>
            </form>
          </div>
        </>
      ) : (
        <form action={createAppCode} className="row-form">
          <input type="hidden" name="id" value={login.id} />
          <SubmitButton className="secondary" pendingText="Creating…">Create setup code</SubmitButton>
          <span className="muted" style={{ fontSize: "12px" }}>
            {expired ? "The last code expired. " : ""}A code works once, for {CODE_DAYS} days.
          </span>
        </form>
      )}
    </div>
  );
}

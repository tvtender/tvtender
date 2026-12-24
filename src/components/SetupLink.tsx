import { cancelSetupLink, createSetupLink } from "@/app/admin/setup-actions";
import { CopyField } from "@/components/CopyButton";
import { QrCode } from "@/components/QrCode";
import { SubmitButton } from "@/components/SubmitButton";
import { pageBaseUrl } from "@/lib/page-url";
import { SETUP_DAYS, setupPath, setupState } from "@/lib/setup-link";

type Login = { id: string; setupEnc: string | null; setupAt: Date | null; setupExpiresAt: Date | null; lastListAt: Date | null };

/** The link and QR code to a player's setup page, or the button that makes one. On Home (first TV) and on People. */
export async function SetupLink({ login, back }: { login: Login; back: "home" | "users" }) {
  const state = setupState(login);
  const hidden = (
    <>
      <input type="hidden" name="id" value={login.id} />
      <input type="hidden" name="back" value={back} />
    </>
  );
  if (state !== "live" && back === "users") {
    const why = state === "expired" ? "The last link expired. " : state === "connected" ? "The TV connected, so the last link stopped working. " : "";
    return (
      <form action={createSetupLink}>
        {hidden}
        <SubmitButton className="secondary" title={`${why}A page with the steps and this login, for a phone next to the TV.`} pendingText="Creating…">Create setup link</SubmitButton>
      </form>
    );
  }
  if (state !== "live") {
    return (
      <form action={createSetupLink} className="row-form">
        {hidden}
        <SubmitButton pendingText="Creating…">Create setup link</SubmitButton>
        <span className="muted" style={{ fontSize: "12px" }}>
          {state === "expired" && "The last link expired. "}
          {state === "connected" && "The TV connected, so the last link stopped working. "}
        </span>
      </form>
    );
  }
  const url = `${await pageBaseUrl()}${setupPath(login)}`;
  const until = login.setupExpiresAt!.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const localhost = /^https?:\/\/(localhost|127\.|\[::1\])/i.test(url);
  return (
    <div className="setup-link">
      <QrCode value={url} label="QR code for the setup page" />
      <div className="setup-link-text">
        <strong>Scan this with a phone next to the TV</strong>
        <p>
          It opens a page with the steps for the TV&apos;s app and everything to type in. Not there yourself? Send the
          link to whoever is.
        </p>
        <CopyField label="Setup link" value={url} />
        {localhost && (
          <p className="warn-text">
            This address only works on this computer. Open TV Tender on its network address (like http://192.168.1.10:3100)
            to get a link a phone can open.
          </p>
        )}
        <div className="setup-link-foot">
          <span>
            Anyone with this link can use this TV&apos;s login. It stops working when the TV connects, or on {until} (after{" "}
            {SETUP_DAYS} days).
          </span>
          <form action={cancelSetupLink}>
            {hidden}
            <SubmitButton className="link" pendingText="Canceling…">Cancel link</SubmitButton>
          </form>
        </div>
      </div>
    </div>
  );
}

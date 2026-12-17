// TV Tender apps (Settings → TV Tender apps): one-time setup codes that hand a TV running the TV Tender
// app its player login, so nobody types a username and password on a remote. The app then uses the
// ordinary player endpoints (player_api.php, /live redirects, xmltv.php); video never passes through here.
import { randomInt } from "node:crypto";
import { db } from "./db";
import { sha256 } from "./crypto";

/** How long a setup code works (it also stops working once used or cancelled). */
export const CODE_DAYS = 7;

// Crockford base32: no I, L, O or U, so codes read aloud or typed on a remote can't be mixed up.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Is the TV Tender apps switch on? Off by default. */
export async function tvAppsOn(): Promise<boolean> {
  const row = await db.appSettings.findUnique({ where: { id: 1 }, select: { tvApps: true } });
  return row?.tvApps ?? false;
}

/** A fresh code, e.g. "K7QF-2M9X" (40 bits). */
export function newSetupCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** What a TV sent, as the 8 characters that are hashed: case, spaces and dashes ignored, I/L read as 1 and O as 0. */
export function normalizeSetupCode(input: string): string | null {
  const s = input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  return s.length === 8 && [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

export const setupCodeHash = (normalized: string) => sha256(`tv-setup:${normalized}`);

/** The address to give out for typing on a TV: PUBLIC_URL without "https://", e.g. "tv.example.com". */
export function typedServerAddress(base: string): string {
  return base.replace(/^https:\/\//i, "").replace(/\/+$/, "");
}

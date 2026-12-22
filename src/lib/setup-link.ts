// A player's setup page, /tv/<token>: opened from a link or QR code on a phone next to the TV, without signing in.
// It shows that one TV's login and the steps for its app, so the link is as good as the login. It has a long random
// token (stored as a hash, plus encrypted so the admin can see the link again), and stops showing the login once
// the TV has connected, after SETUP_DAYS, or when the admin cancels it or revokes the player.
import { decryptSecret, encryptSecret, randomToken, sha256 } from "./crypto";
import { db } from "./db";
import { CODE_DAYS, newSetupCode, normalizeSetupCode, setupCodeHash, tvAppsOn } from "./tv-apps";

export const SETUP_DAYS = 7;

type Setup = { setupEnc: string | null; setupAt: Date | null; setupExpiresAt: Date | null; lastListAt: Date | null };

/** "connected": the TV's app downloaded its channel list after the link was made. */
export function setupState(l: Setup, now = Date.now()): "none" | "expired" | "connected" | "live" {
  if (!l.setupEnc || !l.setupAt || !l.setupExpiresAt) return "none";
  if (l.setupExpiresAt.getTime() <= now) return "expired";
  if (l.lastListAt && l.lastListAt > l.setupAt) return "connected";
  return "live";
}

export const setupPath = (l: { setupEnc: string | null }) => `/tv/${decryptSecret(l.setupEnc!)}`;

/** Makes a new link for a player (an earlier one stops working), with a TV Tender Player code when those are on. */
export async function makeSetupLink(loginId: string) {
  const token = randomToken(16);
  const now = new Date();
  const login = await db.playerLogin.update({
    where: { id: loginId, revokedAt: null },
    data: {
      setupHash: sha256(token),
      setupEnc: encryptSecret(token),
      setupAt: now,
      setupExpiresAt: new Date(now.getTime() + SETUP_DAYS * 86_400_000),
    },
    select: { id: true, userId: true },
  });
  if (await tvAppsOn()) {
    // A fresh code, so it lasts as long as the link.
    const code = newSetupCode();
    await db.playerLogin.update({
      where: { id: loginId },
      data: {
        appCodeHash: setupCodeHash(normalizeSetupCode(code)!),
        appCodeEnc: encryptSecret(code),
        appCodeExpiresAt: new Date(now.getTime() + CODE_DAYS * 86_400_000),
      },
    });
  }
  return login;
}

export const NO_APP_CODE = { appCodeHash: null, appCodeEnc: null, appCodeExpiresAt: null } as const;
export const NO_SETUP_LINK = { setupHash: null, setupEnc: null, setupAt: null, setupExpiresAt: null } as const;

/** The player behind a token, or null when the link doesn't work (unknown, expired, canceled, revoked, paused). */
export async function findSetup(token: string) {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) return null;
  const login = await db.playerLogin.findUnique({
    where: { setupHash: sha256(token) },
    include: { user: { select: { name: true, email: true, disabled: true } }, source: { select: { enabled: true } } },
  });
  if (!login || login.revokedAt || login.user.disabled || !login.source.enabled) return null;
  const state = setupState(login);
  return state === "live" || state === "connected" ? { login, state } : null;
}

// TV Tender Player and this server are released on their own, so each tells the other when it's too old. This is
// the server's side: the oldest app that has everything this server offers. Raise it when the server starts to
// count on something in a newer app. The app reads it from /api/health.
export const PLAYER_MIN = "0.3.0";
/** Installs TV Tender Player with the Downloader app: leads to https://tvtender.app/player.apk, the newest version. */
export const DOWNLOADER_CODE = "6976989";
export const PLAYER_PAGE = "https://tvtender.app/players";

/** "0.2.8" from "TVTender-TV/0.2.8 (Linux; Android 14; …)", or null for any other app. */
export function playerVersion(userAgent: string | null | undefined): string | null {
  return /^TVTender-TV\/(\d+\.\d+\.\d+(?:-rc\.\d+)?)/.exec(userAgent ?? "")?.[1] ?? null;
}

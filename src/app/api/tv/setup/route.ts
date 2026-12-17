// The TV Tender app swaps a one-time setup code for its player login. POST {"code":"K7QF-2M9X"}.
// 200 {name, server, httpServer, username, password}; 404 {error:"off"} when Settings → TV Tender apps
// is off; 400 {error:"code"} for a wrong, used, cancelled or expired code; 429 {error:"rate"}.
import { audit } from "@/lib/audit";
import { decryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { clientIp, noStore, playerHttpUrl, publicUrl } from "@/lib/player";
import { rateLimit } from "@/lib/ratelimit";
import { normalizeSetupCode, setupCodeHash, tvAppsOn } from "@/lib/tv-apps";

export const dynamic = "force-dynamic";

const WINDOW_MS = 15 * 60_000;
const json = (body: unknown, status = 200) => Response.json(body, noStore({ status }));

export async function POST(req: Request) {
  if (!(await tvAppsOn())) return json({ error: "off" }, 404);
  // Codes have 40 bits: 10 tries per address and 60 in all per 15 minutes keeps guessing hopeless.
  const ip = clientIp(req);
  if (!rateLimit(`tv-setup:${ip}`, 10, WINDOW_MS) || !rateLimit("tv-setup:all", 60, WINDOW_MS)) return json({ error: "rate" }, 429);

  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? normalizeSetupCode(body.code.slice(0, 32)) : null;
  if (!code) return json({ error: "code" }, 400);

  const hash = setupCodeHash(code);
  const login = await db.playerLogin.findUnique({
    where: { appCodeHash: hash },
    select: { id: true, name: true, username: true, passwordEnc: true, appCodeExpiresAt: true, revokedAt: true, user: { select: { disabled: true } } },
  });
  if (!login || login.revokedAt || login.user.disabled || !login.appCodeExpiresAt || login.appCodeExpiresAt <= new Date()) {
    return json({ error: "code" }, 400);
  }
  // Clearing only while the code is still there makes it work once, even if two TVs send it at the same moment.
  const cleared = await db.playerLogin.updateMany({
    where: { id: login.id, appCodeHash: hash },
    data: { appCodeHash: null, appCodeEnc: null, appCodeExpiresAt: null },
  });
  if (cleared.count !== 1) return json({ error: "code" }, 400);

  await audit(null, "player_login.app_setup", login.id);
  return json({
    name: login.name,
    server: publicUrl(req),
    httpServer: playerHttpUrl(),
    username: login.username,
    password: decryptSecret(login.passwordEnc),
  });
}

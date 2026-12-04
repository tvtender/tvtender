import { db } from "@/lib/db";
import { tvAppsOn } from "@/lib/tv-apps";
import { appVersion } from "@/lib/version";

export const dynamic = "force-dynamic";

// Docker's health check, and the TV Tender app's home-network search: with Settings → TV Tender apps on,
// the answer also says this is TV Tender and which version, so the app can list it. Off: just ok.
export async function GET() {
  try {
    await db.$queryRaw`SELECT 1`;
    if (await tvAppsOn()) return Response.json({ ok: true, app: "tvtender", version: appVersion().version });
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}

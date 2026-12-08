// Settings → Network polls this while a switch is under way. Admin session only.
import { getSession } from "@/lib/auth";
import { readStatus, switchView } from "@/lib/network";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const session = await getSession();
  const headers = { "Cache-Control": "no-store" };
  if (!session || session.user.role !== "ADMIN") return Response.json({ error: "admin login required" }, { status: 401, headers });
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const s = await readStatus();
  return Response.json(s ? switchView(s, id) : { phase: "unavailable" }, { headers });
}

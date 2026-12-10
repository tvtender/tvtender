// /series/{user}/{pass}/{id}.{ext} -> 302 to the provider, when films & series are shown for this TV.
import { redirectToVod } from "@/lib/redirect-stream";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ username: string; password: string; file: string }> };

async function handle(req: Request, { params }: Params) {
  const { username, password, file } = await params;
  return redirectToVod(req, "series", username, password, file);
}

export const GET = handle;
export const HEAD = handle;

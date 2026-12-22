import { NextResponse, type NextRequest } from "next/server";

// Cheap gate only: redirects requests without a session cookie to /login.
// Real validation (expiry, disabled users, roles) happens server-side in src/lib/auth.ts.
// "/network/keep": keeping a network change from its new address, before signing in there (needs the change's id).
const PUBLIC_PATHS = ["/login", "/setup", "/network/keep", "/api/health", "/api/tv", "/player_api.php", "/get.php", "/xmltv.php"];
// Player endpoints authenticate with their own credentials (src/lib/player.ts).
// "/tv/<token>" is a TV's setup page: its random token is the key (src/lib/setup-link.ts).
// Note "/live/" with a slash: the /live web page itself stays behind the session check.
const PUBLIC_PREFIXES = ["/live/", "/timeshift/", "/movie/", "/series/", "/tv/"];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/")) ||
    PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))
  ) {
    return NextResponse.next();
  }
  if (!req.cookies.has("iptv_session")) {
    return NextResponse.redirect(new URL("/login", req.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};

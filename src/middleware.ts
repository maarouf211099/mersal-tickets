import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";

// /api/integrations/* بتتحقق بسر مشترك جوه الـroute نفسه (مش بجلسة)
const PUBLIC = ["/login", "/api/health", "/sso/callback", "/api/portal/summary", "/api/integrations"];

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p + "/"))) return NextResponse.next();

  const userId = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (userId) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // /api/uploads برّه الـmiddleware: الـmiddleware بيقرا الـbody بحد 10 ميجا — والـroute بيتحقق من الجلسة بنفسه
  matcher: ["/((?!_next/static|_next/image|favicon.svg|api/uploads).*)"],
};

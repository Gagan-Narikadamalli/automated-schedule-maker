import { NextRequest, NextResponse } from "next/server";
import {
  validReader,
  hasManagerSession,
  MANAGER_COOKIE,
} from "@/lib/api/managerSession";
export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (
    path === "/read-only" &&
    request.method === "GET" &&
    validReader(request.cookies.get(MANAGER_COOKIE)?.value)
  )
    return NextResponse.next();
  if (
    path === "/login" ||
    path === "/api/session" ||
    hasManagerSession(request.cookies.get(MANAGER_COOKIE)?.value)
  )
    return NextResponse.next();
  if (path.startsWith("/api/"))
    return NextResponse.json(
      { error: "Please sign in." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  return NextResponse.redirect(new URL("/login", request.url));
}
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

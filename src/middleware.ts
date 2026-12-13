/** Locale routing: every page lives under /en or /ar. API and assets are untouched. */
import { NextResponse, type NextRequest } from "next/server";

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (/^\/(en|ar)(\/|$)/.test(pathname)) return NextResponse.next();
  const pref = req.cookies.get("locale")?.value ?? (req.headers.get("accept-language")?.toLowerCase().startsWith("ar") ? "ar" : "en");
  // Relative Location: the standalone server's nextUrl says "localhost" even when the app was opened at 127.0.0.1,
  // and the desktop app trusts only its exact origin (bridge, cookies). The browser keeps the host it used.
  const to = `/${pref === "ar" ? "ar" : "en"}${pathname === "/" ? "" : pathname}${req.nextUrl.search}`;
  return new NextResponse(null, { status: 307, headers: { Location: to } });
}

export const config = { matcher: ["/((?!api|_next|favicon.ico|manifest.webmanifest|icon.svg|.*\\..*).*)"] };

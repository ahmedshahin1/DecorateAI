/** Locale routing: every page lives under /en or /ar. API and assets are untouched. */
import { NextResponse, type NextRequest } from "next/server";

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (/^\/(en|ar)(\/|$)/.test(pathname)) return NextResponse.next();
  const pref = req.cookies.get("locale")?.value ?? (req.headers.get("accept-language")?.toLowerCase().startsWith("ar") ? "ar" : "en");
  const url = req.nextUrl.clone();
  url.pathname = `/${pref === "ar" ? "ar" : "en"}${pathname === "/" ? "" : pathname}`;
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/((?!api|_next|favicon.ico|manifest.webmanifest|icon.svg|.*\\..*).*)"] };

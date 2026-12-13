/** Locale routing: every page lives under /en or /ar. API and assets are untouched. */
import { NextResponse, type NextRequest } from "next/server";

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (/^\/(en|ar)(\/|$)/.test(pathname)) return NextResponse.next();
  const pref = req.cookies.get("locale")?.value ?? (req.headers.get("accept-language")?.toLowerCase().startsWith("ar") ? "ar" : "en");
  // Absolute URL built from the Host the browser used: the standalone server's nextUrl says "localhost" even when the
  // app was opened at 127.0.0.1 (which would move the desktop window to another origin), and Next rejects a relative
  // Location in middleware.
  const to = `/${pref === "ar" ? "ar" : "en"}${pathname === "/" ? "" : pathname}${req.nextUrl.search}`;
  const host = req.headers.get("host");
  const fwd = (req.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim();
  const proto = fwd === "https" || fwd === "http" ? fwd : req.nextUrl.protocol.replace(":", "");
  return NextResponse.redirect(host && /^[\w.\-\[\]:]+$/.test(host) ? new URL(to, `${proto}://${host}`) : new URL(to, req.url), 307);
}

export const config = { matcher: ["/((?!api|_next|favicon.ico|manifest.webmanifest|icon.svg|.*\\..*).*)"] };

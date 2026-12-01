/** Helpers for server components and route handlers. */
import { notFound, redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { isLocale, type Locale } from "@/lib/i18n";
import { getCurrentUser, HttpError, requireUser, type CurrentUser } from "@/server/auth/session";

export async function localeFrom(params: Promise<{ locale: string }>): Promise<Locale> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return locale;
}

export async function requirePageUser(locale: Locale): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) redirect(`/${locale}/sign-in`);
  return u;
}

/** Wraps an API route: auth + uniform, non-leaky error responses. */
export function api<C>(fn: (req: Request, user: CurrentUser, ctx: C) => Promise<Response | unknown>, opts: { public?: boolean } = {}) {
  return async (req: Request, ctx: C): Promise<Response> => {
    try {
      const user = opts.public ? ((await getCurrentUser()) as CurrentUser) : await requireUser();
      const out = await fn(req, user, ctx);
      return out instanceof Response ? out : NextResponse.json(out);
    } catch (e) {
      if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
      if (e instanceof ZodError) return NextResponse.json({ error: "Invalid request", issues: e.issues.slice(0, 5).map((i) => i.message) }, { status: 422 });
      console.error("[api]", e);
      return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
    }
  };
}

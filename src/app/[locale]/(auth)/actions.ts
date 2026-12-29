"use server";
/** Sign-up / sign-in / sign-out server actions (local auth; see server/auth/session.ts). */
import { redirect } from "next/navigation";
import { z } from "zod";
import { env } from "@/config/env";
import { isLocale } from "@/lib/i18n";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { createSession, destroySession } from "@/server/auth/session";
import { mayJoin } from "@/server/auth/sign-up-policy";
import { q, q1, tx } from "@/server/db";
import { headers } from "next/headers";
import { clientIp, rateLimit } from "@/lib/rate-limit";

async function limitAuth(): Promise<boolean> {
  try {
    rateLimit(`auth:${clientIp(await headers())}`, 10, 10 * 60_000);
    return true;
  } catch {
    return false;
  }
}

export type AuthState = { error?: "invalid" | "exists" | "weak" | "invite" } | undefined;

const SignUp = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8).max(200),
  name: z.string().trim().max(120).optional(),
  user_type: z.enum(["customer", "designer", "merchant"]).default("customer"),
  locale: z.string(),
  invite: z.string().max(200).default(""),
});

export async function signUpAction(_: AuthState, form: FormData): Promise<AuthState> {
  if (!(await limitAuth())) return { error: "invalid" };
  const parsed = SignUp.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues.some((i) => i.path[0] === "password") ? "weak" : "invalid" };
  const d = parsed.data;
  const locale = isLocale(d.locale) ? d.locale : "en";
  const join = mayJoin(d.invite);
  if (!join.ok) return { error: "invite" };
  if (await q1("select 1 from profiles where email=$1", [d.email])) return { error: "exists" };
  const admins = env().ADMIN_EMAILS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  // Desktop app: the first account created on this computer is its owner (manages the catalog's 3-D assets and the AI engine).
  // The same holds for a source checkout run on this computer (pnpm dev): its first account manages the local engine.
  const desktopOwner = (process.env.DECORATE_DESKTOP === "1" || process.env.NODE_ENV === "development") && !(await q1("select 1 from profiles where is_platform_admin limit 1"));
  const hash = await hashPassword(d.password);
  const userId = await tx(async (c) => {
    const u = await c.query<{ id: string }>(
      "insert into profiles(email, password_hash, display_name, user_type, locale, country, currency, is_platform_admin) values ($1,$2,$3,$4,$5,'EG','EGP',$6) returning id",
      [d.email, hash, d.name || null, d.user_type, locale, (admins.includes(d.email) && join.owner) || desktopOwner],
    );
    const id = u.rows[0]!.id;
    if (d.user_type === "merchant" || d.user_type === "designer") {
      // Merchant orgs wait for admin approval; designer studios are active immediately.
      const kind = d.user_type === "merchant" ? "merchant" : "studio";
      const slug = `${(d.name || d.email.split("@")[0] || "org").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}-${id.slice(0, 6)}`;
      const o = await c.query<{ id: string }>("insert into organizations(name, slug, kind, status) values ($1,$2,$3,$4) returning id", [d.name || d.email, slug, kind, kind === "merchant" ? "pending" : "active"]);
      await c.query("insert into organization_members(organization_id, user_id, role) values ($1,$2,'owner')", [o.rows[0]!.id, id]);
      if (kind === "merchant") await c.query("insert into merchant_profiles(organization_id) values ($1)", [o.rows[0]!.id]);
    }
    await c.query("insert into audit_logs(actor_user_id, action, target_type, target_id) values ($1,'user.sign_up','profile',$2)", [id, id]);
    return id;
  });
  await createSession(userId);
  redirect(`/${locale}/projects`);
}

export async function signInAction(_: AuthState, form: FormData): Promise<AuthState> {
  if (!(await limitAuth())) return { error: "invalid" };
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const localeRaw = String(form.get("locale") ?? "en");
  const locale = isLocale(localeRaw) ? localeRaw : "en";
  const u = await q1<{ id: string; password_hash: string | null; status: string }>("select id, password_hash, status from profiles where email=$1", [email]);
  // Same message whether the email exists or not.
  if (!u || u.status !== "active" || !(await verifyPassword(password, u.password_hash))) return { error: "invalid" };
  await createSession(u.id);
  await q("delete from sessions where user_id=$1 and expires_at < now()", [u.id]);
  redirect(`/${locale}/projects`);
}

export async function signOutAction(form: FormData) {
  await destroySession();
  const l = String(form.get("locale") ?? "en");
  redirect(`/${isLocale(l) ? l : "en"}`);
}

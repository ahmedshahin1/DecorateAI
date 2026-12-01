/**
 * Local session auth for the zero-cost prototype.
 *
 * Why not Supabase Auth right now: the founder authorised $0 and a fully
 * local setup. Identity lives in `profiles`; when moving to Supabase the
 * profile id becomes auth.users.id and this module is swapped for the
 * Supabase SSR client — callers only use getCurrentUser()/requireUser().
 *
 * The cookie holds a random token; the DB stores only its sha256.
 */
import { cookies } from "next/headers";
import { createHash, randomBytes } from "node:crypto";
import { q, q1 } from "@/server/db";

const COOKIE = "decorate_session";
const TTL_DAYS = 30;

export type CurrentUser = {
  id: string;
  email: string;
  display_name: string | null;
  user_type: "customer" | "designer" | "merchant";
  locale: "en" | "ar";
  is_platform_admin: boolean;
};

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  await q("insert into sessions(id, user_id, expires_at) values ($1,$2, now() + ($3 || ' days')::interval)", [hash(token), userId, String(TTL_DAYS)]);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TTL_DAYS * 86400,
  });
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await q("delete from sessions where id=$1", [hash(token)]);
  jar.delete(COOKIE);
}

export async function getCurrentUser(): Promise<CurrentUser | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  return q1<CurrentUser>(
    `select p.id, p.email, p.display_name, p.user_type, p.locale, p.is_platform_admin
       from sessions s join profiles p on p.id = s.user_id
      where s.id = $1 and s.expires_at > now() and p.status = 'active'`,
    [hash(token)],
  );
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function requireUser(): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) throw new HttpError(401, "Not signed in");
  return u;
}

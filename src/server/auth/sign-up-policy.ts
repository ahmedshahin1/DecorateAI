/**
 * Who may open an account.
 *   open   – the desktop app and a checkout on this computer: nobody else can reach them.
 *   invite – INVITE_CODES is set: a restricted online test. The first code belongs to the owner.
 *   closed – a hosted server without invitation codes. An online copy is never open to everybody by accident.
 */
import { createHash, timingSafeEqual } from "node:crypto";

type Env = { INVITE_CODES?: string; DECORATE_HOSTED?: string };
const codes = (e: Env) => (e.INVITE_CODES ?? "").split(",").map((c) => c.trim()).filter((c) => c.length >= 8);
const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

export const signUpPolicy = (e: Env = process.env as Env): "open" | "invite" | "closed" => (codes(e).length ? "invite" : e.INVITE_CODES?.trim() || e.DECORATE_HOSTED === "1" ? "closed" : "open");

/** May this person sign up, and may the account become an administrator? (E-mail addresses are not verified, so the address alone never gives rights.) */
export function mayJoin(code: string, e: Env = process.env as Env): { ok: boolean; owner: boolean } {
  const policy = signUpPolicy(e);
  if (policy === "open") return { ok: true, owner: true };
  if (policy === "closed") return { ok: false, owner: false };
  const hit = codes(e).map((c) => same(c, code.trim())).indexOf(true);
  return { ok: hit >= 0, owner: hit === 0 };
}

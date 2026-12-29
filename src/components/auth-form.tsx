"use client";
import Link from "next/link";
import { useActionState } from "react";
import type { AuthState } from "@/app/[locale]/(auth)/actions";
import type { Dict, Locale } from "@/lib/i18n";

export function AuthForm({ mode, locale, t, action, signUp = "open" }: { mode: "in" | "up"; /** an online test asks for an invitation code */ signUp?: "open" | "invite" | "closed"; locale: Locale; t: Dict["auth"]; action: (s: AuthState, f: FormData) => Promise<AuthState> }) {
  const [state, formAction, pending] = useActionState(action, undefined);
  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <h1 className="mb-8 text-3xl">{mode === "in" ? t.signInTitle : t.signUpTitle}</h1>
      {mode === "up" && signUp !== "open" && <p className="mb-6 text-sm text-muted">{t.testOnly}</p>}
      <form action={formAction} className="space-y-4">
        <input type="hidden" name="locale" value={locale} />
        {mode === "up" && (
          <>
            {signUp !== "open" && (
              <div>
                <label className="label" htmlFor="invite">{t.inviteCode}</label>
                <input className="input" id="invite" name="invite" required autoComplete="off" dir="ltr" />
              </div>
            )}
            <div>
              <label className="label" htmlFor="name">{t.name}</label>
              <input className="input" id="name" name="name" autoComplete="name" />
            </div>
            <div>
              <label className="label" htmlFor="user_type">{t.accountType}</label>
              <select className="input" id="user_type" name="user_type" defaultValue="customer">
                <option value="customer">{t.customer}</option>
                <option value="designer">{t.designer}</option>
                <option value="merchant">{t.merchant}</option>
              </select>
            </div>
          </>
        )}
        <div>
          <label className="label" htmlFor="email">{t.email}</label>
          <input className="input" id="email" name="email" type="email" required autoComplete="email" dir="ltr" />
        </div>
        <div>
          <label className="label" htmlFor="password">{t.password}</label>
          <input className="input" id="password" name="password" type="password" required minLength={mode === "up" ? 8 : 1} autoComplete={mode === "up" ? "new-password" : "current-password"} dir="ltr" />
        </div>
        {state?.error && <p role="alert" className="text-sm text-danger">{t[state.error]}</p>}
        <button className="btn btn-primary w-full" disabled={pending}>{mode === "in" ? t.submitIn : t.submitUp}</button>
      </form>
      <p className="mt-6 text-sm text-muted">
        {mode === "in" ? t.noAccount : t.haveAccount}{" "}
        <Link className="underline" href={`/${locale}/${mode === "in" ? "sign-up" : "sign-in"}`}>{mode === "in" ? t.submitUp : t.submitIn}</Link>
      </p>
    </div>
  );
}

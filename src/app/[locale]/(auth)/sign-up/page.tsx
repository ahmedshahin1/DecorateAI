import { AuthForm } from "@/components/auth-form";
import { dict } from "@/lib/i18n";
import { localeFrom } from "@/server/page-helpers";
import { signUpPolicy } from "@/server/auth/sign-up-policy";
import { signUpAction } from "../actions";

export default async function SignUp({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  return <AuthForm mode="up" locale={locale} t={dict(locale).auth} action={signUpAction} signUp={signUpPolicy()} />;
}

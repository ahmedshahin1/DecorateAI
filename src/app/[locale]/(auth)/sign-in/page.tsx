import { AuthForm } from "@/components/auth-form";
import { dict } from "@/lib/i18n";
import { localeFrom } from "@/server/page-helpers";
import { signInAction } from "../actions";

export default async function SignIn({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  return <AuthForm mode="in" locale={locale} t={dict(locale).auth} action={signInAction} />;
}

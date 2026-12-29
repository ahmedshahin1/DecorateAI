import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import "../globals.css";
import { BRAND_NAME } from "@/config/brand";
import { dict, dirOf } from "@/lib/i18n";
import { getCurrentUser } from "@/server/auth/session";
import { q1 } from "@/server/db";
import { localeFrom } from "@/server/page-helpers";
import { signOutAction } from "./(auth)/actions";

export const metadata: Metadata = { title: BRAND_NAME, description: "AI interior design with real, shoppable products.", icons: { icon: "/icon-192.png", apple: "/icon-192.png" }, robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#f7f4ee" };
export const dynamic = "force-dynamic";

export default async function LocaleLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  const t = dict(locale);
  const user = await getCurrentUser();
  const isMerchant = user ? !!(await q1("select 1 from organization_members m join organizations o on o.id=m.organization_id where m.user_id=$1 and o.kind='merchant' limit 1", [user.id])) : false;
  const other = locale === "ar" ? "en" : "ar";
  const themeCookie = (await cookies()).get("theme")?.value;
  const theme = themeCookie === "dark" || themeCookie === "system" ? themeCookie : "light";

  return (
    <html lang={locale} dir={dirOf(locale)} data-theme={theme}>
      <body className="min-h-screen">
        <header className="border-b border-line bg-paper/90 backdrop-blur z-30 sm:sticky sm:top-0">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
            <Link href={`/${locale}`} className="font-display text-xl">{BRAND_NAME}</Link>
            {/* Phones: the menu has its own row. */}
            <nav className="order-last -mx-2 flex w-full items-center gap-1 overflow-x-auto text-sm sm:order-none sm:mx-0 sm:w-auto sm:flex-1">
              {user && <Link className="rounded px-2 py-1 hover:bg-line/50" href={`/${locale}/projects`}>{t.nav.projects}</Link>}
              {user && <Link className="rounded px-2 py-1 hover:bg-line/50" href={`/${locale}/account`}>{t.nav.account}</Link>}
              <Link className="rounded px-2 py-1 hover:bg-line/50" href={`/${locale}/catalog`}>{t.nav.catalog}</Link>
              {(isMerchant || user?.is_platform_admin) && <Link className="rounded px-2 py-1 hover:bg-line/50" href={`/${locale}/merchant`}>{t.nav.merchant}</Link>}
              {user && <Link className="rounded px-2 py-1 hover:bg-line/50" href={`/${locale}/assets`} data-testid="nav-assets">{t.nav.assets}</Link>}
              {user && process.env.DECORATE_DESKTOP === "1" && <Link className="rounded px-2 py-1 hover:bg-line/50" href={`/${locale}/settings`} data-testid="nav-settings">{t.nav.settings}</Link>}
              {user?.is_platform_admin && <Link className="rounded px-2 py-1 hover:bg-line/50" href={`/${locale}/admin`}>{t.nav.admin}</Link>}
            </nav>
            <Link href={`/${other}`} className="ms-auto text-sm text-muted hover:text-ink sm:ms-0" hrefLang={other} data-testid="lang-switch">{t.nav.language}</Link>
            {user ? (
              <form action={signOutAction}>
                <input type="hidden" name="locale" value={locale} />
                <button className="btn btn-ghost btn-sm">{t.nav.signOut}</button>
              </form>
            ) : (
              <Link href={`/${locale}/sign-in`} className="btn btn-ghost btn-sm">{t.nav.signIn}</Link>
            )}
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}

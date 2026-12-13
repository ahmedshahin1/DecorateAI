import { cookies } from "next/headers";
import { SettingsPanel } from "@/components/system/settings-panel";
import { localeFrom, requirePageUser } from "@/server/page-helpers";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  const theme = (await cookies()).get("theme")?.value ?? "light";
  return <SettingsPanel locale={locale} theme={theme} isOwner={user.is_platform_admin} />;
}

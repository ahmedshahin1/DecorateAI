import { AssetsStudio } from "@/components/catalog/assets-studio";
import { localeFrom, requirePageUser } from "@/server/page-helpers";
import { assertCatalogManager } from "@/server/services/assets-studio";

export const dynamic = "force-dynamic";

export default async function AssetsPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  const canManage = await assertCatalogManager(user).then(() => true, () => false);
  return <AssetsStudio locale={locale} canManage={canManage} />;
}

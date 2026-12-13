import { SetupWizard } from "@/components/system/setup-wizard";
import { localeFrom } from "@/server/page-helpers";

export default async function SetupPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <SetupWizard locale={locale} />
    </div>
  );
}

/** Product page: the merchant's photos, sizes and prices, and "View in your room" for sizes with a checked 3-D model. */
import Link from "next/link";
import { notFound } from "next/navigation";
import { ProductView } from "@/components/catalog/product-view";
import { DEFAULT_MARKET } from "@/config/brand";
import { formatMoney } from "@/lib/currency";
import { dict } from "@/lib/i18n";
import { roleName, wordName } from "@/lib/shown-text";
import { model3d, models3d } from "@/lib/view3d";
import { q } from "@/server/db";
import { localeFrom } from "@/server/page-helpers";
import { catalogCurrencies, retrieveCandidates } from "@/server/services/catalog";

export default async function ProductPage({ params, searchParams }: { params: Promise<{ locale: string; id: string }>; searchParams: Promise<{ cur?: string; variant?: string }> }) {
  const locale = await localeFrom(params), t = dict(locale).catalog, { id } = await params, sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const currencies = await catalogCurrencies(DEFAULT_MARKET), asked = (sp.cur ?? "").toUpperCase(), cur = currencies.includes(asked) ? asked : currencies[0] ?? "USD";
  const [p] = await retrieveCandidates({ currency: cur, market: DEFAULT_MARKET, productIds: [id], limit: 1 });
  if (!p) notFound();
  const images = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position nulls last limit 8", [id])).map((x) => x.url);
  const variants = p.variants.map((v) => ({ id: v.id, label: v.label, price_minor: v.price_minor, model: model3d(p.official_url, v.label)?.id ?? null }));
  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <Link href={`/${locale}/catalog`} className="text-sm text-muted underline">{t.back}</Link>
      <div className="mb-6 mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl">{p.name}</h1>
          <p className="text-sm text-muted">{roleName(p.role, locale)} · {p.merchant_name}{p.materials.length ? ` · ${p.materials.map((m) => wordName(m, locale)).join(locale === "ar" ? "، " : ", ")}` : ""}</p>
        </div>
        <div className="flex items-center gap-3">
          {p.min_price_minor !== null && <span className="text-xl font-medium">{p.max_price_minor !== p.min_price_minor ? `${t.from} ` : ""}{formatMoney(p.min_price_minor, p.currency, locale)}</span>}
          {p.official_url && <a className="btn btn-ghost btn-sm" href={`/api/out/${p.id}`} target="_blank" rel="noopener noreferrer">{t.shop}</a>}
        </div>
      </div>
      <ProductView locale={locale} name={p.name} images={images} variants={variants} models={models3d(p.official_url)} currency={cur} initial={sp.variant ?? null} t={{ sizes: t.sizes, in3d: t.in3d, no3d: variants.some((v) => v.model) ? t.no3dSize : t.no3d, photos: t.photos }} />
    </div>
  );
}

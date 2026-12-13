/* eslint-disable @next/next/no-img-element -- merchant images are hot-linked as published */
import { priceView } from "@/server/services/catalog";
import Link from "next/link";
import { BRAND_NAME } from "@/config/brand";
import { formatMoney } from "@/lib/currency";
import { dict } from "@/lib/i18n";
import { q } from "@/server/db";
import { localeFrom } from "@/server/page-helpers";

export default async function Landing({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  const t = dict(locale).landing;
  // Real products from the live catalog — no invented showcase items.
  const showcase = await q<{ id: string; name_en: string; min_price_minor: number; currency: string; image: string; merchant: string }>(
    `select p.id, p.name_en, pr.min_price_minor, pr.currency, o.name as merchant,
            (select url from product_images i where i.product_id = p.id order by position limit 1) as image
       from products p join organizations o on o.id = p.merchant_org_id
       join lateral (select currency, min_price_minor from ${priceView()} r where r.product_id = p.id
                      order by (r.currency = 'EGP') desc limit 1) pr on true
      where p.moderation_status='approved' and p.is_demo=false and pr.min_price_minor > 0 and p.design_role in ('coffee_table','pendant_light','planter','side_table','fountain','floor_lamp')
      order by (exists (select 1 from product_images i where i.product_id = p.id)) desc, p.updated_at desc, p.id limit 8`,
  ).catch(() => []);

  return (
    <div>
      <section className="mx-auto grid max-w-7xl gap-10 px-4 py-16 md:grid-cols-[1.1fr_1fr] md:py-24">
        <div className="flex flex-col justify-center">
          <p className="eyebrow mb-4">{t.eyebrow}</p>
          <h1 className="text-4xl leading-tight md:text-6xl">{t.title}</h1>
          <p className="mt-6 max-w-xl text-lg text-muted">{t.subtitle}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href={`/${locale}/sign-up`} className="btn btn-primary">{t.cta}</Link>
            <Link href={`/${locale}/catalog`} className="btn btn-ghost">{t.secondary}</Link>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {showcase.slice(0, 4).map((p) => (
            <figure key={p.id} className="panel overflow-hidden">
              <img src={p.image} alt={p.name_en} className="aspect-square w-full object-cover" loading="lazy" />
              <figcaption className="p-3 text-sm">
                <div className="truncate">{p.name_en}</div>
                <div className="text-muted">{formatMoney(p.min_price_minor, p.currency, locale)} · {p.merchant}</div>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="border-y border-line bg-surface">
        <div className="mx-auto max-w-7xl px-4 py-16">
          <h2 className="mb-10 text-3xl">{t.howTitle}</h2>
          <ol className="grid gap-8 md:grid-cols-4">
            {t.how.map(([title, body], i) => (
              <li key={title}>
                <div className="font-display text-3xl text-clay">{String(i + 1).padStart(2, "0")}</div>
                <h3 className="mt-3 text-lg">{title}</h3>
                <p className="mt-2 text-sm text-muted">{body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16">
        <h2 className="mb-10 text-3xl">{t.forTitle}</h2>
        <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line md:grid-cols-3">
          {t.for.map(([title, body]) => (
            <div key={title} className="bg-paper p-6">
              <h3 className="text-xl">{title}</h3>
              <p className="mt-2 text-sm text-muted">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto grid max-w-7xl gap-12 px-4 pb-20 md:grid-cols-2">
        <div>
          <h2 className="mb-4 text-3xl">{t.pricingTitle}</h2>
          <p className="text-muted">{t.pricingBody}</p>
        </div>
        <div>
          <h2 className="mb-4 text-3xl">{t.faqTitle}</h2>
          <dl className="divide-y divide-line">
            {t.faq.map(([qq, a]) => (
              <div key={qq} className="py-4">
                <dt className="font-medium">{qq}</dt>
                <dd className="mt-1 text-sm text-muted">{a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
      <footer className="border-t border-line py-8 text-center text-xs text-muted">{BRAND_NAME} · X Tech Agency · pilot</footer>
    </div>
  );
}

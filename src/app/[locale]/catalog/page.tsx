/* eslint-disable @next/next/no-img-element -- merchant images are hot-linked as published */
import Link from "next/link";
import { models3d, view3dSlugs } from "@/lib/view3d";
import { DEFAULT_MARKET } from "@/config/brand";
import { formatMoney } from "@/lib/currency";
import { catalogCurrencies, catalogStrict, priceView } from "@/server/services/catalog";
import { dict } from "@/lib/i18n";
import { q } from "@/server/db";
import { localeFrom } from "@/server/page-helpers";
import { roleName, wordName } from "@/lib/shown-text";
import { getSetting } from "@/server/services/app-settings";

export default async function Catalog({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ q?: string; role?: string; page?: string; cur?: string; material?: string; color?: string; min?: string; max?: string; ar?: string }> }) {
  const locale = await localeFrom(params);
  const t = dict(locale).catalog;
  const sp = await searchParams;
  const text = (sp.q ?? "").trim().slice(0, 80);
  const role = (sp.role ?? "").replace(/[^a-z_]/g, "");
  const page = Math.max(1, Number(sp.page) || 1);
  const material = (sp.material ?? "").slice(0, 40);
  const color = (sp.color ?? "").slice(0, 40);
  const toMinor = (v?: string) => (v && /^\d+(\.\d+)?$/.test(v) ? Math.round(Number(v) * 100) : null);
  const minP = toMinor(sp.min);
  const maxP = toMinor(sp.max);
  const facets = await q<{ materials: string[] | null; colors: string[] | null }>(
    "select array(select distinct unnest(materials) from products where moderation_status='approved' order by 1) as materials, array(select distinct unnest(colors) from products where moderation_status='approved' order by 1) as colors",
  );
  const roles = await q<{ design_role: string; n: number }>("select design_role, count(*)::int as n from products where moderation_status='approved' and design_role is not null group by 1 order by 2 desc");
  // Prices are shown in one currency at a time, exactly as the merchant publishes them (no conversion).
  const currencies = await catalogCurrencies(DEFAULT_MARKET);
  const cur = currencies.includes((sp.cur ?? "").toUpperCase()) ? sp.cur!.toUpperCase() : currencies[0] ?? "USD";
  const where = ["p.moderation_status='approved'", "p.is_demo=false", "pr.min_price_minor > 0"];
  const args: unknown[] = [cur];
  const only3d = sp.ar === "1";
  if (only3d) {
    args.push(view3dSlugs);
    where.push(`p.slug = any($${args.length}::text[])`);
  }
  if (text) {
    args.push(text, `%${text.replace(/[%_]/g, "")}%`);
    where.push(`(p.search @@ plainto_tsquery('simple', $${args.length - 1}) or p.name_en ilike $${args.length})`);
  }
  if (role) {
    args.push(role);
    where.push(`p.design_role = $${args.length}`);
  }
  if (material != null && material !== "") {
    args.push(material);
    where.push(`$${args.length} = any(p.materials)`);
  }
  if (color != null && color !== "") {
    args.push(color);
    where.push(`$${args.length} = any(p.colors)`);
  }
  if (minP != null) {
    args.push(minP);
    where.push(`pr.max_price_minor >= $${args.length}`);
  }
  if (maxP != null) {
    args.push(maxP);
    where.push(`pr.min_price_minor <= $${args.length}`);
  }
  const rows = await q<{ id: string; name_en: string; min_price_minor: number; max_price_minor: number; currency: string; image: string | null; merchant: string; variants: number; official_url: string | null; availability: string }>(
    `select p.id, p.name_en, pr.min_price_minor, pr.max_price_minor, pr.currency, o.name as merchant, p.official_url, p.availability,
            (select url from product_images i where i.product_id=p.id order by position limit 1) as image,
            (select count(*)::int from product_prices x where x.product_id=p.id and x.currency=$1 ${priceView() === "csv_price_ranges" ? "and x.source='merchant_price_list_csv'" : ""}) as variants, count(*) over() as total
       from products p join organizations o on o.id=p.merchant_org_id
       join ${priceView()} pr on pr.product_id = p.id and pr.currency = $1
      where ${where.join(" and ")} order by p.name_en limit 48 offset ${(page - 1) * 48}`,
    args,
  );
  const total = Number((rows[0] as unknown as { total?: number })?.total ?? 0);
  // First launch of the desktop app imports the catalog in the background: say so and refresh.
  const importing = (await getSetting<{ state?: string } | null>("catalog_import", null))?.state === "running";
  const qs = (o: Record<string, string | number>) => `?${new URLSearchParams({ ...(text ? { q: text } : {}), ...(role ? { role } : {}), ...(material ? { material } : {}), ...(color ? { color } : {}), ...(sp.min ? { min: sp.min } : {}), ...(sp.max ? { max: sp.max } : {}), ...(only3d ? { ar: "1" } : {}), cur, ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)])) })}`;

  const ar = locale === "ar";
  return (
    <div className="mx-auto max-w-7xl px-4 py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl">{t.title}</h1>
          <p className="text-sm text-muted">{total} {t.results} · {catalogStrict() ? t.sourceCsv : t.source}</p>
          {importing && (
            <p className="text-sm" role="status" data-testid="catalog-importing">
              <meta httpEquiv="refresh" content="5" />
              {locale === "ar" ? "جارٍ استيراد كتالوج شاهين فاروق ديزاينز (أول تشغيل، حوالي دقيقة) — الصفحة تتحدث تلقائيًا." : "Importing the Shaheen Farouk Designs catalog (first launch, about a minute) — this page refreshes by itself."}
            </p>
          )}
        </div>
        <form className="flex flex-wrap gap-2">
          <input className="input w-64" name="q" defaultValue={text} placeholder={t.search} aria-label={t.search} />
          <select className="input w-44" name="role" defaultValue={role} aria-label={t.all}>
            <option value="">{t.all}</option>
            {roles.map((r) => <option key={r.design_role} value={r.design_role}>{roleName(r.design_role, locale)} ({r.n})</option>)}
          </select>
          <select className="input w-36" name="material" defaultValue={material} aria-label={ar ? "الخامة" : "Material"}>
            <option value="">{ar ? "الخامة" : "Material"}</option>
            {(facets[0]?.materials ?? []).map((m) => <option key={m} value={m}>{wordName(m, locale)}</option>)}
          </select>
          <select className="input w-32" name="color" defaultValue={color} aria-label={ar ? "اللون" : "Colour"}>
            <option value="">{ar ? "اللون" : "Colour"}</option>
            {(facets[0]?.colors ?? []).map((m) => <option key={m} value={m}>{wordName(m, locale)}</option>)}
          </select>
          <input className="input w-24" name="min" inputMode="decimal" defaultValue={sp.min ?? ""} placeholder={ar ? "من" : "min"} aria-label={ar ? "أقل سعر" : "Min price"} />
          <input className="input w-24" name="max" inputMode="decimal" defaultValue={sp.max ?? ""} placeholder={ar ? "إلى" : "max"} aria-label={ar ? "أعلى سعر" : "Max price"} />
          <select className="input w-24" name="cur" defaultValue={cur} aria-label={ar ? "العملة" : "Currency"}>
            {currencies.map((c) => <option key={c}>{c}</option>)}
          </select>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="ar" value="1" defaultChecked={only3d} /> {t.only3d}</label>
          <button className="btn btn-primary">{t.search}</button>
        </form>
      </div>
      <ul className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
        {rows.map((p) => (
          <li key={p.id} className="panel overflow-hidden">
            <Link href={`/${locale}/catalog/${p.id}?cur=${cur}`} data-testid="product-link">
              {p.image && <img src={p.image} alt={p.name_en} className="aspect-square w-full object-cover" loading="lazy" />}
              <span className="block truncate px-3 pt-3 text-sm font-medium">{p.name_en}</span>
            </Link>
            <div className="p-3 pt-0 text-sm">
              <div className="text-muted">{t.from} {formatMoney(p.min_price_minor, p.currency, locale)}{p.variants > 1 ? ` · ${p.variants} ${t.variants}` : ""}</div>
              <div className="mt-1 flex items-center justify-between text-xs text-muted">
                <span className="truncate">{p.merchant}</span>
                {models3d(p.official_url).length > 0 && <Link className="rounded bg-sage/15 px-1.5 py-0.5 text-sage" href={`/${locale}/catalog/${p.id}?cur=${cur}`} data-testid="view-3d">{t.in3d}</Link>}
                {p.official_url && <a className="underline" href={`/api/out/${p.id}`} target="_blank" rel="noopener noreferrer">↗</a>}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-8 flex justify-center gap-3">
        {page > 1 && <Link className="btn btn-ghost btn-sm" href={qs({ page: page - 1 })}>←</Link>}
        {page * 48 < total && <Link className="btn btn-ghost btn-sm" href={qs({ page: page + 1 })}>→</Link>}
      </div>
    </div>
  );
}

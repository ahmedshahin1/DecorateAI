/**
 * Catalog queries + product retrieval for the design planner.
 *
 * Mandatory filters (approval, merchant active, market, currency, price,
 * availability, role) are applied in SQL and are never replaced by
 * similarity ranking. Ranking (full-text over name, style tags, materials,
 * colours, description) only orders what already passed the filters.
 */
import { q } from "@/server/db";

export type CandidateVariant = {
  id: string;
  label: string;
  price_minor: number | null;
  availability: string;
  color: string | null;
  size: string | null;
  image_url: string | null;
  purchase_url: string | null;
  width_cm: number | null;
  height_cm: number | null;
  depth_cm: number | null;
};

export type Candidate = {
  id: string;
  name: string;
  role: string | null;
  merchant_name: string;
  merchant_org_id: string;
  min_price_minor: number | null;
  max_price_minor: number | null;
  currency: string;
  availability: string;
  image_url: string | null;
  official_url: string | null;
  materials: string[];
  colors: string[];
  style_tags: string[];
  width_cm: number | null;
  height_cm: number | null;
  depth_cm: number | null;
  description: string | null;
  score: number;
  variants: CandidateVariant[];
};

export type RetrievalInput = {
  roles?: string[];
  terms?: string[];
  currency: string;
  market: string;
  maxUnitPriceMinor?: number | null;
  minUnitPriceMinor?: number | null;
  excludeProductIds?: string[];
  productIds?: string[];
  limitPerRole?: number;
  limit?: number;
  text?: string | null;
  /** Indoor rooms: skip products the merchant names as outdoor pieces. */
  indoor?: boolean;
};

/** Turns words into a safe `simple` tsquery: "modern | wood | black". */
export function toTsQuery(words: string[]): string | null {
  const clean = [...new Set(words.flatMap((w) => w.toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length > 2))].slice(0, 20);
  return clean.length ? clean.join(" | ") : null;
}

const BASE_FILTER = `
  p.moderation_status = 'approved'
  and o.status = 'active'
  and p.is_demo = false
  and p.availability <> 'out_of_stock'
  and p.min_price_minor is not null and p.min_price_minor > 0
  and p.currency = $1
  and exists (select 1 from product_market_availability ma where ma.product_id = p.id and ma.market_code = $2)`;

export async function retrieveCandidates(input: RetrievalInput): Promise<Candidate[]> {
  const params: unknown[] = [input.currency, input.market];
  const where: string[] = [BASE_FILTER];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (input.roles?.length) where.push(`p.design_role = any(${add(input.roles)}::text[])`);
  if (input.maxUnitPriceMinor != null) where.push(`p.min_price_minor <= ${add(input.maxUnitPriceMinor)}`);
  if (input.minUnitPriceMinor != null) where.push(`coalesce(p.max_price_minor, p.min_price_minor) >= ${add(input.minUnitPriceMinor)}`);
  if (input.excludeProductIds?.length) where.push(`not (p.id = any(${add(input.excludeProductIds)}::uuid[]))`);
  if (input.productIds?.length) where.push(`p.id = any(${add(input.productIds)}::uuid[])`);
  if (input.indoor) where.push(`p.name_en not ilike '%outdoor%'`);
  if (input.text) where.push(`(p.search @@ plainto_tsquery('simple', ${add(input.text)}) or p.name_en ilike ${add(`%${input.text.replace(/[%_]/g, "")}%`)})`);
  const tsq = toTsQuery(input.terms ?? []);
  const rank = tsq ? `ts_rank(p.search, to_tsquery('simple', ${add(tsq)}))` : "0";
  const perRole = input.limitPerRole ?? 6;
  const limit = add(input.limit ?? 60);

  const rows = await q<Omit<Candidate, "variants" | "score"> & { score: number; rn: number }>(
    `select * from (
       select p.id, p.name_en as name, p.design_role as role, o.name as merchant_name, o.id as merchant_org_id,
              p.min_price_minor, p.max_price_minor, p.currency, p.availability, p.official_url,
              p.materials, p.colors, p.style_tags, p.width_cm, p.height_cm, p.depth_cm, left(p.description_en, 400) as description,
              (select url from product_images i where i.product_id = p.id order by position limit 1) as image_url,
              ${rank} as score,
              row_number() over (partition by p.design_role order by ${rank} desc, p.min_price_minor asc) as rn
         from products p join organizations o on o.id = p.merchant_org_id
        where ${where.join(" and ")}
     ) x where x.rn <= ${perRole} order by x.score desc, x.min_price_minor asc limit ${limit}`,
    params,
  );
  if (!rows.length) return [];
  const variants = await q<CandidateVariant & { product_id: string }>(
    `select id, product_id, label, price_minor, availability, color, size, image_url, purchase_url, width_cm, height_cm, depth_cm
       from product_variants where product_id = any($1::uuid[]) and availability <> 'out_of_stock' order by product_id, position`,
    [rows.map((r) => r.id)],
  );
  const byProduct = new Map<string, CandidateVariant[]>();
  for (const v of variants) {
    const { product_id, ...rest } = v;
    const list = byProduct.get(product_id) ?? [];
    list.push(rest);
    byProduct.set(product_id, list);
  }
  return rows.map(({ rn: _rn, ...r }) => ({ ...r, score: Number(r.score), variants: byProduct.get(r.id) ?? [] }));
}

/** Cheapest purchasable option of a candidate: a variant if it has any, else the product itself. */
export function cheapestOption(c: Candidate, maxMinor?: number | null): { variant: CandidateVariant | null; price: number | null } | null {
  if (c.variants.length) {
    const ok = c.variants.filter((v) => v.price_minor !== null && (maxMinor == null || v.price_minor <= maxMinor)).sort((a, b) => a.price_minor! - b.price_minor!);
    return ok[0] ? { variant: ok[0], price: ok[0].price_minor } : null;
  }
  if (c.min_price_minor !== null && (maxMinor == null || c.min_price_minor <= maxMinor)) return { variant: null, price: c.min_price_minor };
  return null;
}

/** Currencies that actually have approved products in a market (projects use these; no FX conversion). */
export async function catalogCurrencies(market: string): Promise<string[]> {
  const rows = await q<{ currency: string }>(
    `select p.currency, count(*) from products p join product_market_availability ma on ma.product_id = p.id
      where ma.market_code = $1 and p.moderation_status = 'approved' group by 1 order by 2 desc`,
    [market],
  );
  return rows.map((r) => r.currency);
}

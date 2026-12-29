/**
 * Catalog queries + product retrieval for the design planner.
 *
 * Mandatory filters (approval, merchant active, market, currency, price,
 * availability, role) are applied in SQL and are never replaced by
 * similarity ranking. Ranking (full-text over name, style tags, materials,
 * colours, description) only orders what already passed the filters.
 */
import { q } from "@/server/db";
import { MESH_PIPELINE_VERSION } from "@/server/ai/mesh-assets";
import { packHas, packKeys } from "@/server/ai/product-refs";
import { pieceOf } from "@/server/catalog/product-semantics";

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
  /** A validated 3-D model (ready or approximate) exists at the current pipeline version: it can appear in a 3-D render. */
  mesh_ready?: boolean;
  /** A clean reference cut-out of one of its photos is in the shipped catalog reference pack: it can appear in the AI photo. */
  ref_ready?: boolean;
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
  /**
   * Also return products the picture cannot show yet. By default (when the catalog reference pack is installed and
   * RENDERABLE_ONLY is not "0") the designer, alternatives and catalog only offer products with a clean reference
   * cut-out or a validated 3-D model, so every selected product appears in the picture. Explicit id lookups ignore it.
   */
  anyProduct?: boolean;
};

/** Turns words into a safe `simple` tsquery: "modern | wood | black". */
export function toTsQuery(words: string[]): string | null {
  const clean = [...new Set(words.flatMap((w) => w.toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length > 2))].slice(0, 20);
  return clean.length ? clean.join(" | ") : null;
}

/**
 * Catalog source policy. "sfd_csv" (the default): only products priced in the merchant's approved CSV
 * price list, at the CSV prices — the store's own catalog/prices are never merged in. "all": every approved product.
 */
export const catalogStrict = () => (process.env.CATALOG_SOURCE ?? "sfd_csv") !== "all";
export const priceView = () => (catalogStrict() ? "csv_price_ranges" : "product_price_ranges");
const priceSource = () => (catalogStrict() ? "and pp.source = 'merchant_price_list_csv'" : "");

const BASE_FILTER = `
  p.moderation_status = 'approved'
  and o.status = 'active'
  and p.is_demo = false
  and p.availability <> 'out_of_stock'
  and pr.min_price_minor > 0
  and exists (select 1 from product_market_availability ma where ma.product_id = p.id and ma.market_code = $2)`;

const MESH_READY = `exists (select 1 from product_meshes m where m.product_id = p.id and m.pipeline_version = ${MESH_PIPELINE_VERSION} and m.status in ('ready','approximate'))`;

export async function retrieveCandidates(input: RetrievalInput): Promise<Candidate[]> {
  const params: unknown[] = [input.currency, input.market];
  const where: string[] = [BASE_FILTER];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (input.roles?.length) where.push(`p.design_role = any(${add(input.roles)}::text[])`);
  if (input.maxUnitPriceMinor != null) where.push(`pr.min_price_minor <= ${add(input.maxUnitPriceMinor)}`);
  if (input.minUnitPriceMinor != null) where.push(`pr.max_price_minor >= ${add(input.minUnitPriceMinor)}`);
  if (input.excludeProductIds?.length) where.push(`not (p.id = any(${add(input.excludeProductIds)}::uuid[]))`);
  if (input.productIds?.length) where.push(`p.id = any(${add(input.productIds)}::uuid[])`);
  if (input.indoor) where.push(`p.name_en not ilike '%outdoor%'`);
  if (input.text) where.push(`(p.search @@ plainto_tsquery('simple', ${add(input.text)}) or p.name_en ilike ${add(`%${input.text.replace(/[%_]/g, "")}%`)})`);
  const tsq = toTsQuery(input.terms ?? []);
  const rank = tsq ? `ts_rank(p.search, to_tsquery('simple', ${add(tsq)}))` : "0";
  const perRole = input.limitPerRole ?? 6;
  const limit = add(input.limit ?? 60);
  const refs = packKeys();
  const REF_READY = refs.urls.length ? `(p.slug = any(${add(refs.slugs)}::text[]) or exists (select 1 from product_images i where i.product_id = p.id and i.url = any(${add(refs.urls)}::text[])))` : "false";
  if (refs.urls.length && !input.anyProduct && !input.productIds?.length && process.env.RENDERABLE_ONLY !== "0") where.push(`(${REF_READY} or ${MESH_READY})`);

  const rows = await q<Omit<Candidate, "variants" | "score"> & { score: number; rn: number; slug: string | null }>(
    `select * from (
       select p.id, p.slug, p.name_en as name, p.design_role as role, o.name as merchant_name, o.id as merchant_org_id,
              pr.min_price_minor, pr.max_price_minor, pr.currency, p.availability, p.official_url,
              p.materials, p.colors, p.style_tags, p.width_cm, p.height_cm, p.depth_cm, left(p.description_en, 400) as description,
              (select url from product_images i where i.product_id = p.id order by position limit 1) as image_url,
              ${rank} as score,
              ${MESH_READY} as mesh_ready,
              ${REF_READY} as ref_ready,
              -- Within a role, products the AI photo can show (clean reference) and products with a validated 3-D model
              -- come first; all others stay eligible.
              row_number() over (partition by p.design_role order by ${REF_READY} desc, ${MESH_READY} desc, ${rank} desc, pr.min_price_minor asc, p.slug) as rn
         from products p join organizations o on o.id = p.merchant_org_id
         -- prices in the REQUESTED currency only (never converted)
         join ${priceView()} pr on pr.product_id = p.id and pr.currency = $1
        where ${where.join(" and ")}
     ) x where x.rn <= ${perRole} order by x.score desc, x.ref_ready desc, x.mesh_ready desc, x.min_price_minor asc, x.name, x.id limit ${limit}`,
    params,
  );
  if (!rows.length) return [];
  // Only variants that have an official price in this currency.
  const variants = await q<CandidateVariant & { product_id: string }>(
    `select v.id, v.product_id, v.label, pp.price_minor, v.availability, v.color, v.size, v.image_url, v.purchase_url, v.width_cm, v.height_cm, v.depth_cm
       from product_variants v join product_prices pp on pp.variant_id = v.id and pp.currency = $2 ${priceSource()}
      where v.product_id = any($1::uuid[]) and v.availability <> 'out_of_stock' order by v.product_id, pp.price_minor, v.position`,
    [rows.map((r) => r.id), input.currency],
  );
  const byProduct = new Map<string, CandidateVariant[]>();
  for (const v of variants) {
    const { product_id, ...rest } = v;
    const list = byProduct.get(product_id) ?? [];
    list.push(rest);
    byProduct.set(product_id, list);
  }
  const byRole = !input.productIds?.length, drawable = refs.urls.length > 0 && !input.anyProduct && process.env.RENDERABLE_ONLY !== "0";
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return rows.flatMap(({ rn: _rn, slug, ...r }) => {
    const all = byProduct.get(r.id) ?? [], variants = byRole ? all.filter((v) => offered(v.label, r.role, slug, drawable)) : all;
    if (all.length && !variants.length) return [];
    const prices = variants.length < all.length ? variants.map((v) => v.price_minor ?? 0) : null;
    return [{ ...r, ...(prices ? { min_price_minor: Math.min(...prices), max_price_minor: Math.max(...prices) } : {}), score: Number(r.score), variants }];
  });
}

/**
 * Products sold as a set and piece by piece: who looks for a basin gets the basin, not the cheaper mirror of the same product page;
 * and when only drawable products are wanted, only a piece with its own clean photo. The client can still choose any option by hand.
 */
export function offered(label: string | null, role: string | null, slug: string | null, drawable: boolean): boolean {
  const piece = pieceOf(label);
  if (!piece) return true;
  if (piece === "set") return !drawable;
  return piece === role && (!drawable || packHas(slug, `single:${piece}`));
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
  // Ordered by catalog coverage (the market's default currency first when it has prices).
  const rows = await q<{ currency: string }>(
    `select pr.currency, count(*) as n, bool_or(m.default_currency = pr.currency) as is_default
       from ${priceView()} pr join product_market_availability ma on ma.product_id = pr.product_id
       join products p on p.id = pr.product_id join markets m on m.code = ma.market_code
      where ma.market_code = $1 and p.moderation_status = 'approved' group by 1 order by is_default desc, n desc`,
    [market],
  );
  return rows.map((r) => r.currency);
}

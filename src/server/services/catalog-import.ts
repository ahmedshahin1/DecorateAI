/**
 * WooCommerce Store API catalog importer.
 *
 * Imports REAL products (names, prices, variants, images, links) from a
 * merchant's public, read-only WooCommerce Store API
 * (`/wp-json/wc/store/v1/products`). Nothing is invented: unknown fields
 * stay null. Re-running updates existing rows, keyed by
 * (merchant_org_id, external_id) — safe reconciliation.
 *
 * Product text is untrusted merchant input: HTML is stripped and the text
 * is only ever used as data, never as instructions to an AI model.
 */
import { tx, q1 } from "@/server/db";
import { safeFetch } from "@/lib/safe-fetch";

type WooPrice = { price: string; regular_price: string; sale_price: string; currency_code: string; currency_minor_unit: number };
type WooImage = { src: string; thumbnail: string; alt: string };
type WooTerm = { id: number; name: string; slug: string };
type WooProduct = {
  id: number;
  parent: number;
  name: string;
  slug: string;
  type: string;
  variation: string;
  permalink: string;
  sku: string;
  short_description: string;
  description: string;
  prices: WooPrice;
  images: WooImage[];
  categories: WooTerm[];
  attributes: { name: string; terms: WooTerm[] }[];
  variations: { id: number; attributes: { name: string; value: string }[] }[];
  is_in_stock: boolean;
  is_on_backorder: boolean;
  is_purchasable: boolean;
  dimensions?: { length: string; width: string; height: string };
};

/** Maps merchant category slugs to the planner's normalised design roles. Most specific wins. */
const ROLE_BY_CATEGORY: [RegExp, string][] = [
  [/coffee/, "coffee_table"],
  [/side-table|side_table/, "side_table"],
  [/din{1,2}ing/, "dining_table"],
  [/console/, "console"],
  [/counter/, "counter"],
  [/pendant/, "pendant_light"],
  [/wall-light/, "wall_light"],
  [/stand-lamp|floor-lamp/, "floor_lamp"],
  [/table-lamp|^lamp/, "table_lamp"],
  [/lighting/, "lighting"],
  [/fountain/, "fountain"],
  [/sink/, "sink"],
  [/bathroom/, "bathroom"],
  [/wall-mirror|mirror/, "mirror"],
  [/wall-art/, "wall_art"],
  [/bench|chair|stool|sofa|seating/, "seating"],
  [/fireplace/, "fireplace"],
  [/planter|pot/, "planter"],
  [/vase|ashtray|decor|basket|accent/, "decor"],
  [/table/, "coffee_table"],
];

export const MATERIAL_WORDS = ["fiberglass", "fibreglass", "concrete", "cement", "marble", "terrazzo", "travertine", "stone", "granite", "wood", "walnut", "oak", "teak", "metal", "steel", "iron", "brass", "copper", "aluminum", "glass", "ceramic", "resin", "rattan", "linen", "velvet", "leather", "onyx", "polyester"];
export const STYLE_WORDS = ["modern", "minimalist", "minimal", "contemporary", "organic", "japandi", "industrial", "classic", "rustic", "luxury", "luxurious", "architectural", "sculptural", "geometric", "scandinavian", "boho", "bohemian", "brutalist", "mediterranean", "art deco", "vintage", "outdoor", "indoor"];
export const COLOR_WORDS = ["black", "white", "grey", "gray", "beige", "cream", "ivory", "brown", "walnut", "gold", "golden", "silver", "bronze", "green", "olive", "terracotta", "sand", "charcoal", "natural", "blue", "red", "pink", "taupe"];

export function stripHtml(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&ndash;|&mdash;/g, "-")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&[a-z]+;/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/** Converts a Woo price string in its own minor unit to our 2-digit minor units (integer-only). */
export function wooPriceToMinor(value: string | undefined, wooMinorUnit: number, targetMinorUnit = 2): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (!/^\d+$/.test(value)) return null;
  const n = BigInt(value);
  const diff = targetMinorUnit - wooMinorUnit;
  const out = diff >= 0 ? n * 10n ** BigInt(diff) : n / 10n ** BigInt(-diff);
  return Number(out);
}

/** Parses "D 30cm W 30cm H 100cm", "L120 x W60 x H45 cm", "Dia 40 H 60" etc. Unknown => nulls. */
export function parseDimensions(text: string): { width_cm: number | null; height_cm: number | null; depth_cm: number | null } {
  const out = { width_cm: null as number | null, height_cm: null as number | null, depth_cm: null as number | null };
  if (!text) return out;
  const t = text.replace(/,/g, ".");
  const grab = (re: RegExp) => {
    const m = t.match(re);
    return m && m[1] ? Number(m[1]) : null;
  };
  const w = grab(/\b(?:W|Width)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:cm)?/i) ?? grab(/\b(?:L|Length)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:cm)?/i);
  const h = grab(/\b(?:H|Height)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:cm)?/i);
  // "D1 13cm D2 14cm" (top / bottom diameter): the larger is the piece's diameter — never "D = 1".
  const d12 = [...t.matchAll(/\bD[12](?!\d)\s*[:=]?\s*(\d+(?:\.\d+)?)/gi)].map((m) => Number(m[1]));
  const d = d12.length ? Math.max(...d12) : grab(/\b(?:Diameter|Dia|Depth|D|Ø)(?![\d])\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:cm)?/i);
  out.width_cm = w ?? d;
  out.height_cm = h;
  out.depth_cm = d ?? null;
  return out;
}

export function findWords(text: string, words: string[]): string[] {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const w of words) if (new RegExp(`\\b${w}\\b`).test(lower)) found.add(w.replace("fibreglass", "fiberglass").replace("gray", "grey").replace("luxurious", "luxury").replace("minimal", "minimalist").replace("minimalistist", "minimalist"));
  return [...found];
}

/** Role from free text such as a product title ("Darra Planter Pot" → planter). */
export function roleFromText(text: string): string | null {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  for (const [re, role] of ROLE_BY_CATEGORY) if (re.test(slug)) return role;
  return null;
}

function roleFor(categories: WooTerm[]): string | null {
  const slugs = categories.map((c) => c.slug.toLowerCase());
  for (const [re, role] of ROLE_BY_CATEGORY) if (slugs.some((s) => re.test(s))) return role;
  return null;
}

function availability(p: { is_in_stock: boolean; is_on_backorder: boolean }): string {
  if (p.is_on_backorder) return "backorder";
  return p.is_in_stock ? "in_stock" : "out_of_stock";
}

async function fetchAll(base: string, extraQuery: string, log: (m: string) => void): Promise<WooProduct[]> {
  const all: WooProduct[] = [];
  // `_` changes on every import: a CDN must not answer with an older copy of the product list (the likely cause
  // of one install that offered fewer products than the others).
  const fresh = Date.now();
  for (let page = 1; page < 200; page++) {
    const url = `${base}/wp-json/wc/store/v1/products?per_page=100&page=${page}${extraQuery}&_=${fresh}`;
    // A dropped connection or a busy server (5xx/429) is retried a few times before the import gives up.
    let batch: WooProduct[] = [];
    let res: Response | null = null;
    for (let attempt = 1; ; attempt++) {
      try {
        res = await safeFetch(url, { allowedHosts: [new URL(base).hostname], timeoutMs: 60000 });
        if (res.ok) {
          batch = (await res.json()) as WooProduct[];
          break;
        }
        if (res.status !== 429 && res.status < 500) throw Object.assign(new Error(`Store API ${res.status} for ${url}`), { final: true });
        throw new Error(`Store API ${res.status} for ${url}`);
      } catch (e) {
        if ((e as { final?: boolean }).final || attempt >= 4) throw e;
        log(`page ${page}: ${(e as Error).message} — retrying (${attempt}/3)`);
        await new Promise((r) => setTimeout(r, 2000 * 3 ** (attempt - 1)));
      }
    }
    all.push(...batch);
    log(`fetched ${extraQuery ? "variations" : "products"} page ${page} (${batch.length})`);
    const totalPages = Number(res!.headers.get("x-wp-totalpages") || "1");
    if (page >= totalPages || batch.length === 0) break;
  }
  return all;
}

export type ImportStats = { products: number; variants: number; categories: number; skipped: number };

export async function importWooCommerceCatalog(opts: {
  merchantSlug: string;
  merchantName: string;
  baseUrl: string;
  market: string;
  startedBy?: string | null;
  log?: (m: string) => void;
}): Promise<ImportStats> {
  const log = opts.log ?? (() => {});
  const base = opts.baseUrl.replace(/\/+$/, "");
  if (!base.startsWith("https://")) throw new Error("Only https merchant stores are supported");

  // 1) Merchant organization (idempotent)
  const org = await tx(async (c) => {
    const r = await c.query<{ id: string }>(
      `insert into organizations(name, slug, kind, status) values ($1,$2,'merchant','active')
       on conflict (slug) do update set name = excluded.name returning id`,
      [opts.merchantName, opts.merchantSlug],
    );
    const id = r.rows[0]!.id;
    await c.query(
      `insert into merchant_profiles(organization_id, website_url, integration_type, integration_authorized_at)
       values ($1,$2,'woocommerce_store_api', now())
       on conflict (organization_id) do update set website_url = excluded.website_url, integration_type = excluded.integration_type`,
      [id, base],
    );
    return id;
  });
  const imp = await q1<{ id: string }>(
    `insert into catalog_imports(merchant_org_id, source, status, started_by) values ($1,$2,'running',$3) returning id`,
    [org, `woocommerce:${base}`, opts.startedBy ?? null],
  );

  try {
    // 2) Network first (outside any transaction), then write.
    const products = await fetchAll(base, "", log);
    const variations = await fetchAll(base, "&type=variation", log);
    const varsByParent = new Map<number, WooProduct[]>();
    for (const v of variations) {
      const list = varsByParent.get(v.parent) ?? [];
      list.push(v);
      varsByParent.set(v.parent, list);
    }

    const stats: ImportStats = { products: 0, variants: 0, categories: 0, skipped: 0 };
    const errors: { id: number; error: string }[] = [];

    // 3) Categories
    const catIds = new Map<string, string>();
    const allCats = new Map<string, WooTerm>();
    for (const p of products) for (const c of p.categories) allCats.set(c.slug, c);
    await tx(async (c) => {
      for (const cat of allCats.values()) {
        const role = roleFor([cat]);
        const r = await c.query<{ id: string }>(
          `insert into categories(slug, name_en, design_role) values ($1,$2,$3)
           on conflict (slug) do update set name_en = excluded.name_en, design_role = excluded.design_role returning id`,
          [cat.slug, stripHtml(cat.name), role],
        );
        catIds.set(cat.slug, r.rows[0]!.id);
        stats.categories++;
      }
    });

    // 4) Products + variants, one short transaction per product.
    for (const p of products) {
      try {
        const minor = p.prices.currency_minor_unit ?? 2;
        const currency = (p.prices.currency_code || "").toUpperCase();
        if (!currency) throw new Error("missing currency");
        const desc = stripHtml(p.description || p.short_description);
        const text = `${p.name}\n${desc}\n${p.attributes.flatMap((a) => a.terms.map((t) => t.name)).join(" ")}`;
        const vars = (varsByParent.get(p.id) ?? []).sort((a, b) => a.id - b.id);
        const ownPrice = wooPriceToMinor(p.prices.price, minor);
        const prices = vars.map((v) => wooPriceToMinor(v.prices.price, v.prices.currency_minor_unit ?? minor)).filter((x): x is number => x !== null);
        if (ownPrice !== null && vars.length === 0) prices.push(ownPrice);
        const minPrice = prices.length ? Math.min(...prices) : null;
        const maxPrice = prices.length ? Math.max(...prices) : null;
        const role = roleFor(p.categories);
        const primaryCat = p.categories.find((c) => roleFor([c]) === role) ?? p.categories[0];
        const dims = vars.length === 1 ? parseDimensions(vars[0]!.variation) : p.dimensions?.width ? { width_cm: Number(p.dimensions.width) || null, height_cm: Number(p.dimensions.height) || null, depth_cm: Number(p.dimensions.length) || null } : { width_cm: null, height_cm: null, depth_cm: null };
        const attrColors = p.attributes.filter((a) => /colou?r|finish/i.test(a.name)).flatMap((a) => a.terms.map((t) => stripHtml(t.name)));

        await tx(async (c) => {
          const r = await c.query<{ id: string }>(
            `insert into products(merchant_org_id, external_id, sku, slug, name_en, description_en, primary_category_id, design_role,
               materials, colors, style_tags, width_cm, height_cm, depth_cm, min_price_minor, max_price_minor, currency,
               availability, official_url, moderation_status, is_demo, source, last_synced_at, updated_at)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'approved',false,'woocommerce_store_api',now(),now())
             on conflict (merchant_org_id, external_id) do update set
               sku=excluded.sku, slug=excluded.slug, name_en=excluded.name_en, description_en=excluded.description_en,
               primary_category_id=excluded.primary_category_id, design_role=excluded.design_role, materials=excluded.materials,
               colors=excluded.colors, style_tags=excluded.style_tags, width_cm=excluded.width_cm, height_cm=excluded.height_cm,
               depth_cm=excluded.depth_cm, min_price_minor=excluded.min_price_minor, max_price_minor=excluded.max_price_minor,
               currency=excluded.currency, availability=excluded.availability, official_url=excluded.official_url,
               last_synced_at=now(), updated_at=now()
             returning id`,
            [
              org, String(p.id), p.sku || null, p.slug, stripHtml(p.name), desc || null, primaryCat ? catIds.get(primaryCat.slug) ?? null : null, role,
              findWords(text, MATERIAL_WORDS), [...new Set([...attrColors.map((x) => x.toLowerCase()), ...findWords(text, COLOR_WORDS)])], findWords(text, STYLE_WORDS),
              dims.width_cm, dims.height_cm, dims.depth_cm, minPrice, maxPrice, currency, availability(p), p.permalink,
            ],
          );
          const productId = r.rows[0]!.id;
          await c.query("delete from product_categories where product_id=$1", [productId]);
          for (const cat of p.categories) {
            const cid = catIds.get(cat.slug);
            if (cid) await c.query("insert into product_categories values ($1,$2) on conflict do nothing", [productId, cid]);
          }
          await c.query("delete from product_images where product_id=$1", [productId]);
          let pos = 0;
          for (const img of p.images) {
            await c.query("insert into product_images(product_id, url, thumb_url, alt, position) values ($1,$2,$3,$4,$5)", [productId, img.src, img.thumbnail || img.src, stripHtml(img.alt) || stripHtml(p.name), pos++]);
          }
          await c.query("insert into product_market_availability values ($1,$2) on conflict do nothing", [productId, opts.market]);

          // Variants: keep stable ids by upserting on external_id; remove ones the store no longer lists.
          const keep: string[] = [];
          let vpos = 0;
          for (const v of vars) {
            const vd = parseDimensions(v.variation);
            const sizeAttr = /size/i.test(v.variation) ? v.variation.replace(/^.*?Size:\s*/i, "").split(/,\s*(?=[A-Z][a-z]+:)/)[0] : null;
            const colorAttr = v.variation.match(/(?:Colou?rs?|Finish):\s*([^,]+)/i)?.[1] ?? null;
            const vr = await c.query<{ id: string }>(
              `insert into product_variants(product_id, external_id, sku, label, attributes, color, size, width_cm, height_cm, depth_cm,
                 price_minor, regular_price_minor, currency, availability, image_url, purchase_url, position)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
               on conflict (product_id, external_id) do update set sku=excluded.sku, label=excluded.label, attributes=excluded.attributes,
                 color=excluded.color, size=excluded.size, width_cm=excluded.width_cm, height_cm=excluded.height_cm, depth_cm=excluded.depth_cm,
                 price_minor=excluded.price_minor, regular_price_minor=excluded.regular_price_minor, currency=excluded.currency,
                 availability=excluded.availability, image_url=excluded.image_url, purchase_url=excluded.purchase_url, position=excluded.position
               returning id`,
              [
                productId, String(v.id), v.sku || null, stripHtml(v.variation) || stripHtml(v.name), JSON.stringify(v.attributes ?? []),
                colorAttr ? stripHtml(colorAttr) : null, sizeAttr ? stripHtml(sizeAttr) : null, vd.width_cm, vd.height_cm, vd.depth_cm,
                wooPriceToMinor(v.prices.price, v.prices.currency_minor_unit ?? minor), wooPriceToMinor(v.prices.regular_price, v.prices.currency_minor_unit ?? minor),
                (v.prices.currency_code || currency).toUpperCase(), availability(v), v.images[0]?.src ?? null, v.permalink || p.permalink, vpos++,
              ],
            );
            keep.push(vr.rows[0]!.id);
            stats.variants++;
            const vPrice = wooPriceToMinor(v.prices.price, v.prices.currency_minor_unit ?? minor);
            if (vPrice !== null && vPrice > 0) {
              await c.query(
                `insert into product_prices(product_id, variant_id, currency, price_minor, source, external_ref) values ($1,$2,$3,$4,'woocommerce_store_api',$5)
                 on conflict (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), currency)
                 do update set price_minor = excluded.price_minor, source = excluded.source, updated_at = now()`,
                [productId, vr.rows[0]!.id, (v.prices.currency_code || currency).toUpperCase(), vPrice, v.sku || null],
              );
            }
          }
          // Only remove sizes the STORE no longer lists; sizes that come from the merchant price list stay.
          await c.query("delete from product_variants where product_id=$1 and source='woocommerce_store_api' and not (id = any($2::uuid[]))", [productId, keep]);
          if (!vars.length && ownPrice !== null && ownPrice > 0) {
            await c.query(
              `insert into product_prices(product_id, variant_id, currency, price_minor, source) values ($1,null,$2,$3,'woocommerce_store_api')
               on conflict (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), currency)
               do update set price_minor = excluded.price_minor, updated_at = now()`,
              [productId, currency, ownPrice],
            );
          }
        });
        stats.products++;
      } catch (e) {
        stats.skipped++;
        errors.push({ id: p.id, error: (e as Error).message });
      }
    }

    await q1(`update catalog_imports set status='completed', stats=$2, errors=$3, finished_at=now() where id=$1`, [imp!.id, JSON.stringify(stats), JSON.stringify(errors.slice(0, 200))]);
    log(`done: ${JSON.stringify(stats)}`);
    return stats;
  } catch (e) {
    await q1(`update catalog_imports set status='failed', errors=$2, finished_at=now() where id=$1`, [imp!.id, JSON.stringify([{ error: (e as Error).message }])]);
    throw e;
  }
}

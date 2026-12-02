/**
 * Merchant price-list CSV import (spec §14): template, preview, field mapping,
 * row validation, duplicate detection, error report, updates, external-id mapping.
 *
 * A price list adds prices in ONE currency (e.g. EGP) to the merchant's catalog:
 *   1. row SKU = existing variant SKU            → set that variant's price
 *   2. product name + size = existing variant    → set that variant's price
 *   3. product name exists, size is new          → add the size as a variant
 *   4. product name unknown                      → create the product (with its sizes)
 * Rows that are not products, have no valid price, or repeat with CONFLICTING
 * prices are skipped and reported — never guessed. Values are never invented:
 * missing data (dimensions, links) stays empty.
 */
import { tx, q, q1 } from "@/server/db";
import { HttpError } from "@/server/http-error";
import { minorUnit, parseMajorToMinor } from "@/lib/currency";
import { COLOR_WORDS, MATERIAL_WORDS, STYLE_WORDS, findWords, parseDimensions, roleFromText, stripHtml } from "./catalog-import";

export const PRICE_LIST_TEMPLATE = `"Image URL",ID,Title,"Product Size","Regular Price"
https://example-store.com/images/P1012.jpg,P1012,"Etro Planter Pot","W 40cm H 40cm L 90cm",9250
,P1013,"Etro Planter Pot","W 40cm H 40cm L 70cm",7321
`;

/** RFC 4180 CSV parser (quotes, escaped quotes, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const HEADER_ALIASES: Record<"ref" | "title" | "size" | "price" | "sale" | "image", RegExp> = {
  ref: /^(id|sku|code|external.?id|product.?id|item.?code)$/i,
  title: /^(title|name|product|product.?name)$/i,
  size: /^(product.?size|size|dimensions?|variant)$/i,
  price: /^(regular.?price|price|unit.?price)$/i,
  sale: /^(sale.?price|offer.?price)$/i,
  image: /^(image.?url|image|photo|picture)$/i,
};

export type ColumnMap = Partial<Record<keyof typeof HEADER_ALIASES, number>>;

export function mapColumns(header: string[]): ColumnMap {
  const map: ColumnMap = {};
  header.forEach((h, i) => {
    for (const [k, re] of Object.entries(HEADER_ALIASES)) if (re.test(h.trim()) && map[k as keyof ColumnMap] === undefined) map[k as keyof ColumnMap] = i;
  });
  return map;
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/^size:\s*/i, "").replace(/[^a-z0-9]+/g, "");
/** Size key independent of token order: "W 40cm H 40cm" == "H 40cm W 40cm". */
export function sizeKey(s: string | null | undefined): string {
  const t = (s ?? "").toLowerCase().replace(/^size:\s*/i, "");
  const dims = [...t.matchAll(/\b(w|h|d|l|dia|d1|d2)\s*[:=]?\s*(\d+(?:\.\d+)?)/g)].map((m) => `${m[1]}${m[2]}`);
  return dims.length ? dims.sort().join("|") : norm(t);
}
const NOT_A_PRODUCT = /placeholder|testing|test payment|^test\b|dummy/i;

export type RowPlan = {
  line: number;
  ref: string;
  title: string;
  size: string;
  priceMinor: number | null;
  imageUrl: string | null;
  action: "update_variant" | "update_product" | "add_variant" | "new_product" | "skip" | "duplicate";
  matchedBy?: "sku" | "name_size" | "name";
  reason?: string;
  productId?: string;
  variantId?: string;
  productName?: string;
};

export type PriceListPlan = {
  currency: string;
  columns: ColumnMap;
  rows: RowPlan[];
  summary: Record<RowPlan["action"], number> & { total: number; new_products_distinct: number };
};

/** Builds the import plan without writing anything (the "preview"). */
export async function analyzePriceList(input: { merchantOrgId: string; csvText: string; currency: string; merchantHost?: string | null }): Promise<PriceListPlan> {
  const currency = input.currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(422, "Currency must be a 3-letter code");
  if (!(await q1("select 1 from currencies where code=$1", [currency]))) throw new HttpError(422, `Unsupported currency ${currency}`);
  const table = parseCsv(input.csvText);
  if (table.length < 2) throw new HttpError(422, "The file has no data rows");
  if (table.length > 20000) throw new HttpError(413, "Too many rows (max 20,000)");
  const columns = mapColumns(table[0]!);
  if (columns.title === undefined || columns.price === undefined) throw new HttpError(422, "Required columns not found: Title and Regular Price (see the template)");

  const variants = await q<{ id: string; product_id: string; sku: string | null; size: string | null; label: string; name: string }>(
    `select v.id, v.product_id, v.sku, v.size, v.label, p.name_en as name from product_variants v join products p on p.id = v.product_id where p.merchant_org_id = $1`,
    [input.merchantOrgId],
  );
  const products = await q<{ id: string; name: string; sku: string | null; has_variants: boolean }>(
    `select p.id, p.name_en as name, p.sku, exists (select 1 from product_variants v where v.product_id = p.id) as has_variants from products p where p.merchant_org_id = $1`,
    [input.merchantOrgId],
  );
  const bySku = new Map(variants.filter((v) => v.sku).map((v) => [v.sku!.trim().toUpperCase(), v]));
  const byNameSize = new Map(variants.map((v) => [`${norm(v.name)}|${sizeKey(v.size ?? v.label)}`, v]));
  const productByName = new Map(products.map((p) => [norm(p.name), p]));
  const productBySku = new Map(products.filter((p) => p.sku).map((p) => [p.sku!.trim().toUpperCase(), p]));

  const get = (r: string[], k: keyof ColumnMap) => (columns[k] === undefined ? "" : (r[columns[k]!] ?? "").trim());
  const rows: RowPlan[] = [];
  const seen = new Map<string, RowPlan>();
  const conflicts = new Set<string>();

  table.slice(1).forEach((r, i) => {
    const line = i + 2;
    const title = stripHtml(get(r, "title")).replace(/\s+/g, " ");
    const ref = get(r, "ref");
    const size = get(r, "size");
    const priceRaw = get(r, "sale") || get(r, "price");
    const imageRaw = get(r, "image");
    const priceMinor = priceRaw ? parseMajorToMinor(priceRaw, currency) : null;
    const plan: RowPlan = { line, ref, title, size, priceMinor, imageUrl: null, action: "skip" };
    if (imageRaw) {
      try {
        const u = new URL(imageRaw);
        if (u.protocol === "https:" && (!input.merchantHost || u.hostname === input.merchantHost)) plan.imageUrl = u.toString();
      } catch {
        /* invalid URL: ignored, reported below only if it matters */
      }
    }
    if (!title) plan.reason = "missing product title";
    else if (NOT_A_PRODUCT.test(title)) plan.reason = "not a product (placeholder/test row)";
    else if (priceMinor === null || priceMinor <= 0) plan.reason = priceRaw ? `invalid price "${priceRaw}"` : "missing price";
    if (plan.reason) return void rows.push(plan);

    // Duplicate detection: identical repeats collapse, conflicting prices are rejected.
    const key = `${ref.toUpperCase()}|${norm(title)}|${sizeKey(size)}`;
    const first = seen.get(key);
    if (first) {
      if (first.priceMinor === priceMinor) {
        plan.action = "duplicate";
        plan.reason = `same as line ${first.line}`;
      } else {
        conflicts.add(key);
        plan.reason = `conflicting price with line ${first.line} for the same product/size`;
      }
      return void rows.push(plan);
    }
    seen.set(key, plan);

    const skuHit = ref ? bySku.get(ref.toUpperCase()) : undefined;
    const nsHit = byNameSize.get(`${norm(title)}|${sizeKey(size)}`);
    const v = skuHit ?? nsHit;
    if (v) Object.assign(plan, { action: "update_variant", matchedBy: skuHit ? "sku" : "name_size", productId: v.product_id, variantId: v.id, productName: v.name });
    else {
      const p = (ref ? productBySku.get(ref.toUpperCase()) : undefined) ?? productByName.get(norm(title));
      if (p && !p.has_variants && !size) Object.assign(plan, { action: "update_product", matchedBy: "name", productId: p.id, productName: p.name });
      else if (p) Object.assign(plan, { action: "add_variant", matchedBy: "name", productId: p.id, productName: p.name });
      else Object.assign(plan, { action: "new_product", productName: title });
    }
    rows.push(plan);
  });

  // Every row of a conflicting group is skipped (including the first one).
  for (const r of rows) {
    const key = `${r.ref.toUpperCase()}|${norm(r.title)}|${sizeKey(r.size)}`;
    if (conflicts.has(key) && r.action !== "skip") {
      r.action = "skip";
      r.reason = "conflicting prices for the same product/size in this file";
    }
  }
  const summary = { update_variant: 0, update_product: 0, add_variant: 0, new_product: 0, skip: 0, duplicate: 0, total: rows.length, new_products_distinct: 0 };
  for (const r of rows) summary[r.action]++;
  summary.new_products_distinct = new Set(rows.filter((r) => r.action === "new_product").map((r) => norm(r.title))).size;
  return { currency, columns, rows, summary };
}

/** Applies a plan. New products are "approved" when an admin imports, else "pending" moderation. */
export async function applyPriceList(input: { merchantOrgId: string; plan: PriceListPlan; startedBy: string | null; approveNew: boolean; market: string; fileName?: string }) {
  const { plan } = input;
  const imp = await q1<{ id: string }>(
    "insert into catalog_imports(merchant_org_id, source, status, started_by) values ($1,$2,'running',$3) returning id",
    [input.merchantOrgId, `price_list_csv:${plan.currency}:${(input.fileName ?? "upload.csv").slice(0, 80)}`, input.startedBy],
  );
  const mu = minorUnit(plan.currency);
  const upsertPrice = `insert into product_prices(product_id, variant_id, currency, price_minor, source, external_ref) values ($1,$2,$3,$4,'merchant_price_list_csv',$5)
    on conflict (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), currency)
    do update set price_minor = excluded.price_minor, source = excluded.source, external_ref = excluded.external_ref, updated_at = now()`;
  const createdProducts = new Map<string, string>(); // normalized title -> product id
  let written = 0;

  await tx(async (c) => {
    for (const r of plan.rows) {
      if (r.action === "skip" || r.action === "duplicate" || r.priceMinor === null) continue;
      if (r.action === "update_variant") {
        await c.query(upsertPrice, [r.productId, r.variantId, plan.currency, r.priceMinor, r.ref || null]);
        if (r.ref) await c.query("update product_variants set sku = coalesce(nullif(sku,''), $2) where id = $1", [r.variantId, r.ref]);
      } else if (r.action === "update_product") {
        await c.query(upsertPrice, [r.productId, null, plan.currency, r.priceMinor, r.ref || null]);
      } else {
        let productId = r.productId ?? createdProducts.get(norm(r.title));
        if (!productId) {
          const dims = parseDimensions(r.size);
          let role = roleFromText(r.title);
          if (!role && /lamp/i.test(r.title)) role = (dims.height_cm ?? 0) >= 100 ? "floor_lamp" : "table_lamp";
          const slug = `${r.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-pl`;
          const p = await c.query<{ id: string }>(
            `insert into products(merchant_org_id, external_id, sku, slug, name_en, design_role, materials, colors, style_tags, currency, availability, moderation_status, source, last_synced_at)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'unknown',$11,'merchant_price_list_csv', now())
             on conflict (merchant_org_id, external_id) do update set name_en = excluded.name_en, last_synced_at = now() returning id`,
            [input.merchantOrgId, `pricelist:${norm(r.title)}`, r.ref || null, slug, r.title, role, findWords(r.title, MATERIAL_WORDS), findWords(r.title, COLOR_WORDS), findWords(r.title, STYLE_WORDS), plan.currency, input.approveNew ? "approved" : "pending"],
          );
          productId = p.rows[0]!.id;
          createdProducts.set(norm(r.title), productId);
          await c.query("insert into product_market_availability values ($1,$2) on conflict do nothing", [productId, input.market]);
        }
        if (r.imageUrl && !(await c.query("select 1 from product_images where product_id=$1 and url=$2", [productId, r.imageUrl])).rowCount) {
          const pos = (await c.query<{ n: number }>("select count(*)::int as n from product_images where product_id=$1", [productId])).rows[0]!.n;
          await c.query("insert into product_images(product_id, url, thumb_url, alt, position) values ($1,$2,$2,$3,$4)", [productId, r.imageUrl, r.title, pos]);
        }
        if (!r.size && r.action === "new_product") {
          await c.query(upsertPrice, [productId, null, plan.currency, r.priceMinor, r.ref || null]);
        } else {
          const dims = parseDimensions(r.size);
          const ext = `pricelist:${r.ref || ""}:${sizeKey(r.size) || "default"}`;
          const v = await c.query<{ id: string }>(
            `insert into product_variants(product_id, external_id, sku, label, size, width_cm, height_cm, depth_cm, currency, availability, image_url, source, position)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'unknown',$10,'merchant_price_list_csv', 1000)
             on conflict (product_id, external_id) do update set label = excluded.label, sku = excluded.sku returning id`,
            [productId, ext, r.ref || null, r.size ? `Size: ${r.size}` : "Standard", r.size || null, dims.width_cm, dims.height_cm, dims.depth_cm, plan.currency, r.imageUrl],
          );
          await c.query(upsertPrice, [productId, v.rows[0]!.id, plan.currency, r.priceMinor, r.ref || null]);
        }
      }
      written++;
    }
  });
  const errors = plan.rows.filter((r) => r.action === "skip").map((r) => ({ line: r.line, title: r.title, reason: r.reason }));
  await q("update catalog_imports set status='completed', stats=$2, errors=$3, finished_at=now() where id=$1", [imp!.id, JSON.stringify({ ...plan.summary, written, currency: plan.currency, minor_unit: mu }), JSON.stringify(errors.slice(0, 500))]);
  return { importId: imp!.id, written, summary: plan.summary, errors };
}

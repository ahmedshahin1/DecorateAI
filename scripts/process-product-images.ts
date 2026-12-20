/**
 * Batch preprocessing of product photos into placement-ready references (product_assets).
 *
 *   pnpm catalog:process-images [--csv] [--merchant shaheen-farouk-designs] [--role side_table] [--limit 50] [--product <uuid>]
 *
 * For each product: classifies every photo (isolated / styled scene / several pieces / set), segments ONE
 * piece, scores confidence, stores the cut-out + metadata, and records the normalised placement size.
 * Already-processed photos (same pipeline version) are skipped, so it can be re-run safely.
 * Prints a readiness summary at the end (ready / ambiguous / unusable / missing).
 */
import "@/config/load-env";
import { q } from "@/server/db";
import { dimsFor, getProductAsset } from "@/server/ai/product-assets";
import { assetVariant, productSemantics } from "@/server/catalog/product-semantics";

const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const params: unknown[] = [];
const where = ["p.is_demo = false"];
const add = (sql: string, v: unknown) => {
  params.push(v);
  where.push(sql.replace("?", `$${params.length}`));
};
if (arg("merchant")) add("o.slug = ?", arg("merchant"));
if (arg("role")) add("p.design_role = ?", arg("role"));
if (arg("product")) add("p.id = ?", arg("product"));
// --csv: only the approved CSV price-list catalog (the products the app can show).
if (process.argv.includes("--csv")) where.push("p.id in (select product_id from csv_price_ranges)");
const limit = Math.max(1, Math.min(5000, Number(arg("limit") ?? 1000)));

const products = await q<{ id: string; name_en: string; design_role: string | null; width_cm: number | null; height_cm: number | null; depth_cm: number | null; label: string | null }>(
  `select p.id, p.name_en, p.design_role, p.width_cm::float, p.height_cm::float, p.depth_cm::float,
          (select v.label from product_variants v where v.product_id = p.id order by v.position limit 1) as label
     from products p join organizations o on o.id = p.merchant_org_id
    where ${where.join(" and ")} order by p.name_en limit ${limit}`,
  params,
);
console.log(`processing ${products.length} products…`);
const tally = { ready: 0, ambiguous: 0, unusable: 0, missing: 0, review: 0 };
let n = 0;
for (const p of products) {
  n++;
  const role = p.design_role ?? "decor";
  const urls = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [p.id])).map((r) => r.url);
  if (!urls.length) {
    tally.missing++;
    console.log(`[${n}/${products.length}] ${p.name_en}: no photos`);
    continue;
  }
  const t = Date.now();
  try {
    // Same product understanding as a design item (variant naming one piece of a set → its own one-piece asset).
    const sem = productSemantics({ name: p.name_en, categoryRole: p.design_role, variantLabel: p.label });
    if (!sem.placeable) {
      console.log(`[${n}/${products.length}] ${p.name_en}: skipped — ${sem.conflicts.join("; ")}`);
      continue;
    }
    const res = await getProductAsset({ productId: p.id, role: sem.role, name: p.name_en, urls, dims: dimsFor(sem.role, p.label, p), ...assetVariant(sem, p.name_en) });
    const s = res.best?.status ?? "unusable";
    tally[s]++;
    const quality = res.best?.qualityStatus ?? (res.all.some((a) => a.qualityStatus === "needs_review") ? "needs_review" : "-");
    if (quality === "needs_review") tally.review++;
    console.log(`[${n}/${products.length}] ${p.name_en}: ${res.best ? `${res.best.classification}, ${s} (${res.best.confidence})` : "no usable photo"} · quality ${quality} — ${res.all.length} photo(s), ${Math.round((Date.now() - t) / 1000)} s`);
  } catch (e) {
    tally.unusable++;
    console.log(`[${n}/${products.length}] ${p.name_en}: failed — ${(e as Error).message.slice(0, 120)}`);
  }
}
console.log(`\nreadiness: ${tally.ready} ready · ${tally.ambiguous} ambiguous · ${tally.unusable} unusable · ${tally.missing} without photos · ${tally.review} need review (cut-out rejected by the quality gate)`);
process.exit(0);

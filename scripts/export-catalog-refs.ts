/**
 * Exports the catalog reference pack: one clean cut-out per approved CSV product photo, shipped with the app in
 * catalog-data/shaheen-farouk-designs/refs (manifest.json + WebP files). Customers then get clean product references
 * for the AI photo without installing any model.
 *
 *   pnpm catalog:export-refs [--out catalog-data/shaheen-farouk-designs/refs]
 *
 * Sources, in order: cut-outs made by `pnpm catalog:process-images --csv` (status ready, quality ok/completed), then a
 * plain-background cut-out of the merchant photo (studio shots only). Products with neither are listed as missing —
 * nothing is invented. The pack is keyed by the merchant photo URL + variant key (product ids differ per install).
 * Cut-outs made by `pnpm catalog:picked-refs` (photos chosen by a person, refs-picked.json) are kept as they are.
 * Products listed in catalog-data/shaheen-farouk-designs/refs-review.json (operator visual review) are left out.
 */
import "@/config/load-env";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { q } from "@/server/db";
import { getFile } from "@/lib/storage";
import { ASSET_PIPELINE_VERSION } from "@/server/ai/product-assets";
import { plainBackgroundCutout } from "@/server/ai/product-refs";

type Entry = { url: string; variantKey: string; file: string; quality: string; method: string; product: string; slug: string };
const i = process.argv.indexOf("--out");
const out = i > 0 ? process.argv[i + 1]! : join("catalog-data", "shaheen-farouk-designs", "refs");
mkdirSync(out, { recursive: true });
const old = existsSync(join(out, "manifest.json")) ? (JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")) as { entries: Entry[] }).entries : [];
const picked = old.filter((e) => e.method === "picked_photo");
for (const f of readdirSync(out)) if (f.endsWith(".webp") && !picked.some((e) => e.file === f)) rmSync(join(out, f));

const reviewFile = join("catalog-data", "shaheen-farouk-designs", "refs-review.json");
const rejected: Record<string, string> = existsSync(reviewFile) ? JSON.parse(readFileSync(reviewFile, "utf8")).rejected ?? {} : {};
const products = await q<{ id: string; name_en: string; slug: string; images: string[] | null }>(
  `select p.id, p.name_en, p.slug, array(select i.url from product_images i where i.product_id = p.id order by i.position) as images
     from products p where p.id in (select product_id from csv_price_ranges) order by p.name_en`,
);
const entries: Entry[] = [...picked];
const missing: string[] = [];
let bytes = 0;
const webp = async (png: Buffer) => sharp(png).resize(640, 640, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82, alphaQuality: 90 }).toBuffer();
const write = async (png: Buffer, url: string, variantKey: string, quality: string, method: string, p: { name_en: string; slug: string }) => {
  const file = `${createHash("sha1").update(`${url}|${variantKey}`).digest("hex").slice(0, 16)}.webp`;
  const buf = await webp(png);
  writeFileSync(join(out, file), buf);
  bytes += buf.length;
  entries.push({ url, variantKey, file, quality, method, product: p.name_en, slug: p.slug });
};

for (const p of products) {
  if (picked.some((e) => e.slug === p.slug)) continue;
  if (rejected[p.name_en]) {
    missing.push(p.name_en);
    console.log(`rejected ${p.name_en}: ${rejected[p.name_en]}`);
    continue;
  }
  const assets = await q<{ source_url: string; variant_key: string; cutout_path: string | null; completed_path: string | null; quality_status: string }>(
    `select source_url, variant_key, cutout_path, completed_path, quality_status from product_assets
      where product_id=$1 and pipeline_version=$2 and status='ready' and quality_status in ('ok','completed')`,
    [p.id, ASSET_PIPELINE_VERSION],
  );
  let n = 0;
  for (const a of assets) {
    const path = a.completed_path ?? a.cutout_path;
    const png = path ? await getFile(path).catch(() => null) : null;
    if (!png) continue;
    await write(png, a.source_url, a.variant_key ?? "", a.quality_status, "segmentation", p);
    n++;
  }
  if (!n) {
    for (const url of (p.images ?? []).slice(0, 4)) {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (!r?.ok) continue;
      const cut = await plainBackgroundCutout(Buffer.from(await r.arrayBuffer())).catch(() => null);
      if (!cut) continue;
      await write(cut.png, url, "", "plain_background", "plain_background", p);
      n++;
      break;
    }
  }
  if (!n) missing.push(p.name_en);
  console.log(`${n ? "ok     " : "missing"} ${p.name_en}${n ? ` (${n})` : ""}`);
}

writeFileSync(join(out, "manifest.json"), JSON.stringify({ version: 1, pipeline: ASSET_PIPELINE_VERSION, created: new Date().toISOString(), entries, missing, rejected }, null, 1));
console.log(`\n${products.length - missing.length}/${products.length} products have a reference · ${entries.length} files · ${(bytes / 1048576).toFixed(1)} MB → ${out}`);
process.exit(0);

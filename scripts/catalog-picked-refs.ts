/**
 * Adds cut-outs of hand-picked merchant photos to the catalog reference pack (the products the AI photo can show).
 *
 *   pnpm catalog:picked-refs [--only <slug>]
 *
 * catalog-data/shaheen-farouk-designs/refs-picked.json lists, per product, the merchant photo that shows ONE piece alone and
 * complete, and (optional) the part of the photo to look at: crop [left, top, right, bottom] as shares of the photo;
 * fill: true keeps what is inside the outline (the glass of a mirror). A product sold in several colours has one line per colour,
 * with that colour's own photo.
 * flat: the crop is exactly a flat rectangular piece (a picture seen straight on): nothing has to be cut out.
 * piece: the photo shows one piece of a set that is sold piece by piece (mirror, shelf, sink, wall_light …).
 * The object is cut out on this computer (BiRefNet, free, no upload). Every new cut-out must be looked at by a person before
 * it is committed; a bad one is removed from the list. Existing entries are kept; the script can be re-run.
 */
import "@/config/load-env";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import sharp from "sharp";
import { q } from "@/server/db";
import { fetchReferencePhoto } from "@/server/ai/product-refs";
import { segment } from "@/server/ai/cutout";

type Entry = { url: string; variantKey: string; file: string; quality: string; method: string; product: string; slug?: string };
const dir = join("catalog-data", "shaheen-farouk-designs"), file = join(dir, "refs", "manifest.json");
const manifest = JSON.parse(readFileSync(file, "utf8")) as { entries: Entry[]; missing: string[]; rejected: Record<string, string> };
const picked = JSON.parse(readFileSync(join(dir, "refs-picked.json"), "utf8")) as { slug: string; url: string; crop?: [number, number, number, number]; fill?: boolean; flat?: boolean; piece?: string }[];
const products = await q<{ slug: string; name_en: string; url: string | null }>(
  `select p.slug, p.name_en, i.url from products p left join product_images i on i.product_id = p.id where p.id in (select product_id from csv_price_ranges)
   union select p.slug, p.name_en, v.image_url from products p join product_variants v on v.product_id = p.id where v.image_url is not null and p.id in (select product_id from csv_price_ranges)`,
);
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;

// Older entries get the product's page name, so they are still found when the shop changes its photo list.
for (const e of manifest.entries) e.slug ??= products.find((p) => p.url === e.url && p.name_en === e.product)?.slug;
manifest.entries = manifest.entries.filter((e) => e.method !== "picked_photo" || picked.some((p) => p.url === e.url && p.slug === e.slug));

/** Everything the outline encloses becomes part of the cut-out again, with the photo's own pixels. */
async function fillInside(cut: Buffer): Promise<Buffer> {
  const { data, info: { width: W, height: H } } = await sharp(cut).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const outside = new Uint8Array(W * H), queue: number[] = [];
  const visit = (i: number) => { if (!outside[i] && data[i * 4 + 3]! < 128) { outside[i] = 1; queue.push(i); } };
  for (let x = 0; x < W; x++) { visit(x); visit((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { visit(y * W); visit(y * W + W - 1); }
  while (queue.length) { const i = queue.pop()!, x = i % W; if (x) visit(i - 1); if (x < W - 1) visit(i + 1); if (i >= W) visit(i - W); if (i < W * (H - 1)) visit(i + W); }
  // The colours under transparent pixels are still the photo's.
  for (let i = 0; i < W * H; i++) if (!outside[i] && data[i * 4 + 3]! < 255) data[i * 4 + 3] = outside[i - 1] || outside[i + 1] || outside[i - W] || outside[i + W] ? data[i * 4 + 3]! : 255;
  return sharp(data, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
}

const save = () => {
  const done = new Set(manifest.entries.map((e) => e.slug));
  manifest.missing = [...new Set(products.filter((p) => !done.has(p.slug)).map((p) => p.name_en))].sort();
  manifest.rejected = Object.fromEntries(Object.entries(manifest.rejected).filter(([n]) => manifest.missing.includes(n)));
  manifest.entries.sort((a, b) => a.product.localeCompare(b.product));
  writeFileSync(file, JSON.stringify(manifest, null, 1));
  return done.size;
};
let made = 0;
const keyOf = (p: { piece?: string }) => (p.piece ? `single:${p.piece}` : "");
for (const p of picked) {
  const name = products.find((x) => x.slug === p.slug && x.url === p.url)?.name_en;
  if (!name) throw new Error(`${p.slug}: not in the approved catalog, or the photo is not this product's own photo`);
  const out = `${createHash("sha1").update(`${p.url}|${(p.crop ?? []).join(",")}${p.fill ? "|fill" : ""}${p.flat ? "|flat" : ""}`).digest("hex").slice(0, 16)}.webp`;
  const have = manifest.entries.some((e) => e.slug === p.slug && e.file === out && e.variantKey === keyOf(p) && e.method === "picked_photo") && existsSync(join(dir, "refs", out));
  if (have || (only && only !== p.slug)) continue;
  // White under see-through photos, like the shop's page.
  const { data, info } = await sharp(await fetchReferencePhoto(p.url)).rotate().flatten({ background: "#ffffff" }).resize(1280, 1280, { fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
  const [l, t, r, b] = p.crop ?? [0, 0, 1, 1];
  const part = await sharp(data).extract({ left: Math.round(l * info.width), top: Math.round(t * info.height), width: Math.floor((r - l) * info.width), height: Math.floor((b - t) * info.height) }).png().toBuffer();
  const cut = p.flat ? { png: part, width: Math.floor((r - l) * info.width), height: Math.floor((b - t) * info.height) } : await segment(part, { crop: true }).catch((e: Error) => (console.log(`FAILED ${name}: ${e.message}`), null));
  if (!cut) continue;
  const png = p.fill ? await fillInside(cut.png) : cut.png;
  writeFileSync(join(dir, "refs", out), await sharp(png).resize(640, 640, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82, alphaQuality: 90 }).toBuffer());
  manifest.entries = [...manifest.entries.filter((e) => e.slug !== p.slug || e.variantKey !== keyOf(p) || (e.url !== p.url && picked.some((x) => x.slug === e.slug && x.url === e.url))), { url: p.url, variantKey: keyOf(p), file: out, quality: "ok", method: "picked_photo", product: name, slug: p.slug }];
  made++;
  save();
  console.log(`cut out ${name} (${cut.width} × ${cut.height})`);
}
// Cut-outs of photos that are no longer in the pack.
const covered = save();
for (const f of readdirSync(join(dir, "refs"))) if (f.endsWith(".webp") && !manifest.entries.some((e) => e.file === f)) rmSync(join(dir, "refs", f));
console.log(`${made} new cut-outs; the pack now covers ${covered} of ${new Set(products.map((p) => p.slug)).size} products`);
process.exit(0);

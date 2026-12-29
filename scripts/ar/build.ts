/**
 * Builds the files of the 3-D / AR page (public/view3d) from the approved catalog and the validated 3-D models.
 *   pnpm ar:build
 *
 * Only products listed here are exported: each one was looked at from six sides (a passed automatic check is not enough:
 * two coffee tables passed it with holes in them). The build stops if a size does not match the catalog.
 */
import "@/config/load-env";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { getFile } from "@/lib/storage";
import { fitGlb, latheGlb, measureGlb, outlineOf, readGlb } from "@/lib/glb";
import { fetchReferencePhoto } from "@/server/ai/product-refs";
import { pool, q1 } from "@/server/db";

type Item = { slug: string; name: string; /** one uniform material: a clean area of the merchant photo (left, top, width, height as shares) and its real width in metres */ surface?: { crop: [number, number, number, number]; metres: number; roughness: number } };
const ITEMS: Item[] = [
  { slug: "nero-side-table", name: "Nero Side Table" },
  { slug: "pilon-coffee-table", name: "Pilon Coffee Table", surface: { crop: [0.26, 0.6, 0.48, 0.21], metres: 0.46, roughness: 0.7 } },
  { slug: "capri-botanical-pot", name: "Capri Botanical Pot" },
];
const LIMITS = { correction: 0.12, size: 0.002, bytes: 5_000_000, triangles: 100_000 };
const OUT = join(process.cwd(), "public/view3d");

/** A repeating surface from a small photo area: even light, then random pieces laid over each other with soft edges, wrapping around. */
async function repeatingSurface(photo: Buffer, crop: [number, number, number, number], size = 768): Promise<Buffer> {
  const m = await sharp(photo).metadata(), [l, t, w, h] = crop.map((v, i) => Math.round(v * (i % 2 ? m.height! : m.width!))) as [number, number, number, number];
  const k = size / w, sw = size, sh = Math.round(h * k);
  const src = await sharp(photo).extract({ left: l, top: t, width: w, height: h }).resize(sw, sh, { kernel: "lanczos3" }).removeAlpha().raw().toBuffer();
  const low = await sharp(src, { raw: { width: sw, height: sh, channels: 3 } }).blur(50).raw().toBuffer();
  const mean = [0, 1, 2].map((c) => { let s = 0; for (let i = c; i < src.length; i += 3) s += src[i]!; return s / (src.length / 3); });
  const flat = Float32Array.from(src, (v, i) => (v / Math.max(1, low[i]!)) * mean[i % 3]!);
  const out = new Float32Array(size * size * 3), wt = new Float32Array(size * size), P = Math.min(sh, 150), F = 22;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y0 = 0; y0 < size; y0 += P - F) for (let x0 = 0; x0 < size; x0 += P - F) {
    const ox = Math.floor(rnd() * (sw - P)), oy = Math.floor(rnd() * (sh - P + 1));
    for (let y = 0; y < P; y++) for (let x = 0; x < P; x++) {
      const e = Math.min(1, (Math.min(x, y, P - 1 - x, P - 1 - y) + 1) / F), a = e ** 3 + 1e-4, i = ((y0 + y) % size) * size + ((x0 + x) % size), j = (oy + y) * sw + ox + x;
      wt[i]! += a; for (let c = 0; c < 3; c++) out[i * 3 + c]! += flat[j * 3 + c]! * a;
    }
  }
  return sharp(Buffer.from(Uint8Array.from(out, (v, i) => Math.max(0, Math.min(255, Math.round(v / wt[(i / 3) | 0]!))))), { raw: { width: size, height: size, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
}

mkdirSync(join(OUT, "models"), { recursive: true });
const list: unknown[] = [];
for (const it of ITEMS) {
  const r = await q1<{ sku: string | null; official_url: string; dims_cm: { w: number; d: number; h: number; approximate: boolean }; mesh_path: string; source_url: string; variant_label: string | null; design_role: string; iou: number }>(
    `select p.sku, p.official_url, p.design_role, m.dims_cm, m.mesh_path, m.source_url, m.variant_label, (m.quality->>'silhouetteIoU')::float as iou
       from products p join product_meshes m on m.product_id=p.id
      where p.name_en=$1 and p.moderation_status='approved' and p.is_demo=false and m.status='ready' and coalesce(m.review_decision,'')<>'rejected' order by m.pipeline_version desc, m.confidence desc limit 1`, [it.name]);
  if (!r) throw new Error(`${it.name}: no approved product with a validated 3-D model`);
  if (r.dims_cm.approximate) throw new Error(`${it.name}: the catalog does not give an exact size`);
  const want: [number, number, number] = [r.dims_cm.w / 100, r.dims_cm.h / 100, r.dims_cm.d / 100];
  const src = readGlb(await getFile(r.mesh_path)), before = measureGlb(src).size;
  const correction = want.map((x, i) => x / before[i]!);
  if (correction.some((f) => Math.abs(f - 1) > LIMITS.correction)) throw new Error(`${it.name}: the model is ${before.map((x) => (x * 100).toFixed(1)).join("×")} cm, too far from the catalog`);
  let glb = fitGlb(src, want);
  if (it.surface) {
    const outline = outlineOf(readGlb(glb)), rim = Math.max(...outline.map((p) => p[0]));
    const texture = await repeatingSurface(await fetchReferencePhoto(r.source_url), it.surface.crop);
    glb = latheGlb({ name: it.name, profile: outline.map(([x, y]) => [(x * want[0]) / 2 / rim, y]), texture, textureMetres: it.surface.metres, roughness: it.surface.roughness });
  }
  const now = measureGlb(readGlb(glb));
  if (now.size.some((x, i) => Math.abs(x / want[i]! - 1) > LIMITS.size) || Math.abs(now.min[1]) > 1e-4 || glb.length > LIMITS.bytes || now.triangles > LIMITS.triangles) throw new Error(`${it.name}: export check failed (${now.size}, base ${now.min[1]}, ${glb.length} bytes, ${now.triangles} triangles)`);
  writeFileSync(join(OUT, "models", `${it.slug}.glb`), glb);
  list.push({ slug: it.slug, sku: r.sku, name: it.name, role: r.design_role, size_cm: { w: r.dims_cm.w, d: r.dims_cm.d, h: r.dims_cm.h }, variant: r.variant_label, url: r.official_url, model: `models/${it.slug}.glb`, bytes: glb.length, sha256: createHash("sha256").update(glb).digest("hex"), outline_match: r.iou, size_correction: correction.map((f) => Math.round(f * 1000) / 1000) });
  console.log(`${it.name}: ${now.size.map((x) => (x * 100).toFixed(1)).join(" × ")} cm (w × h × d), ${now.triangles} triangles, ${(glb.length / 1e6).toFixed(2)} MB, correction ${correction.map((f) => f.toFixed(3)).join(" ")}`);
}
writeFileSync(join(OUT, "products.json"), JSON.stringify(list, null, 1) + "\n");
await pool().end();

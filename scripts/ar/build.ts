/**
 * Builds the files of the 3-D / AR page (public/view3d) from the approved catalog, the merchant photos and scripts/ar/items.ts.
 *   pnpm ar:build [slug …]     (without names: everything)
 *
 * For every product and size: GLB (computer, Android), USDZ (iPhone, iPad) and one record in products.json with the size,
 * the checks and the known limits. The build stops when a size does not match the catalog; it never "fixes" a wrong shape.
 */
import "@/config/load-env";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { fitGlb, latheGlb, measureGlb, outlineOf, readGlb } from "@/lib/glb";
import { getFile } from "@/lib/storage";
import { writeUsdz } from "@/lib/usdz";
import { fetchReferencePhoto } from "@/server/ai/product-refs";
import { pool, q, q1 } from "@/server/db";
import { ITEMS, type Item } from "./items";
import { silhouette } from "./silhouette";
import { fullSizeCut, turnedGlb } from "./turned";

/** correction = photo or model proportion against the catalog; outline = overlap of model and product seen from the photo's side. */
const LIMITS = { correction: 0.12, outline: 0.93, size: 0.002, bytes: 5_000_000, triangles: 100_000 };
const OUT = join(process.cwd(), "public/view3d"), REFS = join(process.cwd(), "catalog-data/shaheen-farouk-designs/refs");
const only = process.argv.slice(2);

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

type Variant = { sku: string | null; name_ar: string | null; official_url: string; design_role: string; label: string; external_id: string; w: number; d: number | null; h: number };
type Made = { glb: Buffer; photo: string; outline: number; correction: number[]; camera?: { tilt: number; distance: number } };
const refs = (JSON.parse(readFileSync(join(REFS, "manifest.json"), "utf8")) as { entries: { slug: string; variantKey: string; file: string; url: string }[] }).entries;

async function fromMesh(it: Extract<Item, { from: "mesh" }>, v: Variant, want: [number, number, number]): Promise<Made> {
  const r = await q1<{ dims_cm: { w: number; d: number; h: number; approximate: boolean }; mesh_path: string; source_url: string; iou: number }>(
    `select m.dims_cm, m.mesh_path, m.source_url, (m.quality->>'silhouetteIoU')::float as iou from products p join product_meshes m on m.product_id=p.id
      where p.slug=$1 and m.status='ready' and coalesce(m.review_decision,'')<>'rejected' order by m.pipeline_version desc, m.confidence desc limit 1`, [it.slug]);
  if (!r) throw new Error(`${it.name}: no validated 3-D model`);
  if (r.dims_cm.approximate || r.dims_cm.w !== v.w || r.dims_cm.h !== v.h) throw new Error(`${it.name}: the model was made for another size (${JSON.stringify(r.dims_cm)})`);
  const src = readGlb(await getFile(r.mesh_path)), before = measureGlb(src).size, correction = want.map((x, i) => x / before[i]!);
  let glb = fitGlb(src, want);
  if (it.surface) {
    const outline = outlineOf(readGlb(glb)), rim = Math.max(...outline.map((p) => p[0]));
    const texture = await repeatingSurface(await fetchReferencePhoto(r.source_url), it.surface.crop);
    glb = latheGlb({ name: it.name, profile: outline.map(([x, y]) => [(x * want[0]) / 2 / rim, y]), texture, textureMetres: it.surface.metres, roughness: it.surface.roughness });
  }
  return { glb, photo: r.source_url, outline: r.iou, correction };
}
async function fromOutline(it: Extract<Item, { from: "outline" }>, v: Variant, want: [number, number, number]): Promise<Made> {
  const ref = refs.find((e) => e.slug === it.slug && !e.variantKey);
  if (!ref) throw new Error(`${it.name}: no reference cut-out`);
  const cut = await fullSizeCut(await fetchReferencePhoto(ref.url), readFileSync(join(REFS, ref.file)), it.at);
  const t = await turnedGlb(it.name, cut, { w: want[0] * 100, h: want[1] * 100, d: want[2] * 100 }, it.spec);
  // The builder lays the outline on the catalog size; what had to be stretched is the difference of the proportions.
  const glb = fitGlb(readGlb(t.glb), want, { keepNormals: true, back: it.placement === "wall" }), seen = silhouette(glb, cut, it.spec.parts?.[0]?.from);
  return { glb, photo: ref.url, outline: seen.overlap, correction: [1, t.proportion, 1], camera: seen };
}

mkdirSync(join(OUT, "models"), { recursive: true });
const file = join(OUT, "products.json"), list: Record<string, unknown>[] = [];
const old = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { id: string; slug: string; sha256: string; version?: number }[]) : [];
const failed: string[] = [];
for (const it of ITEMS) {
  if (only.length && !only.includes(it.slug)) { list.push(...old.filter((x) => x.slug === it.slug)); continue; }
  const all = await q<Variant>(
    `select p.sku, p.name_ar, p.official_url, p.design_role, v.label, v.external_id, v.width_cm::float as w, v.depth_cm::float as d, v.height_cm::float as h
       from products p join product_variants v on v.product_id=p.id where p.slug=$1 and p.moderation_status='approved' and p.is_demo=false order by v.width_cm, v.height_cm`, [it.slug]);
  const variants = it.variants ? all.filter((v) => it.variants!.includes(v.external_id)) : all;
  if (!variants.length || (it.variants ? variants.length !== it.variants.length : all.length !== 1)) throw new Error(`${it.name}: name the exact variants (${all.map((v) => `${v.external_id} ${v.label}`).join(", ")})`);
  for (const v of variants) try {
    const wall = it.from === "outline" ? it.spec.wall?.depth : undefined;
    if (!v.w || !v.h) throw new Error("the catalog gives no size");
    const want: [number, number, number] = [v.w / 100, v.h / 100, (wall ?? v.d ?? v.w) / 100];
    const made = it.from === "mesh" ? await fromMesh(it, v, want) : await fromOutline(it, v, want);
    if (made.correction.some((f) => Math.abs(f - 1) > LIMITS.correction)) throw new Error(`photo and catalog size do not agree (${made.correction.map((f) => f.toFixed(2)).join(" ")})`);
    if (made.outline < LIMITS.outline) throw new Error(`the shape does not match the photo (${made.outline.toFixed(3)})`);
    const g = readGlb(made.glb), now = measureGlb(g), id = variants.length > 1 ? `${it.slug}-${v.external_id}` : it.slug;
    if (now.size.some((x, i) => Math.abs(x / want[i]! - 1) > LIMITS.size) || Math.abs(now.min[1]) > 1e-4 || made.glb.length > LIMITS.bytes || now.triangles > LIMITS.triangles) throw new Error(`export check failed (${now.size}, base ${now.min[1]}, ${made.glb.length} bytes, ${now.triangles} triangles)`);
    const size = `${v.w} x ${(want[2] * 100).toFixed(0)} x ${v.h} cm`, usdz = writeUsdz(g, { placement: it.placement, note: `${it.name}, ${v.label}, ${size} (w x d x h)` });
    writeFileSync(join(OUT, "models", `${id}.glb`), made.glb); writeFileSync(join(OUT, "models", `${id}.usdz`), usdz);
    const sha = createHash("sha256").update(made.glb).digest("hex"), before = old.find((x) => x.id === id || x.slug === id);
    list.push({
      id, slug: it.slug, sku: v.sku, name: it.name, name_ar: v.name_ar, role: v.design_role, variant: v.label, variant_id: v.external_id, url: v.official_url, photos: [made.photo],
      size_cm: { w: v.w, d: Math.round(want[2] * 1000) / 10, h: v.h }, depth_from: v.d ? "catalog" : wall ? "estimate" : "round shape",
      placement: it.placement, ar: it.placement !== "ceiling", model: `models/${id}.glb`, usdz: `models/${id}.usdz`, bytes: made.glb.length, usdz_bytes: usdz.length, triangles: now.triangles, sha256: sha,
      method: it.from, outline_match: Math.round(made.outline * 1000) / 1000, size_correction: made.correction.map((f) => Math.round(f * 1000) / 1000), limits: it.limits, status: "approved", version: before ? (before.sha256 === sha ? before.version ?? 1 : (before.version ?? 1) + 1) : 1,
    });
    console.log(`${id}: ${now.size.map((x) => (x * 100).toFixed(1)).join(" × ")} cm (w × h × d), outline ${made.outline.toFixed(3)}${made.camera ? ` (camera ${made.camera.tilt.toFixed(0)}° down, ${made.camera.distance.toFixed(1)} sizes away)` : ""}, proportion ${made.correction.map((f) => f.toFixed(2)).join(" ")}, ${now.triangles} triangles, GLB ${(made.glb.length / 1e6).toFixed(2)} MB, USDZ ${(usdz.length / 1e6).toFixed(2)} MB`);
  } catch (e) { failed.push(`${it.name} ${v.label}: ${(e as Error).message}`); console.log(`REFUSED ${failed[failed.length - 1]}`); }
}
await pool().end();
if (failed.length) { console.log("products.json was not changed: fix or remove the refused items."); process.exit(1); }
writeFileSync(file, JSON.stringify(list, null, 1) + "\n");

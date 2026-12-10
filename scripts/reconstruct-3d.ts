/**
 * Build the SFD 3-D asset library: reconstruct catalog products into textured meshes (local, free).
 *
 *   pnpm catalog:reconstruct-3d --product "Columnar Tables" [--variant "D 30cm"] [--product …] [--out dir] [--force]
 *   pnpm catalog:reconstruct-3d --role side_table --limit 5
 *
 * For each product: product understanding (semantics) → validated 2-D reference (authentic photo, segmented,
 * quality-gated, hidden parts completed) → TripoSR mesh → catalog-size normalisation → validation → 6 views.
 * Needs the local engine (pnpm ai:local). Writes a summary JSON (and copies of every artefact with --out).
 */
import "@/config/load-env";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "@/config/env";
import { getFile } from "@/lib/storage";
import { q, q1 } from "@/server/db";
import { dimsFor, getProductAsset } from "@/server/ai/product-assets";
import { engine3dStatus, getProductMesh } from "@/server/ai/mesh-assets";
import { closeRenderer } from "@/server/render3d/engine";
import { assetVariant, productSemantics } from "@/server/catalog/product-semantics";

const args = process.argv.slice(2);
const all = (k: string) => args.flatMap((a, i) => (a === `--${k}` ? [args[i + 1]!] : []));
const arg = (k: string) => all(k)[0];
const outDir = arg("out") ? resolve(arg("out")!) : null;
const force = args.includes("--force");

const st = await engine3dStatus();
if (!st.ok) {
  console.error(`3-D reconstruction unavailable: ${st.reason}`);
  process.exit(2);
}
type P = { id: string; name_en: string; sku: string | null; design_role: string | null; materials: string[]; width_cm: number | null; height_cm: number | null; depth_cm: number | null };
const cols = "id, name_en, sku, design_role, materials, width_cm::float, height_cm::float, depth_cm::float";
let products: { p: P; variantFrag: string | null }[] = [];
const names = all("product"), variants = all("variant");
if (names.length) {
  for (const [i, n] of names.entries()) {
    const p = await q1<P>(`select ${cols} from products where name_en=$1 limit 1`, [n]);
    if (!p) console.error(`! not in the catalog: ${n}`);
    else products.push({ p, variantFrag: variants[i] ?? null });
  }
} else {
  const role = arg("role");
  const rows = await q<P>(`select ${cols} from products where moderation_status='approved' ${role ? "and design_role=$1" : ""} order by name_en limit ${Number(arg("limit") ?? 5)}`, role ? [role] : []);
  products = rows.map((p) => ({ p, variantFrag: null }));
}

const summary: unknown[] = [];
for (const { p, variantFrag } of products) {
  const t = Date.now();
  const variant = await q1<{ id: string; label: string; sku: string | null; price_minor: number | null }>(
    "select id, label, sku, price_minor from product_variants where product_id=$1 and label ilike $2 order by position limit 1",
    [p.id, `%${variantFrag ?? ""}%`],
  );
  const sem = productSemantics({ name: p.name_en, categoryRole: p.design_role, variantLabel: variant?.label ?? null });
  if (!sem.placeable) {
    console.log(`- ${p.name_en}: skipped (${sem.conflicts.join("; ")})`);
    continue;
  }
  const dims = dimsFor(sem.role, variant?.label ?? null, p);
  const urls = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [p.id])).map((r) => r.url);
  const av = assetVariant(sem, p.name_en);
  const ref = await getProductAsset({ productId: p.id, role: sem.role, name: p.name_en, urls, dims, ...av, log: (m) => console.log("   ", m) });
  if (!ref.best || !ref.png) {
    console.log(`! ${p.name_en}: no validated product reference — not reconstructed (${ref.all.map((a) => a.qualityStatus ?? a.status).join(", ")})`);
    summary.push({ product: p.name_en, productId: p.id, status: "no_reference" });
    continue;
  }
  const isolatedPng = ref.best.cutoutPath ? await getFile(ref.best.cutoutPath) : null;
  const siblingLabels = (await q<{ label: string }>("select label from product_variants where product_id=$1", [p.id])).map((r) => r.label);
  const { mesh } = await getProductMesh({
    productId: p.id, variantKey: av.variantKey, variantLabel: variant?.label ?? null, siblingLabels, urls, name: p.name_en, role: sem.role, dims, refPng: ref.png, isolatedPng,
    sourceUrl: ref.best.sourceUrl, materials: p.materials, force, retry: process.argv.includes("--retry"), log: (m) => console.log("   ", m),
  });
  if (!mesh || !mesh.stats) {
    console.log(`! ${p.name_en}${variant ? ` [${variant.label}]` : ""}: ${mesh?.status ?? "failed"} — ${(mesh?.quality?.reasons ?? ["no attempt could run"]).join("; ")}`);
    summary.push({ product: p.name_en, productId: p.id, variant: variant?.label ?? null, status: mesh?.status ?? "failed", attempts: mesh?.attempts ?? [] });
    continue;
  }
  const s = mesh.stats;
  console.log(
    `${mesh.status === "ready" ? "✓" : mesh.status === "approximate" ? "≈" : "!"} ${p.name_en}${variant ? ` [${variant.label}]` : ""}: ${mesh.status} · ${s.vertices} v / ${s.faces} f · ` +
      `${s.size_cm.w}×${s.size_cm.d}×${s.size_cm.h} cm (catalog ${mesh.dimsCm.w ?? "?"}×${mesh.dimsCm.d ?? "?"}×${mesh.dimsCm.h ?? "?"}${mesh.dimsCm.approximate ? " typical" : ""}) · ` +
      `silhouette ${Math.round((mesh.quality?.silhouetteIoU ?? 0) * 100)}% · conf ${mesh.confidence} · ${Math.round((Date.now() - t) / 1000)} s`,
  );
  const entry = {
    product: p.name_en, productId: p.id, sku: variant?.sku ?? p.sku, variantId: variant?.id ?? null, variant: variant?.label ?? null, role: sem.role, function: sem.function, mount: sem.mount,
    semanticsConflicts: sem.conflicts, photo: { url: ref.best.sourceUrl, classification: ref.best.classification, quality: ref.best.qualityStatus, reconstruction2d: ref.best.reconstruction ?? null },
    mesh: { status: mesh.status, shapeClass: mesh.shapeClass, strategy: mesh.strategy, path: mesh.meshPath, views: mesh.viewsPath, stats: mesh.stats, quality: mesh.quality, dims: mesh.dimsCm, confidence: mesh.confidence, attempts: mesh.attempts },
  };
  summary.push(entry);
  if (outDir) {
    // several variants of one product in the same run: one folder per variant
    const multi = products.filter((x) => x.p.id === p.id).length > 1 && variant;
    const d = join(outDir, `${p.name_en}${multi ? `_${variant.label.replace(/^Size:\s*/, "")}` : ""}`.replace(/[^a-z0-9]+/gi, "_"));
    mkdirSync(d, { recursive: true });
    const S = (rel: string | null) => (rel ? resolve(env().STORAGE_DIR, rel) : null);
    const cp = (src: string | null, name: string) => src && copyFileSync(src, join(d, name));
    cp(S(mesh.meshPath), "mesh.glb");
    cp(S(mesh.viewsPath), "views.jpg");
    cp(S(mesh.texturePath), "texture.png");
    cp(S(mesh.inputPath), "model-input.png");
    cp(S(mesh.meshPath?.replace(/\.glb$/, "-front.png") ?? null), "mesh-front.png");
    cp(S(ref.best.cutoutPath), "isolated.png");
    cp(S(ref.best.completedPath ?? null), "completed.png");
    writeFileSync(join(d, "report.json"), JSON.stringify(entry, null, 1));
  }
}
if (outDir) writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 1));
await closeRenderer();
process.exit(0);

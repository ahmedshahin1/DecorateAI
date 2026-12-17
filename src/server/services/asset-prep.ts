/**
 * 3-D asset preparation for one catalog product (variant): the same steps the room renderer uses, run on demand from
 * the 3-D Assets page / the preparation queue (job kind "prepare_mesh") or `pnpm catalog:reconstruct-3d`.
 *
 *   product understanding → validated 2-D reference (authentic photo, segmented, quality-gated) → shape-aware
 *   reconstruction strategies (≤ 6 builds, ≤ 1 TripoSR) → repair → per-axis validation → 6 views → product_meshes.
 */
import { getFile } from "@/lib/storage";
import { q, q1 } from "@/server/db";
import { dimsFor, getProductAsset } from "@/server/ai/product-assets";
import { releaseModel } from "@/server/ai/vision-models";
import { getProductMesh, type ProductMesh } from "@/server/ai/mesh-assets";
import { QUALITY, qualityPreset } from "./app-settings";
import { assetVariant, productSemantics } from "@/server/catalog/product-semantics";

export type PrepResult = {
  productId: string; product: string; variantId: string | null; variant: string | null; role: string | null;
  status: ProductMesh["status"] | "skipped" | "no_reference" | "failed"; reason?: string; mesh?: ProductMesh | null;
  reference?: { url: string; classification: string; quality: string | null; cutoutPath: string | null; completedPath: string | null; maskPath?: string | null } | null;
  seconds: number; cached: boolean;
  /** Where the time went (s): validated 2-D reference, photo ranking for 3-D, builds + validation. */
  timings?: { reference: number; refs?: number; builds?: number };
};

type P = { id: string; name_en: string; sku: string | null; design_role: string | null; materials: string[]; width_cm: number | null; height_cm: number | null; depth_cm: number | null };

export async function prepareProductMesh(opts: { productId: string; variantId?: string | null; variantFrag?: string | null; force?: boolean; retry?: boolean; log?: (m: string) => void }): Promise<PrepResult> {
  const t = Date.now();
  const log = opts.log ?? (() => {});
  const p = await q1<P>("select id, name_en, sku, design_role, materials, width_cm::float, height_cm::float, depth_cm::float from products where id=$1", [opts.productId]);
  if (!p) throw new Error("product not found");
  const variant = opts.variantId
    ? await q1<{ id: string; label: string }>("select id, label from product_variants where id=$1 and product_id=$2", [opts.variantId, p.id])
    : await q1<{ id: string; label: string }>("select id, label from product_variants where product_id=$1 and label ilike $2 order by position limit 1", [p.id, `%${opts.variantFrag ?? ""}%`]);
  const base = { productId: p.id, product: p.name_en, variantId: variant?.id ?? null, variant: variant?.label ?? null };
  const sem = productSemantics({ name: p.name_en, categoryRole: p.design_role, variantLabel: variant?.label ?? null });
  if (!sem.placeable) return { ...base, role: sem.role ?? null, status: "skipped", reason: sem.conflicts.join("; ") || "not a placeable product", seconds: 0, cached: false };
  const dims = dimsFor(sem.role, variant?.label ?? null, p);
  const urls = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [p.id])).map((r) => r.url);
  const av = assetVariant(sem, p.name_en);
  const ref = await getProductAsset({ productId: p.id, role: sem.role, name: p.name_en, urls, dims, ...av, log });
  // The photo models are not needed while the engine builds the mesh: give their memory back first.
  await releaseModel("sam");
  await releaseModel("detector");
  const tRef = (Date.now() - t) / 1000;
  if (!ref.best || !ref.png) {
    return { ...base, role: sem.role, status: "no_reference", reason: `no validated product photo (${ref.all.map((a) => a.qualityStatus ?? a.status).join(", ") || "no photos"})`, seconds: (Date.now() - t) / 1000, cached: false };
  }
  const isolatedPng = ref.best.cutoutPath ? await getFile(ref.best.cutoutPath) : null;
  const siblingLabels = (await q<{ label: string }>("select label from product_variants where product_id=$1", [p.id])).map((r) => r.label);
  const before = await q1<{ n: number }>("select count(*)::int as n from product_meshes where product_id=$1", [p.id]);
  const { mesh } = await getProductMesh({
    productId: p.id, variantKey: av.variantKey, variantLabel: variant?.label ?? null, siblingLabels, urls, name: p.name_en, role: sem.role, dims, refPng: ref.png, isolatedPng,
    sourceUrl: ref.best.sourceUrl, materials: p.materials, force: opts.force, retry: opts.retry, log, maxBuilds: QUALITY[await qualityPreset()].maxBuilds,
  });
  const after = await q1<{ n: number }>("select count(*)::int as n from product_meshes where product_id=$1", [p.id]);
  const seconds = (Date.now() - t) / 1000;
  if (mesh?.meshPath) await q("update product_meshes set build_seconds=coalesce(build_seconds,$2) where product_id=$1 and mesh_path=$3", [p.id, seconds, mesh.meshPath]).catch(() => {});
  return {
    ...base, role: sem.role, status: mesh?.status ?? "failed", reason: mesh?.quality?.reasons?.join("; "), mesh,
    reference: { url: ref.best.sourceUrl, classification: ref.best.classification, quality: ref.best.qualityStatus ?? null, cutoutPath: ref.best.cutoutPath ?? null, completedPath: ref.best.completedPath ?? null },
    seconds, cached: !opts.force && (after?.n ?? 0) === (before?.n ?? 0) && seconds < 30,
    timings: { reference: Number(tRef.toFixed(1)), refs: mesh?.stats?.timings_s?.refs, builds: mesh?.stats?.timings_s?.builds },
  };
}

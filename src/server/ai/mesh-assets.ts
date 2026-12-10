/**
 * SFD 3-D ASSET LIBRARY
 * =====================
 * One textured 3-D mesh per product variant reference, reconstructed ONCE from the product's validated cut-out
 * (`product-assets.ts`: authentic merchant photo → segmented, quality-gated, hidden parts completed) and reused by
 * every room render.
 *
 *   cut-out PNG ──► local engine POST /reconstruct3d (TripoSR, MIT: image → triplane → marching cubes → UV + baked
 *                   texture) ──► GLB in metres, +Y up, front +Z, ground origin at the centre of the base, uniformly
 *                   scaled to the catalog size
 *               ──► validation: front view rendered from the mesh vs the photo silhouette (IoU), proportions vs the
 *                   catalog W/H/D, colour ──► status ready | needs_review
 *               ──► 6-view contact sheet (front, ¾, right, rear, left, elevated) rendered from the same mesh
 *
 * Re-processed only when the reference cut-out (hash), or MESH_PIPELINE_VERSION, changes. The unseen sides of a
 * product are inferred by the model from one photo: stored as estimated geometry, never as manufacturer data.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { env } from "@/config/env";
import { safeFetch } from "@/lib/safe-fetch";
import { getFile } from "@/lib/storage";
import { q, q1 } from "@/server/db";
import type { Dims } from "@/server/catalog/product-dims";
import { render3d, renderProductViews } from "@/server/render3d/engine";
import { postJson } from "./local-engine";

export const MESH_PIPELINE_VERSION = 5;

export type MeshStatus = "ready" | "needs_review" | "failed";
export type ProductMesh = {
  productId: string;
  variantKey: string;
  sourceUrl: string;
  sourceHash: string;
  status: MeshStatus;
  meshPath: string | null;
  texturePath: string | null;
  inputPath: string | null;
  viewsPath: string | null;
  dimsCm: { w: number | null; h: number | null; d: number | null; approximate: boolean };
  stats: MeshStats | null;
  quality: MeshQuality | null;
  method: string;
  confidence: number;
};
export type MeshStats = {
  vertices: number;
  faces: number;
  size_cm: { w: number; h: number; d: number };
  catalog_cm: { w?: number | null; h?: number | null; d?: number | null };
  scaled_by: string;
  deviation_pct: { w?: number; h?: number; d?: number };
  texture: string;
  timings_s: Record<string, number>;
  device: string;
  method: string;
  material: { roughness: number; metalness: number };
  watertight?: boolean;
  symmetry?: { ok: boolean; centred_rows: number; solid_rows: number; mirror_iou: number; reason: string | null };
  source_image?: "primary" | "fallback";
  footprint_fill?: number;
  mask_gap?: number;
  base_tilt_corrected_deg?: number;
};
export type MeshQuality = { silhouetteIoU: number; colourDelta: number; reasons: string[]; estimated: string };

/** Pieces whose catalog width is their main size (wide, low); the rest are fitted by height. */
const FIT_WIDTH = new Set(["coffee_table", "dining_table", "console", "counter", "bench", "rug"]);
/** Usually round in plan: an unknown depth equals the width (diameter). */
const ROUND = new Set(["side_table", "planter", "floor_lamp", "table_lamp", "pendant_light", "lighting", "decor", "fountain"]);
const MATERIAL: Record<string, { roughness: number; metalness: number }> = {
  default: { roughness: 0.75, metalness: 0 },
  metal: { roughness: 0.35, metalness: 0.8 },
  glass: { roughness: 0.1, metalness: 0 },
};

const host = () => new URL(env().LOCAL_AI_URL).hostname;

export async function engine3dStatus(): Promise<{ ok: boolean; device: string | null; reason?: string }> {
  try {
    const r = await safeFetch(`${env().LOCAL_AI_URL}/health`, { allowHttpHosts: [host()], timeoutMs: 2500 });
    if (!r.ok) return { ok: false, device: null, reason: `engine HTTP ${r.status}` };
    const j = (await r.json()) as { device?: string; reconstruct3d?: boolean };
    if (!j.reconstruct3d) return { ok: false, device: j.device ?? null, reason: "local engine has no 3-D reconstruction (update and run pnpm ai:setup, then pnpm ai:local)" };
    return { ok: true, device: j.device ?? null };
  } catch {
    return { ok: false, device: null, reason: "local engine not running (start it with: pnpm ai:local)" };
  }
}

type Row = {
  product_id: string; variant_key: string; source_url: string; source_hash: string; status: MeshStatus; mesh_path: string | null; texture_path: string | null;
  input_path: string | null; views_path: string | null; dims_cm: ProductMesh["dimsCm"]; stats: MeshStats | null; quality: MeshQuality | null; method: string; confidence: number;
};
const fromRow = (r: Row): ProductMesh => ({
  productId: r.product_id, variantKey: r.variant_key, sourceUrl: r.source_url, sourceHash: r.source_hash, status: r.status, meshPath: r.mesh_path, texturePath: r.texture_path,
  inputPath: r.input_path, viewsPath: r.views_path, dimsCm: r.dims_cm, stats: r.stats, quality: r.quality, method: r.method, confidence: Number(r.confidence),
});

/**
 * Product understanding → shape prior. A product the catalog describes as round (or a lamp, which nearly always has a
 * round body) may be rebuilt as a surface of revolution from its silhouette — the engine still checks the photo's
 * symmetry and falls back to image-to-3D when it isn't symmetric. Square/rectangular names never are.
 */
export function roundHint(role: string, name: string): boolean {
  if (/square|rect|cube|box|geometr|block|slab|panel|frame|shelf|cabinet/i.test(name)) return false;
  if (/round|globe|sphere|cone|conic|column|cylind|drum|dome|ball|torch|vase|circular|barrel|disc|disk|orb|pillar/i.test(name)) return true;
  return ["floor_lamp", "table_lamp", "pendant_light"].includes(role);
}

/** Catalog size used to normalise the mesh (cm). Unknown depth of a round piece = its width (diameter). */
export function meshDims(role: string, dims: Dims): ProductMesh["dimsCm"] {
  const w = dims.widthCm ?? null, h = dims.heightCm ?? null;
  const d = dims.depthCm ?? (ROUND.has(role) ? w : null);
  return { w, h, d, approximate: !!dims.approximate };
}

/** Front-view silhouette IoU (mesh render vs photo cut-out), both cropped to their box and resized to 128². */
async function silhouetteIoU(glb: Buffer, refPng: Buffer): Promise<{ iou: number; colourDelta: number; front: Buffer }> {
  const r = await render3d({
    width: 384, height: 384, camera: { kind: "orbit", azimuthDeg: 0, elevationDeg: 0, fovDeg: 20 },
    lights: { keyDir: [0.2, 0.6, 1], keyIntensity: 1.2, hemiIntensity: 1.1, topIntensity: 0 }, instances: [{ id: "p", mesh: "p", position: [0, 0, 0] }], meshes: { p: glb },
  });
  const norm = async (png: Buffer) => {
    const trimmed = await sharp(png).ensureAlpha().trim({ threshold: 1 }).toBuffer().catch(() => png);
    const { data } = await sharp(trimmed).ensureAlpha().resize(128, 128, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
    return data;
  };
  const a = await norm(r.image), b = await norm(refPng);
  let inter = 0, uni = 0, n = 0;
  const ca: [number, number, number] = [0, 0, 0], cb: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 128 * 128; i++) {
    const x = a[i * 4 + 3]! > 128, y = b[i * 4 + 3]! > 128;
    if (x && y) {
      inter++;
      n++;
      for (let c = 0; c < 3; c++) {
        ca[c as 0] += a[i * 4 + c]!;
        cb[c as 0] += b[i * 4 + c]!;
      }
    }
    if (x || y) uni++;
  }
  const colourDelta = n ? Math.sqrt([0, 1, 2].reduce((s, c) => s + ((ca[c]! - cb[c]!) / n) ** 2, 0)) : 255;
  return { iou: uni ? inter / uni : 0, colourDelta, front: r.image };
}

/**
 * Returns the product's validated 3-D mesh, reconstructing it on first use (≈40 s on a 4-core CPU, seconds on a GPU).
 * `refPng` is the validated cut-out from the 2-D asset library (`getProductAsset`).
 */
export async function getProductMesh(input: {
  productId: string;
  variantKey?: string;
  name: string;
  role: string;
  dims: Dims;
  refPng: Buffer;
  /** The authentic cut-out before any generative completion. A round product is rebuilt from it (its hidden side
   *  follows from symmetry); `refPng` (possibly completed) feeds the image-to-3D model otherwise. */
  isolatedPng?: Buffer | null;
  sourceUrl: string;
  materials?: string[];
  force?: boolean;
  log?: (m: string) => void;
}): Promise<{ mesh: ProductMesh | null; glb: Buffer | null }> {
  const vk = input.variantKey ?? "";
  const hash = createHash("sha1").update(input.refPng).update(input.isolatedPng ?? "").digest("hex");
  const existing = await q1<Row>("select * from product_meshes where product_id=$1 and variant_key=$2 and pipeline_version=$3", [input.productId, vk, MESH_PIPELINE_VERSION]);
  if (existing && existing.source_hash === hash && !input.force) {
    const m = fromRow(existing);
    return { mesh: m, glb: m.status === "ready" && m.meshPath ? await getFile(m.meshPath) : null };
  }
  const dims = meshDims(input.role, input.dims);
  // Catalog material tags are often a list for the whole range (e.g. marble, wood, brass): a metal finish only when
  // every tag is a metal.
  const mats = input.materials ?? [];
  const matKey = mats.length && mats.every((m) => /metal|brass|steel|iron|gold|copper|alumin/i.test(m)) ? "metal" : mats.length && mats.every((m) => /glass/i.test(m)) ? "glass" : "default";
  const round = roundHint(input.role, input.name);
  const primary = round && input.isolatedPng ? input.isolatedPng : input.refPng;
  input.log?.(`${input.name}: reconstructing 3-D mesh${round ? " (round product: surface of revolution if the silhouette is symmetric)" : " (TripoSR)"}…`);
  const body = JSON.stringify({
    image_b64: primary.toString("base64"),
    ...(primary !== input.refPng ? { fallback_image_b64: input.refPng.toString("base64") } : {}),
    dims_cm: { w: dims.w, h: dims.h, d: dims.d },
    fit: FIT_WIDTH.has(input.role) ? "width" : "height",
    method: "auto",
    round_hint: round,
    mc_resolution: 192,
    texture_size: 1024,
    ...MATERIAL[matKey],
  });
  const res = await postJson(`${env().LOCAL_AI_URL}/reconstruct3d`, body, env().LOCAL_AI_REFINE_TIMEOUT_MS);
  if (res.status !== 200) throw new Error(`3-D reconstruction failed (engine HTTP ${res.status}: ${res.body.toString().slice(0, 120)})`);
  const j = JSON.parse(res.body.toString()) as { glb_b64: string; input_b64: string; texture_b64: string; stats: MeshStats };
  const glb = Buffer.from(j.glb_b64, "base64");

  // Validation against the product photo and the catalog.
  const used = j.stats.source_image === "fallback" ? input.refPng : primary;
  const sil = await silhouetteIoU(glb, used);
  const reasons: string[] = [];
  if (sil.iou < 0.7) reasons.push(`front view of the mesh matches the product photo only ${Math.round(sil.iou * 100)}%`);
  const dev = j.stats.deviation_pct ?? {};
  // Depth is the axis a single photo does not show: a large miss either way means the inferred shape is wrong.
  if (dims.d && !dims.approximate && input.dims.depthCm && Math.abs(dev.d ?? 0) > 40)
    reasons.push(`reconstructed depth ${j.stats.size_cm.d} cm vs catalog ${dims.d} cm (${(dev.d ?? 0) > 0 ? "+" : ""}${dev.d}%)`);
  // Open shell (the back never built): the top-down footprint does not close.
  if (j.stats.footprint_fill !== undefined && j.stats.footprint_fill < 0.85)
    reasons.push(`open shell — the back of the product was not reconstructed (closed footprint ${Math.round(j.stats.footprint_fill * 100)}%)`);
  // A horizontal gap in the cut-out means segmentation lost part of the product (a white base on a white wall):
  // the mesh would be in two pieces with nothing joining them.
  if ((j.stats.mask_gap ?? 0) > 0.01)
    reasons.push(`the product cut-out is missing part of the product (${Math.round((j.stats.mask_gap ?? 0) * 100)}% of its height is empty), so the 3-D model would be broken in two`);
  // Wall pieces are flat.
  if (["wall_art", "mirror"].includes(input.role) && j.stats.size_cm.d > Math.max(20, 0.35 * j.stats.size_cm.w))
    reasons.push(`a wall piece reconstructed ${j.stats.size_cm.d} cm deep (flat product expected)`);
  const other = j.stats.scaled_by.includes("height") ? dev.w : dev.h;
  if (other !== undefined && Math.abs(other) > 40 && !dims.approximate) reasons.push(`proportions differ from the catalog size (${other > 0 ? "+" : ""}${other}%)`);
  // A piece that is round in plan cannot be twice as deep as it is wide (or half): a sign of an inferred-depth error.
  const ratio = j.stats.size_cm.d / Math.max(1, j.stats.size_cm.w);
  if (ROUND.has(input.role) && !input.dims.depthCm && (ratio > 1.6 || ratio < 0.6))
    reasons.push(`depth/width ${ratio.toFixed(2)} is implausible for a round piece (inferred depth unreliable)`);
  const confidence = Number((sil.iou * (reasons.length ? 0.6 : 1) * (dims.approximate ? 0.85 : 1)).toFixed(2));
  const status: MeshStatus = reasons.length ? "needs_review" : "ready";

  // Files: mesh, texture, model input, 6-view contact sheet.
  const dir = join("product-meshes", input.productId).replace(/\\/g, "/");
  mkdirSync(resolve(env().STORAGE_DIR, dir), { recursive: true });
  const base = `${dir}/${hash.slice(0, 12)}${vk ? "-" + vk.replace(/[^a-z0-9]+/gi, "_") : ""}-v${MESH_PIPELINE_VERSION}`;
  const views = await renderProductViews(glb, 320);
  const tiles = await Promise.all(views.map((v) => sharp(v.png).flatten({ background: "#f3f0ea" }).jpeg().toBuffer()));
  const sheet = await sharp({ create: { width: 960, height: 640, channels: 3, background: "#ffffff" } })
    .composite(tiles.map((b, i) => ({ input: b, left: (i % 3) * 320, top: Math.floor(i / 3) * 320 })))
    .jpeg({ quality: 86 })
    .toBuffer();
  await writeFile(resolve(env().STORAGE_DIR, `${base}.glb`), glb);
  await writeFile(resolve(env().STORAGE_DIR, `${base}-texture.png`), Buffer.from(j.texture_b64, "base64"));
  await writeFile(resolve(env().STORAGE_DIR, `${base}-input.png`), Buffer.from(j.input_b64, "base64"));
  await writeFile(resolve(env().STORAGE_DIR, `${base}-views.jpg`), sheet);
  await writeFile(resolve(env().STORAGE_DIR, `${base}-front.png`), sil.front);
  const quality: MeshQuality = {
    silhouetteIoU: Number(sil.iou.toFixed(3)),
    colourDelta: Number(sil.colourDelta.toFixed(1)),
    reasons,
    estimated: "sides and back not visible in the photo are inferred by the reconstruction model (estimated geometry)",
  };
  await q(
    `insert into product_meshes(product_id, variant_key, pipeline_version, source_url, source_hash, status, mesh_path, texture_path, input_path, views_path, dims_cm, stats, quality, method, confidence)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     on conflict (product_id, variant_key, pipeline_version) do update set source_url=excluded.source_url, source_hash=excluded.source_hash, status=excluded.status,
       mesh_path=excluded.mesh_path, texture_path=excluded.texture_path, input_path=excluded.input_path, views_path=excluded.views_path, dims_cm=excluded.dims_cm,
       stats=excluded.stats, quality=excluded.quality, method=excluded.method, confidence=excluded.confidence, processed_at=now()`,
    [input.productId, vk, MESH_PIPELINE_VERSION, input.sourceUrl, hash, status, `${base}.glb`, `${base}-texture.png`, `${base}-input.png`, `${base}-views.jpg`, JSON.stringify(dims), JSON.stringify(j.stats), JSON.stringify(quality), j.stats.method, confidence],
  );
  input.log?.(`${input.name}: mesh ${status} — ${j.stats.vertices} vertices, ${j.stats.faces} faces, ${j.stats.size_cm.w}×${j.stats.size_cm.d}×${j.stats.size_cm.h} cm, silhouette ${Math.round(sil.iou * 100)}%${reasons.length ? " — " + reasons.join("; ") : ""}`);
  const mesh = fromRow({
    product_id: input.productId, variant_key: vk, source_url: input.sourceUrl, source_hash: hash, status, mesh_path: `${base}.glb`, texture_path: `${base}-texture.png`,
    input_path: `${base}-input.png`, views_path: `${base}-views.jpg`, dims_cm: dims, stats: j.stats, quality, method: j.stats.method, confidence,
  });
  return { mesh, glb: status === "ready" ? glb : null };
}

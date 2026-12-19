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
import { checkDims, planStrategies, shapeClass, TOLERANCE, type Candidate, type Probe, type ShapeClass } from "./mesh-strategy";
import { getReconstructionRefs, type RefCandidate } from "./product-assets";
import { releaseEdgeModel } from "./cutout";
import { releaseModel } from "./vision-models";

export const MESH_PIPELINE_VERSION = 7;

/** Reconstruction states. Transient: pending → processing → reconstructing → repairing → validating. Final: ready
 *  (validated), approximate (validated, but part of the geometry is assumed — stated), needs_review (every bounded
 *  attempt failed validation: never rendered), failed (no attempt could run). */
export type MeshStatus = "pending" | "processing" | "reconstructing" | "repairing" | "validating" | "ready" | "approximate" | "needs_review" | "failed";
export const RENDERABLE: ReadonlySet<MeshStatus> = new Set(["ready", "approximate"]);
const FINAL: ReadonlySet<MeshStatus> = new Set(["ready", "approximate", "needs_review", "failed"]);
export type MeshAttempt = {
  photo: string; strategy: string; params: Record<string, unknown>; shapeClass: string; status: MeshStatus; reasons: string[];
  silhouetteIoU?: number; dimensionErrors?: Record<string, unknown>; seconds: number; photoRank: number; why: string;
};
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
  shapeClass?: string | null;
  strategy?: string | null;
  attempts?: MeshAttempt[];
  variantLabel?: string | null;
  /** The user's decision on the 3-D Assets page: a rejected model is never rendered until it is rebuilt. */
  reviewDecision?: "approved" | "rejected" | null;
};
/** May this model be placed in a room render? Validated (ready / approximate) and not rejected by the user. */
export const isRenderable = (m: Pick<ProductMesh, "status" | "reviewDecision"> | null | undefined): boolean => !!m && RENDERABLE.has(m.status) && m.reviewDecision !== "rejected";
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
  view?: { azimuth: number; elevation: number };
  extended_cm?: number;
  dimension_errors?: Record<string, unknown>;
  assumed?: string[];
  notes?: string[];
  repair?: Record<string, unknown>;
  strategy?: string;
  materials?: { name: string; roughness: number; metalness: number }[];
};
export type MeshQuality = { silhouetteIoU: number; colourDelta: number; reasons: string[]; estimated: string };

/** Pieces whose catalog width is their main size (wide, low); the rest are fitted by height. */
const FIT_WIDTH = new Set(["coffee_table", "dining_table", "console", "counter", "bench", "rug"]);
/** Scale reference for image-to-3D. Wide, low pieces (W ≥ 1.5 H: basins, vessel sinks) are photographed from
 *  above, which shortens their apparent height but never their width — the width is the reliable measure. */
export const fitBy = (role: string, dims: { w: number | null; h: number | null }): "width" | "height" =>
  FIT_WIDTH.has(role) || (!!dims.w && !!dims.h && dims.w >= 1.5 * dims.h) ? "width" : "height";
/** Usually round in plan: an unknown depth equals the width (diameter). */
const ROUND = new Set(["side_table", "planter", "floor_lamp", "table_lamp", "pendant_light", "lighting", "decor", "fountain"]);
const MATERIAL: Record<string, { roughness: number; metalness: number }> = {
  default: { roughness: 0.75, metalness: 0 },
  metal: { roughness: 0.35, metalness: 0.8 },
  glass: { roughness: 0.1, metalness: 0 },
};

const host = () => new URL(env().LOCAL_AI_URL).hostname;

export type EngineCode = "ok" | "not_running" | "outdated" | "unhealthy";
/** The engine's own /health answer decides readiness — a running Python process alone does not. */
export async function engine3dStatus(): Promise<{ ok: boolean; device: string | null; reason?: string; code: EngineCode; url: string }> {
  const url = env().LOCAL_AI_URL;
  try {
    const r = await safeFetch(`${url}/health`, { allowHttpHosts: [host()], timeoutMs: 2500 });
    if (!r.ok) return { ok: false, device: null, reason: `the local AI engine answered HTTP ${r.status} to its health check`, code: "unhealthy", url };
    const j = (await r.json()) as { device?: string; reconstruct3d?: boolean; mesh_strategies?: boolean };
    if (!j.reconstruct3d) return { ok: false, device: j.device ?? null, reason: "the local AI engine is an older version without 3-D reconstruction — repair it", code: "outdated", url };
    return { ok: true, device: j.device ?? null, code: "ok", url };
  } catch {
    return { ok: false, device: null, reason: "the local AI engine is not running", code: "not_running", url };
  }
}

type Row = {
  product_id: string; variant_key: string; source_url: string; source_hash: string; status: MeshStatus; mesh_path: string | null; texture_path: string | null;
  input_path: string | null; views_path: string | null; dims_cm: ProductMesh["dimsCm"]; stats: MeshStats | null; quality: MeshQuality | null; method: string; confidence: number;
  shape_class?: string | null; strategy?: string | null; attempts?: MeshAttempt[] | null; variant_label?: string | null;
  review_decision?: "approved" | "rejected" | null;
};
const fromRow = (r: Row): ProductMesh => ({
  productId: r.product_id, variantKey: r.variant_key, sourceUrl: r.source_url, sourceHash: r.source_hash, status: r.status, meshPath: r.mesh_path, texturePath: r.texture_path,
  inputPath: r.input_path, viewsPath: r.views_path, dimsCm: r.dims_cm, stats: r.stats, quality: r.quality, method: r.method, confidence: Number(r.confidence),
  shapeClass: r.shape_class ?? null, strategy: r.strategy ?? null, attempts: r.attempts ?? [], variantLabel: r.variant_label ?? null, reviewDecision: r.review_decision ?? null,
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

/** Overlap of two cut-outs' masks, each trimmed to its box and resized to 128² (position and scale ignored). */
export async function maskIoU(a: Buffer, b: Buffer): Promise<number> {
  const N = 128;
  const m = async (png: Buffer) => (await sharp(png).ensureAlpha().extractChannel(3).trim({ threshold: 1 }).resize(N, N, { fit: "fill" }).raw().toBuffer());
  const [x, y] = await Promise.all([m(a), m(b)]);
  let inter = 0, uni = 0;
  for (let i = 0; i < N * N; i++) {
    const p = x[i]! > 127, q = y[i]! > 127;
    if (p && q) inter++;
    if (p || q) uni++;
  }
  return uni ? inter / uni : 0;
}

/**
 * After a pipeline update, a mesh that passed validation in an earlier version (ready / approximate, not rejected by
 * the user) is reused instead of rebuilt — if it was built from a photo the product still has and for the same
 * catalog size. It is copied into the current version (same files) with a note; needs_review / failed rows are not
 * carried over, so those products are reconstructed with the new pipeline.
 */
async function carryOver(input: { productId: string; log?: (m: string) => void; name: string }, cutouts: { url: string; png: Buffer }[], vk: string, dims: ProductMesh["dimsCm"]) {
  const old = await q1<Row & { id: string; pipeline_version: number; dims_cm: { w: number | null; h: number | null; d: number | null } | null }>(
    `select * from product_meshes where product_id=$1 and variant_key=$2 and pipeline_version < $3 and status in ('ready','approximate')
        and mesh_path is not null and (review_decision is null or review_decision <> 'rejected')
      order by pipeline_version desc limit 1`,
    [input.productId, vk, MESH_PIPELINE_VERSION],
  );
  if (!old?.mesh_path) return null;
  // The photo must still be one of today's reconstruction references, and the cut-out the old mesh was built from must
  // match today's cut-out of that photo: a mesh built from a wrong cut-out (backdrop, neighbour) is not carried over.
  const now = cutouts.find((c) => c.url === old.source_url);
  if (!now || !old.input_path) return null;
  const oldInput = await getFile(old.input_path).catch(() => null);
  if (!oldInput || (await maskIoU(oldInput, now.png)) < 0.9) return null;
  const same = (a: number | null | undefined, b: number | null | undefined) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= 0.5);
  if (!old.dims_cm || !same(old.dims_cm.w, dims.w) || !same(old.dims_cm.h, dims.h) || !same(old.dims_cm.d, dims.d)) return null;
  const glb = await getFile(old.mesh_path).catch(() => null);
  if (!glb) return null;
  const note = `${old.status} — validated with pipeline v${old.pipeline_version}, reused (same photo and cut-out, same catalog size)`;
  await q(
    `insert into product_meshes(product_id, variant_key, pipeline_version, source_url, source_hash, status, mesh_path, texture_path, input_path, views_path, dims_cm, stats, quality,
        method, confidence, variant_label, shape_class, strategy, attempts, stage_message, review_decision, review_note, reviewed_at, build_seconds)
     select product_id, variant_key, $2, source_url, source_hash, status, mesh_path, texture_path, input_path, views_path, dims_cm, stats, quality,
        method, confidence, variant_label, shape_class, strategy, attempts, $3, review_decision, review_note, reviewed_at, build_seconds
       from product_meshes where id=$1
     on conflict (product_id, variant_key, pipeline_version) do update set source_url=excluded.source_url, source_hash=excluded.source_hash,
        status=excluded.status, mesh_path=excluded.mesh_path, texture_path=excluded.texture_path, input_path=excluded.input_path,
        views_path=excluded.views_path, dims_cm=excluded.dims_cm, stats=excluded.stats, quality=excluded.quality, method=excluded.method,
        confidence=excluded.confidence, variant_label=excluded.variant_label, shape_class=excluded.shape_class, strategy=excluded.strategy,
        attempts=excluded.attempts, stage_message=excluded.stage_message, review_decision=excluded.review_decision,
        review_note=excluded.review_note, reviewed_at=excluded.reviewed_at, build_seconds=excluded.build_seconds, processed_at=now()`,
    [old.id, MESH_PIPELINE_VERSION, note],
  );
  const row = await q1<Row>("select * from product_meshes where product_id=$1 and variant_key=$2 and pipeline_version=$3", [input.productId, vk, MESH_PIPELINE_VERSION]);
  if (!row) return null;
  input.log?.(`${input.name}: ${note}`);
  return { mesh: fromRow(row), glb };
}

/**
 * Removes detached specks from a cut-out (pieces under 1 % of the mask, e.g. what is left of a faucet or a stem next
 * to the product) and trims it to what remains. Larger separate parts are kept — they may belong to the product.
 */
export async function dropSpecks(png: Buffer): Promise<{ png: Buffer; removed: number }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, n = W * H;
  const lab = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    if (lab[i] !== -1 || data[i * 4 + 3]! <= 127) continue;
    const id = sizes.length;
    let sz = 0;
    lab[i] = id;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      sz++;
      const x = p % W, y = (p - x) / W;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if ((dx || dy) && xx >= 0 && yy >= 0 && xx < W && yy < H) {
            const q = yy * W + xx;
            if (lab[q] === -1 && data[q * 4 + 3]! > 127) {
              lab[q] = id;
              stack.push(q);
            }
          }
        }
    }
    sizes.push(sz);
  }
  const total = sizes.reduce((a, b) => a + b, 0);
  const drop = new Set(sizes.flatMap((sz, id) => (sz < 0.01 * total ? [id] : [])));
  if (!drop.size || drop.size === sizes.length) return { png, removed: 0 };
  const out = Buffer.from(data);
  for (let i = 0; i < n; i++) if (lab[i]! >= 0 && drop.has(lab[i]!)) out[i * 4 + 3] = 0;
  // faint pixels (alpha ≤ 127) next to removed specks would survive the trim: clear every pixel outside kept parts' box
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let i = 0; i < n; i++)
    if (lab[i]! >= 0 && !drop.has(lab[i]!)) {
      const x = i % W, y = (i - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  const cropped = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }).png().toBuffer();
  return { png: cropped, removed: drop.size };
}

/** Catalog size used to normalise the mesh (cm). Unknown depth of a round piece = its width (diameter). */
export function meshDims(role: string, dims: Dims): ProductMesh["dimsCm"] {
  const w = dims.widthCm ?? null, h = dims.heightCm ?? null;
  const d = dims.depthCm ?? (ROUND.has(role) ? w : null);
  return { w, h, d, approximate: !!dims.approximate };
}

/** Silhouette IoU (mesh render vs photo cut-out) from the camera the builder reports (front, or the photo's own
 *  three-quarter / elevated view), both cropped to their box and resized to 128².
 *  `fillSpans` (round / box pieces): neighbours in front of the product leave holes and notches in its cut-out; each
 *  row of the cut-out is compared as the span between its outer edges, so an occluder is not counted as a shape
 *  error. `cropBottomFrac`: the part of the mesh extended below what the photo shows (assumed, reported) is left out
 *  of the comparison. */
export async function silhouetteIoU(
  glb: Buffer, refPng: Buffer, view: { azimuth: number; elevation: number } = { azimuth: 0, elevation: 0 }, opts: { fillSpans?: boolean; cropBottomFrac?: number } = {},
): Promise<{ iou: number; colourDelta: number; front: Buffer; filledShare: number }> {
  const r = await render3d({
    width: 384, height: 384, camera: { kind: "orbit", azimuthDeg: view.azimuth, elevationDeg: view.elevation, fovDeg: 20 },
    lights: { keyDir: [0.2, 0.6, 1], keyIntensity: 1.2, keyColor: "#ffffff", sky: "#ffffff", ground: "#9a9a9a", hemiIntensity: 1.1, topIntensity: 0 }, instances: [{ id: "p", mesh: "p", position: [0, 0, 0] }], meshes: { p: glb },
  });
  const N = 128;
  const norm = async (png: Buffer, cropBottom = 0) => {
    let trimmed = await sharp(png).ensureAlpha().trim({ threshold: 1 }).toBuffer().catch(() => png);
    if (cropBottom > 0.01) {
      const m = await sharp(trimmed).metadata();
      trimmed = await sharp(trimmed).extract({ left: 0, top: 0, width: m.width!, height: Math.max(1, Math.round(m.height! * (1 - cropBottom))) }).toBuffer();
    }
    const { data } = await sharp(trimmed).ensureAlpha().resize(N, N, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
    return data;
  };
  const a = await norm(r.image, opts.cropBottomFrac ?? 0), b = await norm(refPng);
  const inA = (i: number) => a[i * 4 + 3]! > 128;
  const realB = (i: number) => b[i * 4 + 3]! > 128;
  const inB = new Uint8Array(N * N);
  let filled = 0, real = 0;
  for (let y = 0; y < N; y++) {
    let x0 = -1, x1 = -1;
    for (let x = 0; x < N; x++) {
      if (!realB(y * N + x)) continue;
      if (x0 < 0) x0 = x;
      x1 = x;
    }
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      inB[i] = realB(i) ? 1 : opts.fillSpans && x0 >= 0 && x >= x0 && x <= x1 ? 2 : 0;
      if (inB[i] === 1) real++;
      if (inB[i] === 2) filled++;
    }
  }
  let inter = 0, uni = 0, n = 0;
  const ca: [number, number, number] = [0, 0, 0], cb: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < N * N; i++) {
    const x = inA(i), y = inB[i]! > 0;
    if (x && y) {
      inter++;
      if (inB[i] === 1) {
        n++;
        for (let c = 0; c < 3; c++) {
          ca[c as 0] += a[i * 4 + c]!;
          cb[c as 0] += b[i * 4 + c]!;
        }
      }
    }
    if (x || y) uni++;
  }
  const colourDelta = n ? Math.sqrt([0, 1, 2].reduce((s, c) => s + ((ca[c]! - cb[c]!) / n) ** 2, 0)) : 255;
  return { iou: uni ? inter / uni : 0, colourDelta, front: r.image, filledShare: real ? filled / (real + filled) : 0 };
}

type Built = { glb: Buffer; stats: MeshStats; texture: Buffer; input: Buffer };

async function engineCall(path: string, body: unknown): Promise<unknown> {
  const res = await postJson(`${env().LOCAL_AI_URL}${path}`, JSON.stringify(body), env().LOCAL_AI_REFINE_TIMEOUT_MS);
  if (res.status !== 200) throw new Error(`engine HTTP ${res.status}: ${res.body.toString().slice(0, 160)}`);
  return JSON.parse(res.body.toString());
}

async function build(c: Candidate, png: Buffer, dims: ProductMesh["dimsCm"], mat: { roughness: number; metalness: number }, role: string): Promise<Built> {
  const j = (c.strategy === "triposr"
    ? await engineCall("/reconstruct3d", { image_b64: png.toString("base64"), dims_cm: { w: dims.w, h: dims.h, d: dims.d }, fit: fitBy(role, dims), method: "triposr", mc_resolution: 192, texture_size: 1024, ...mat })
    : await engineCall("/mesh3d/build", { image_b64: png.toString("base64"), strategy: c.strategy, dims_cm: { w: dims.w, h: dims.h, d: dims.d }, params: c.params, ...mat })) as { glb_b64: string; input_b64: string; texture_b64: string; stats: MeshStats };
  return { glb: Buffer.from(j.glb_b64, "base64"), stats: j.stats, texture: Buffer.from(j.texture_b64, "base64"), input: Buffer.from(j.input_b64, "base64") };
}

/** Validation of one built candidate: identity (silhouette from the builder's view), verified dimensions per axis
 *  with the shape class's tolerance, topology (gaps, open shells), wall flatness, round-plan plausibility. */
async function validate(b: Built, refPng: Buffer, cls: ShapeClass, c: Candidate, input: { role: string; dims: Dims; variantLabel?: string | null }, dims: ProductMesh["dimsCm"]) {
  // Size tolerance belongs to the product's shape class, whatever the method; image-to-3D gets its own silhouette bar.
  const tol = { ...TOLERANCE[cls], iou: c.strategy === "triposr" ? Math.min(TOLERANCE[cls].iou, TOLERANCE.organic.iou) : TOLERANCE[cls].iou };
  const ext = b.stats.extended_cm ?? 0;
  const sil = await silhouetteIoU(b.glb, refPng, b.stats.view ?? { azimuth: 0, elevation: 0 }, {
    fillSpans: cls === "round" || cls === "box", cropBottomFrac: ext > 0 ? ext / Math.max(1, b.stats.size_cm.h) : 0,
  });
  const reasons: string[] = [];
  if (sil.iou < tol.iou) reasons.push(`silhouette matches the product photo only ${Math.round(sil.iou * 100)}% (needs ≥ ${Math.round(tol.iou * 100)}%)`);
  if (sil.filledShare > 0.25) reasons.push(`over a quarter of the product is hidden in this photo (${Math.round(sil.filledShare * 100)}%)`);
  const dc = checkDims(b.stats.size_cm, input.dims, tol, {
    depthVerified: !!input.dims.depthCm && !input.dims.depthInferred && cls !== "wall_flat" && cls !== "wall_halfround",
    faceAnyOrientation: cls === "wall_flat" && !/\bH\s*\d/i.test(input.variantLabel ?? ""),
  });
  for (const [k, e] of Object.entries(dc.errors))
    if (!e.ok) reasons.push(`${({ w: "width", h: "height", d: "depth" } as Record<string, string>)[k]} ${e.mesh} cm vs catalog ${e.catalog} cm (${e.errorPct > 0 ? "+" : ""}${e.errorPct}%, tolerance ±${e.tolerancePct}%)`);
  if ((b.stats.mask_gap ?? 0) > 0.01) reasons.push(`the cut-out is missing part of the product (${Math.round((b.stats.mask_gap ?? 0) * 100)}% of its height empty)`);
  if (b.stats.footprint_fill !== undefined && b.stats.footprint_fill < 0.85) reasons.push(`open shell — the back was not reconstructed (closed footprint ${Math.round(b.stats.footprint_fill * 100)}%)`);
  if (["wall_art", "mirror"].includes(input.role) && b.stats.size_cm.d > Math.max(10, 0.2 * b.stats.size_cm.w)) reasons.push(`a wall piece ${b.stats.size_cm.d} cm deep (flat product expected)`);
  if (c.strategy === "triposr" && ROUND.has(input.role) && (!input.dims.depthCm || input.dims.depthInferred)) {
    const ratio = b.stats.size_cm.d / Math.max(1, b.stats.size_cm.w);
    if (ratio > 1.6 || ratio < 0.6) reasons.push(`depth/width ${ratio.toFixed(2)} implausible for a round piece`);
  }
  if (sil.colourDelta > 70) reasons.push(`colour differs from the photo (Δ ${Math.round(sil.colourDelta)})`);
  const status: MeshStatus = reasons.length ? "needs_review" : c.approximate ? "approximate" : "ready";
  const confidence = Number((sil.iou * (status === "ready" ? 1 : status === "approximate" ? 0.8 : 0.5) * (dims.approximate ? 0.85 : 1)).toFixed(2));
  return { status, reasons, sil, dimErrors: dc.errors, confidence };
}

/**
 * Returns the product variant's 3-D mesh, building it on first use. Repair-and-retry, bounded:
 *   every authentic photo of the product is ranked for reconstruction (`getReconstructionRefs`); for the best photos
 *   the shape class is read from the catalog + silhouette and its strategies are tried in order; each result is
 *   repaired (engine side) and validated; the first `ready` result wins, else the best `approximate` one. Only when
 *   every attempt fails is the product `needs_review` (never rendered) — with the exact reason of each attempt.
 * Reuse: one row per product × variant × pipeline version; a validated mesh is never rebuilt by a room render.
 * `retry: true` re-runs only rows that ended needs_review / failed.
 */
export async function getProductMesh(input: {
  productId: string;
  variantKey?: string;
  variantLabel?: string | null;
  siblingLabels?: string[];
  urls?: string[];
  name: string;
  role: string;
  dims: Dims;
  refPng: Buffer;
  isolatedPng?: Buffer | null;
  sourceUrl: string;
  materials?: string[];
  force?: boolean;
  retry?: boolean;
  maxBuilds?: number;
  log?: (m: string) => void;
}): Promise<{ mesh: ProductMesh | null; glb: Buffer | null }> {
  const vk = `${input.variantKey ?? ""}|${input.variantLabel ?? ""}`;
  const existing = await q1<Row>("select * from product_meshes where product_id=$1 and variant_key=$2 and pipeline_version=$3", [input.productId, vk, MESH_PIPELINE_VERSION]);
  if (existing && FINAL.has(existing.status) && !input.force && !(input.retry && !RENDERABLE.has(existing.status))) {
    const m = fromRow(existing);
    return { mesh: m, glb: isRenderable(m) && m.meshPath ? await getFile(m.meshPath) : null };
  }
  const dims = meshDims(input.role, input.dims);
  const t0 = Date.now();
  const stage = async (status: MeshStatus, msg: string) => {
    input.log?.(`${input.name}: ${msg}`);
    await q(
      `insert into product_meshes(product_id, variant_key, pipeline_version, source_url, source_hash, status, variant_label, stage_message)
       values ($1,$2,$3,$4,'',$5,$6,$7)
       on conflict (product_id, variant_key, pipeline_version) do update set status=excluded.status, stage_message=excluded.stage_message, processed_at=now(), review_decision=null, review_note=null, reviewed_at=null`,
      [input.productId, vk, MESH_PIPELINE_VERSION, input.sourceUrl, status, input.variantLabel ?? null, msg],
    ).catch(() => {});
  };
  await stage("processing", "ranking the product's photos for 3-D reconstruction");
  // Catalog material tags are often a list for the whole range (marble, wood, brass): metal only when every tag is.
  const mats = input.materials ?? [];
  const matKey = mats.length && mats.every((m) => /metal|brass|steel|iron|gold|copper|alumin/i.test(m)) ? "metal" : mats.length && mats.every((m) => /glass/i.test(m)) ? "glass" : "default";
  const mat = MATERIAL[matKey]!;

  // Reference photos: every authentic photo, ranked; the caller's validated cut-out as a last resort.
  let refs: RefCandidate[] = [];
  if (input.urls?.length) {
    try {
      refs = await getReconstructionRefs({ productId: input.productId, role: input.role, name: input.name, urls: input.urls, dims: input.dims, variantLabel: input.variantLabel ?? null, siblingLabels: input.siblingLabels ?? [], log: input.log });
    } catch (e) {
      input.log?.(`${input.name}: photo ranking failed (${(e as Error).message.slice(0, 100)}) — using the validated cut-out`);
    }
  }
  const tRefs = (Date.now() - t0) / 1000;
  // The photo models are done: their memory (several GB with the edge model) is returned before the engine builds.
  await Promise.all([releaseModel("sam"), releaseModel("detector"), releaseEdgeModel()]);
  const usable = refs.filter((r) => !r.excluded);
  const pool: { png: Buffer; url: string; rank: number; why: string[]; hiddenBottom: boolean }[] = [];
  for (const [i, r] of usable.slice(0, 3).entries()) {
    // Leftover specks of a neighbour (a faucet, a stem) widen the outline's box and spoil the size and silhouette.
    const clean = await dropSpecks(r.png);
    pool.push({
      png: clean.png, url: r.asset.sourceUrl, rank: i + 1, why: clean.removed ? [...r.why, `${clean.removed} detached speck(s) removed from the cut-out`] : r.why,
      hiddenBottom: (r.asset.hidden?.occluders ?? []).some((o) => o.y + o.h >= r.asset.heightPx * 0.9) || (r.asset.hidden?.cutSides ?? []).includes("bottom"),
    });
  }
  if (!pool.length) pool.push({ png: input.isolatedPng ?? input.refPng, url: input.sourceUrl, rank: 1, why: ["validated cut-out from the asset library"], hiddenBottom: false });
  if (!existing && !input.force && !input.retry) {
    const carried = await carryOver(input, pool, vk, dims);
    if (carried) return carried;
  }
  const attempts: MeshAttempt[] = refs.filter((r) => r.excluded).map((r) => ({ photo: r.asset.sourceUrl, strategy: "-", params: {}, shapeClass: "-", status: "needs_review" as MeshStatus, reasons: [r.excluded!], seconds: 0, photoRank: 0, why: "photo not used" }));

  type Best = { b: Built; v: Awaited<ReturnType<typeof validate>>; c: Candidate; cls: ShapeClass; ref: (typeof pool)[number]; why: string[] };
  let best: Best | null = null;
  let builds = 0, learned = 0;
  const maxBuilds = input.maxBuilds ?? 6;
  outer: for (const ref of pool) {
    let probe: Probe | null = null;
    try {
      probe = (await engineCall("/mesh3d/probe", { image_b64: ref.png.toString("base64") })) as Probe;
    } catch {
      /* the selector works from catalog facts alone */
    }
    const sc = shapeClass({ role: input.role, name: input.name, variantLabel: input.variantLabel, siblingLabels: input.siblingLabels, probe });
    const plan = planStrategies(sc.cls, { role: input.role, name: input.name, dims: input.dims, probe, hiddenBottom: ref.hiddenBottom });
    for (const c of plan) {
      if (builds >= maxBuilds) break outer;
      if (c.strategy === "triposr" && learned >= 1) continue; // ≈40 s on CPU: at most once per product
      // An approximate result is kept only until a fully validated one is found; image-to-3D is not run after it.
      if (best && best.v.status === "approximate" && c.strategy === "triposr") continue;
      builds++;
      if (c.strategy === "triposr") learned++;
      const t = Date.now();
      await stage("reconstructing", `${c.strategy} from photo ${ref.rank} (${ref.url.split("/").pop()}) — ${c.why}`);
      let b: Built;
      try {
        b = await build(c, ref.png, dims, mat, input.role);
      } catch (e) {
        attempts.push({ photo: ref.url, strategy: c.strategy, params: c.params, shapeClass: sc.cls, status: "failed", reasons: [(e as Error).message.slice(0, 200)], seconds: (Date.now() - t) / 1000, photoRank: ref.rank, why: c.why });
        continue;
      }
      if (b.stats.repair) await stage("repairing", `repaired: ${JSON.stringify(b.stats.repair)}`);
      await stage("validating", `validating ${c.strategy} (silhouette, catalog size, topology)`);
      const v = await validate(b, ref.png, sc.cls, c, input, dims);
      attempts.push({ photo: ref.url, strategy: c.strategy, params: c.params, shapeClass: sc.cls, status: v.status, reasons: v.reasons, silhouetteIoU: Number(v.sil.iou.toFixed(3)), dimensionErrors: v.dimErrors, seconds: Number(((Date.now() - t) / 1000).toFixed(1)), photoRank: ref.rank, why: c.why });
      input.log?.(`${input.name}:   → ${v.status}${v.reasons.length ? " — " + v.reasons.join("; ") : ""} (silhouette ${Math.round(v.sil.iou * 100)}%)`);
      const better = !best || (v.status === "ready" && best.v.status !== "ready") || (v.status === "approximate" && best.v.status === "needs_review") || (v.status === best.v.status && v.sil.iou > best.v.sil.iou);
      if (better) best = { b, v, c, cls: sc.cls, ref, why: sc.why };
      if (v.status === "ready") break outer;
    }
    if (best && RENDERABLE.has(best.v.status)) break;
  }

  if (!best) {
    await q(
      `insert into product_meshes(product_id, variant_key, pipeline_version, source_url, source_hash, status, variant_label, attempts, quality, dims_cm, method, confidence, stage_message)
       values ($1,$2,$3,$4,'', 'failed', $5, $6, $7, $8, 'none', 0, 'no attempt could run')
       on conflict (product_id, variant_key, pipeline_version) do update set status='failed', attempts=excluded.attempts, quality=excluded.quality, stage_message=excluded.stage_message, processed_at=now()`,
      [input.productId, vk, MESH_PIPELINE_VERSION, input.sourceUrl, input.variantLabel ?? null, JSON.stringify(attempts), JSON.stringify({ silhouetteIoU: 0, colourDelta: 0, reasons: attempts.flatMap((a) => a.reasons), estimated: "" }), JSON.stringify(dims)],
    );
    return { mesh: null, glb: null };
  }
  const { b, v, c } = best;
  const status = v.status;
  const hash = createHash("sha1").update(best.ref.png).update(c.strategy).update(JSON.stringify(c.params)).digest("hex");
  const dir = join("product-meshes", input.productId).replace(/\\/g, "/");
  mkdirSync(resolve(env().STORAGE_DIR, dir), { recursive: true });
  const base = `${dir}/${hash.slice(0, 12)}-${createHash("sha1").update(vk).digest("hex").slice(0, 8)}-v${MESH_PIPELINE_VERSION}`;
  const views = await renderProductViews(b.glb, 320);
  const tiles = await Promise.all(views.map((x) => sharp(x.png).flatten({ background: "#f3f0ea" }).jpeg().toBuffer()));
  const sheet = await sharp({ create: { width: 960, height: 640, channels: 3, background: "#ffffff" } })
    .composite(tiles.map((t, i) => ({ input: t, left: (i % 3) * 320, top: Math.floor(i / 3) * 320 })))
    .jpeg({ quality: 86 })
    .toBuffer();
  await writeFile(resolve(env().STORAGE_DIR, `${base}.glb`), b.glb);
  await writeFile(resolve(env().STORAGE_DIR, `${base}-texture.png`), b.texture);
  await writeFile(resolve(env().STORAGE_DIR, `${base}-input.png`), b.input);
  await writeFile(resolve(env().STORAGE_DIR, `${base}-views.jpg`), sheet);
  await writeFile(resolve(env().STORAGE_DIR, `${base}-front.png`), v.sil.front);
  const total = (Date.now() - t0) / 1000;
  const stats: MeshStats = { ...b.stats, timings_s: { ...(b.stats.timings_s ?? {}), asset_total: Number(total.toFixed(1)), refs: Number(tRefs.toFixed(1)), builds: Number((total - tRefs).toFixed(1)) } };
  const quality: MeshQuality = {
    silhouetteIoU: Number(v.sil.iou.toFixed(3)),
    colourDelta: Number(v.sil.colourDelta.toFixed(1)),
    reasons: status === "needs_review" ? attempts.filter((a) => a.status === "needs_review" || a.status === "failed").flatMap((a) => a.reasons) : v.reasons,
    estimated: (b.stats.assumed ?? []).join("; ") || "sides not visible in the photo are inferred",
  };
  const method = `${c.strategy}: ${b.stats.method}`;
  await q(
    `insert into product_meshes(product_id, variant_key, pipeline_version, source_url, source_hash, status, mesh_path, texture_path, input_path, views_path, dims_cm, stats, quality, method, confidence, variant_label, shape_class, strategy, attempts, stage_message)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
     on conflict (product_id, variant_key, pipeline_version) do update set source_url=excluded.source_url, source_hash=excluded.source_hash, status=excluded.status,
       mesh_path=excluded.mesh_path, texture_path=excluded.texture_path, input_path=excluded.input_path, views_path=excluded.views_path, dims_cm=excluded.dims_cm,
       stats=excluded.stats, quality=excluded.quality, method=excluded.method, confidence=excluded.confidence, variant_label=excluded.variant_label,
       shape_class=excluded.shape_class, strategy=excluded.strategy, attempts=excluded.attempts, stage_message=excluded.stage_message, processed_at=now()`,
    [input.productId, vk, MESH_PIPELINE_VERSION, best.ref.url, hash, status, `${base}.glb`, `${base}-texture.png`, `${base}-input.png`, `${base}-views.jpg`, JSON.stringify(dims), JSON.stringify(stats), JSON.stringify(quality), method, v.confidence, input.variantLabel ?? null, best.cls, c.strategy, JSON.stringify(attempts), `${status} after ${attempts.length} attempt(s): ${best.why.join("; ")}`],
  );
  input.log?.(`${input.name}: mesh ${status} — ${c.strategy} (${best.cls}) from photo ${best.ref.rank}, ${b.stats.vertices} vertices, ${b.stats.size_cm.w}×${b.stats.size_cm.d}×${b.stats.size_cm.h} cm, silhouette ${Math.round(v.sil.iou * 100)}%, ${attempts.length} attempt(s), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  const mesh = fromRow({
    product_id: input.productId, variant_key: vk, source_url: best.ref.url, source_hash: hash, status, mesh_path: `${base}.glb`, texture_path: `${base}-texture.png`,
    input_path: `${base}-input.png`, views_path: `${base}-views.jpg`, dims_cm: dims, stats, quality, method, confidence: v.confidence,
    shape_class: best.cls, strategy: c.strategy, attempts, variant_label: input.variantLabel ?? null,
  });
  return { mesh, glb: RENDERABLE.has(status) ? b.glb : null };
}

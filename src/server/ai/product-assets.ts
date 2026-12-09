/**
 * PRODUCT-IMAGE PREPROCESSING LAYER
 * =================================
 * Turns each merchant photo into a validated product reference BEFORE any room rendering.
 *
 * For one photo:
 *   1. Detect the product type ("a side table") and, separately, other objects (sofa, plant, vase…)
 *      with Grounding DINO. Duplicate boxes are merged (NMS).
 *   2. Classify the photo:
 *        isolated            one instance, plain background
 *        staged_scene        one instance among other objects / a styled room
 *        multiple_instances  several pieces of the same type (e.g. 3 nesting tables, 2 lamps)
 *        set                 several pieces AND the product is sold as a set ("Dune Table Set")
 *        no_target           the product type was not found
 *   3. Isolate the intended object: SAM segments the chosen box (all pieces for a set), with
 *      negative points on other objects; BiRefNet refines edges where it agrees with SAM.
 *   4. Score confidence from: detection score, mask-to-box fit, occlusion by other objects,
 *      framing (cut by the photo edge), and shape consistency with the catalog dimensions.
 *   5. Status: ready (≥0.55) · ambiguous (≥0.35, usable but flagged) · unusable.
 *
 * Results (cut-out PNG + metadata) are stored in `product_assets` and reused, so each photo is
 * processed once. `getProductAsset` picks the best photo of a product.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { env } from "@/config/env";
import { safeFetch } from "@/lib/safe-fetch";
import { q, q1 } from "@/server/db";
import { backgroundScore, birefnetAlpha } from "./cutout";
import { detect, ROLE_QUERY, type Box, type Detection } from "./detect";
import { boxIoU, samSegment } from "./sam";
import { normalizeDims, piecesPerUnit, type Dims } from "@/server/catalog/product-dims";
import { getFile } from "@/lib/storage";

/** Bump when the processing logic changes: old rows are ignored and photos are re-processed. */
export const ASSET_PIPELINE_VERSION = 5;
const MAX_SIDE = 1400;
const LEGGED = new Set(["coffee_table", "side_table", "dining_table", "console", "counter", "seating"]);
const FLOOR_STANDING = new Set([...LEGGED, "floor_lamp", "planter", "fountain", "fireplace"]);
const HANGING = new Set(["pendant_light", "lighting"]);
const TOP_VISIBLE = new Set(["coffee_table", "side_table", "dining_table", "console", "counter", "seating"]);
const CLUTTER = ["chair", "sofa", "table", "lamp", "plant", "vase", "pillow", "shelf", "rug", "cabinet", "bed", "bowl"];

export type AssetClass = "isolated" | "staged_scene" | "multiple_instances" | "set" | "no_target";
export type AssetStatus = "ready" | "ambiguous" | "unusable";

export type ProductAsset = {
  productId: string;
  sourceUrl: string;
  status: AssetStatus;
  classification: AssetClass;
  targetCount: number;
  objectCount: number;
  confidence: number;
  box: Box | null;
  cutoutPath: string | null;
  widthPx: number;
  heightPx: number;
  aspect: number;
  method: string;
  notes: string[];
};

/** Non-maximum suppression: drop boxes that mostly repeat a higher-scoring one. */
export function nms(dets: Detection[], iou = 0.55): Detection[] {
  const out: Detection[] = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score)) if (!out.some((o) => boxIoU(o.box, d.box) > iou)) out.push(d);
  return out;
}

const area = (b: Box) => Math.max(0, b.xmax - b.xmin) * Math.max(0, b.ymax - b.ymin);
const interArea = (a: Box, b: Box) => Math.max(0, Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin)) * Math.max(0, Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin));

/**
 * Decides how to read a photo from its detections (pure function, unit-tested).
 * Returns the boxes to segment and the classification.
 */
export function classifyPhoto(targets: Detection[], others: Detection[], opts: { isSet: boolean; plainBackground: boolean; W: number; H: number; expectedAspect?: number | null }) {
  const notes: string[] = [];
  const t = nms(targets);
  if (!t.length) return { classification: "no_target" as AssetClass, chosen: [] as Box[], targetCount: 0, notes: ["product type not detected in this photo"] };
  const top = t[0]!;
  // Group boxes (one box around several pieces) are dropped when they contain ≥2 confident member boxes.
  const members = t.filter((d) => d !== top && d.score >= top.score * 0.6 && interArea(top.box, d.box) / Math.max(1, area(d.box)) > 0.8);
  const pieces = members.length >= 2 ? members : t.filter((d) => d.score >= Math.max(0.28, top.score * 0.55));
  // Pieces of a similar size are "instances"; much smaller ones are accessories.
  const big = Math.max(...pieces.map((p) => area(p.box)));
  const instances = pieces.filter((p) => area(p.box) >= big * 0.25);
  const targetCount = instances.length;
  let classification: AssetClass;
  let chosen: Box[];
  if (targetCount >= 2 && opts.isSet) {
    classification = "set";
    chosen = instances.map((i) => i.box);
    notes.push(`set: ${targetCount} pieces kept together`);
  } else if (targetCount >= 2) {
    classification = "multiple_instances";
    // Prefer a confident, uncut, unoccluded, large instance.
    const scoreOf = (d: Detection) => {
      const b = d.box;
      const cut = [b.xmin < opts.W * 0.01, b.ymin < opts.H * 0.01, b.xmax > opts.W * 0.99, b.ymax > opts.H * 0.99].filter(Boolean).length;
      const occluded = instances.some((o) => o !== d && o.box.ymax > b.ymax && interArea(o.box, b) > area(b) * 0.15);
      // Variants of different shapes are often photographed together: prefer the piece whose proportions
      // match the requested size (h/w from the catalog), when known.
      const shape = opts.expectedAspect ? -0.35 * Math.abs(Math.log((b.ymax - b.ymin) / Math.max(1, b.xmax - b.xmin) / opts.expectedAspect)) : 0;
      return d.score + (area(b) / big) * 0.15 - cut * 0.2 - (occluded ? 0.2 : 0) + shape;
    };
    const best = [...instances].sort((a, b) => scoreOf(b) - scoreOf(a))[0]!;
    chosen = [best.box];
    notes.push(`photo shows ${targetCount} pieces of this type — one piece isolated`);
  } else {
    classification = others.length || !opts.plainBackground ? "staged_scene" : "isolated";
    chosen = [instances[0]!.box];
    if (classification === "staged_scene") notes.push(`styled photo with ${others.length} other object(s) — product isolated from the scene`);
  }
  return { classification, chosen, targetCount, notes };
}

/**
 * Confidence 0..1 from measurable signals. `expectedAspect` = height/width from catalog dims (null = unknown).
 */
export function assetConfidence(s: { detScore: number; boxFit: number; occlusion: number; cut: number; aspect: number; expectedAspect: number | null; classification: AssetClass }): { confidence: number; notes: string[] } {
  const notes: string[] = [];
  let aspectScore = 0.7;
  if (s.expectedAspect) {
    const r = s.aspect / s.expectedAspect;
    const dev = Math.abs(Math.log(r));
    aspectScore = Math.max(0, 1 - dev / 0.9);
    if (dev > 0.5) notes.push(`shape differs from catalog size (photo h/w ${s.aspect.toFixed(2)} vs catalog ${s.expectedAspect.toFixed(2)})`);
  }
  if (s.occlusion > 0.2) notes.push(`partly hidden by other objects (${Math.round(s.occlusion * 100)}%)`);
  if (s.cut) notes.push("product touches the photo edge (may be cut off)");
  let c = 0.3 * Math.min(1, s.detScore / 0.6) + 0.35 * s.boxFit + 0.2 * aspectScore + 0.15 * (1 - Math.min(1, s.occlusion * 2));
  c -= 0.12 * s.cut;
  if (s.classification === "multiple_instances") c -= 0.05;
  return { confidence: Math.max(0, Math.min(1, c)), notes };
}

const statusFor = (c: number): AssetStatus => (c >= 0.55 ? "ready" : c >= 0.35 ? "ambiguous" : "unusable");

/** Processes ONE photo into a product reference (no DB). Exported for the evaluation script. */
export async function processPhoto(
  photo: Buffer,
  ctx: { role: string; name: string; dims: Dims },
  opts: { refine?: boolean } = {},
): Promise<{ asset: Omit<ProductAsset, "productId" | "sourceUrl" | "cutoutPath">; png: Buffer | null }> {
  // Normalise: EXIF rotation, flatten transparency, bounded size (speed; plenty for references).
  const { data: base, info } = await sharp(photo).rotate().flatten({ background: "#ffffff" }).resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const jpeg = await sharp(base, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const isSet = /\bset\b/i.test(ctx.name) || piecesPerUnit(ctx.name) > 1;
  const query = ROLE_QUERY[ctx.role] ?? "a piece of furniture";
  // Sequential on purpose: two detector runs in parallel double peak memory.
  const targets = await detect(jpeg, [query], 0.25);
  const clutterAll = await detect(jpeg, CLUTTER.filter((c) => !query.includes(c)), 0.3);
  const bg = await backgroundScore(jpeg);
  const plain = bg < 28;
  const tBoxes = nms(targets);
  const others = nms(clutterAll).filter((o) => !tBoxes.some((t) => boxIoU(t.box, o.box) > 0.5));
  const objectCount = tBoxes.length + others.length;
  const expected = !isSet && !HANGING.has(ctx.role) && ctx.dims.heightCm && ctx.dims.widthCm && !ctx.dims.approximate ? ctx.dims.heightCm / ctx.dims.widthCm : null;
  const cls = classifyPhoto(targets, others, { isSet, plainBackground: plain, W, H, expectedAspect: expected });
  const empty = { classification: cls.classification, targetCount: cls.targetCount, objectCount, box: null, widthPx: 0, heightPx: 0, aspect: 0 };
  if (!cls.chosen.length) return { asset: { ...empty, status: "unusable", confidence: 0, method: "none", notes: cls.notes }, png: null };

  // SAM: one mask per chosen box; negatives on the other objects' centres.
  const negatives = others.map((o) => [(o.box.xmin + o.box.xmax) / 2, (o.box.ymin + o.box.ymax) / 2] as [number, number]);
  const legged = LEGGED.has(ctx.role);
  const masks = await samSegment(jpeg, cls.chosen, negatives, { legged, floorBelow: FLOOR_STANDING.has(ctx.role) });
  const sam = new Uint8Array(W * H);
  for (const m of masks) {
    const mm = m.width === W && m.height === H ? m.mask : new Uint8Array(await sharp(Buffer.from(m.mask), { raw: { width: m.width, height: m.height, channels: 1 } }).resize(W, H, { fit: "fill" }).extractChannel(0).raw().toBuffer());
    for (let i = 0; i < W * H; i++) if (mm[i]! > 127) sam[i] = 255;
  }
  const boxFit = masks.reduce((s, m) => s + m.boxIoU, 0) / masks.length;
  const unionBox: Box = {
    xmin: Math.min(...cls.chosen.map((b) => b.xmin)), ymin: Math.min(...cls.chosen.map((b) => b.ymin)),
    xmax: Math.max(...cls.chosen.map((b) => b.xmax)), ymax: Math.max(...cls.chosen.map((b) => b.ymax)),
  };

  // Edge refinement: BiRefNet on a crop around the object; use its soft edges only where SAM agrees.
  const mx = Math.round((unionBox.xmax - unionBox.xmin) * 0.12), my = Math.round((unionBox.ymax - unionBox.ymin) * 0.12);
  const cx0 = Math.max(0, Math.floor(unionBox.xmin) - mx), cy0 = Math.max(0, Math.floor(unionBox.ymin) - my);
  const cw = Math.min(W - cx0, Math.ceil(unionBox.xmax - unionBox.xmin) + 2 * mx), ch = Math.min(H - cy0, Math.ceil(unionBox.ymax - unionBox.ymin) + 2 * my);
  const cropRgb = await sharp(base, { raw: { width: W, height: H, channels: 3 } }).extract({ left: cx0, top: cy0, width: cw, height: ch }).raw().toBuffer();
  // refine=false: quick pass (SAM edges only, method "sam:fast"); the chosen photo is refined afterwards.
  let method = opts.refine === false ? "sam:fast" : "sam";
  const samCrop = Buffer.alloc(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) samCrop[y * cw + x] = sam[(y + cy0) * W + x + cx0]!;
  // SAM dilated by ~3px (lets BiRefNet's soft edge through) and feathered fallback.
  const samDil = await sharp(samCrop, { raw: { width: cw, height: ch, channels: 1 } }).blur(2).threshold(20).extractChannel(0).raw().toBuffer();
  const samSoft = await sharp(samCrop, { raw: { width: cw, height: ch, channels: 1 } }).blur(1.2).extractChannel(0).raw().toBuffer();
  let alpha = samSoft;
  if (opts.refine !== false) try {
    const bir = await birefnetAlpha(cropRgb, cw, ch);
    let inter = 0, uni = 0;
    for (let i = 0; i < cw * ch; i++) {
      const a = samCrop[i]! > 127, b = bir[i]! > 127;
      if (a && b) inter++;
      if (a || b) uni++;
    }
    const agree = uni ? inter / uni : 0;
    if (agree >= 0.7) {
      alpha = Buffer.alloc(cw * ch);
      for (let i = 0; i < cw * ch; i++) alpha[i] = Math.min(samDil[i]!, bir[i]!);
      method = "sam+birefnet";
    } else {
      cls.notes.push(`edge model disagreed with the object mask (${Math.round(agree * 100)}%) — object mask used`);
    }
  } catch {
    /* edge refinement is optional */
  }
  // Assemble RGBA, crop tight.
  const rgba = Buffer.alloc(cw * ch * 4);
  let x0 = cw, y0 = ch, x1 = -1, y1 = -1, filled = 0;
  for (let i = 0; i < cw * ch; i++) {
    const a = alpha[i]! < 20 ? 0 : alpha[i]!;
    rgba[i * 4] = cropRgb[i * 3]!;
    rgba[i * 4 + 1] = cropRgb[i * 3 + 1]!;
    rgba[i * 4 + 2] = cropRgb[i * 3 + 2]!;
    rgba[i * 4 + 3] = a;
    if (a > 128) {
      filled++;
      const x = i % cw, y = (i / cw) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0 || filled < 400) return { asset: { ...empty, status: "unusable", confidence: 0, method, notes: [...cls.notes, "empty mask"] }, png: null };
  const pad = 3;
  const left = Math.max(0, x0 - pad), top = Math.max(0, y0 - pad);
  const widthPx = Math.min(cw - left, x1 - x0 + 2 * pad), heightPx = Math.min(ch - top, y1 - y0 + 2 * pad);
  const png = await sharp(rgba, { raw: { width: cw, height: ch, channels: 4 } }).extract({ left, top, width: widthPx, height: heightPx }).png().toBuffer();

  // Confidence signals.
  const detScore = Math.max(...nms(targets).filter((d) => cls.chosen.some((b) => boxIoU(b, d.box) > 0.7)).map((d) => d.score), 0);
  const occlusion = others.reduce((m, o) => {
    const inFront = o.box.ymax >= unionBox.ymax - (unionBox.ymax - unionBox.ymin) * 0.1;
    return inFront ? Math.max(m, interArea(o.box, unionBox) / Math.max(1, area(unionBox))) : m;
  }, 0);
  const cut = [unionBox.xmin < W * 0.01, unionBox.ymin < H * 0.01, unionBox.xmax > W * 0.99, unionBox.ymax > H * 0.99].filter(Boolean).length > 0 ? 1 : 0;
  const aspect = heightPx / widthPx;
  const expectedAspect = cls.classification === "set" || HANGING.has(ctx.role) || !ctx.dims.heightCm || !ctx.dims.widthCm || ctx.dims.approximate ? null : ctx.dims.heightCm / ctx.dims.widthCm;
  const conf = assetConfidence({ detScore, boxFit, occlusion, cut, aspect, expectedAspect, classification: cls.classification });
  const notes = [...cls.notes, ...conf.notes];
  return {
    asset: { classification: cls.classification, targetCount: cls.targetCount, objectCount, box: unionBox, widthPx, heightPx, aspect, status: statusFor(conf.confidence), confidence: Number(conf.confidence.toFixed(3)), method, notes },
    png,
  };
}

const assetsDir = () => resolve(env().STORAGE_DIR, "product-assets");

type Row = { source_url: string; status: AssetStatus; classification: AssetClass; target_count: number; object_count: number; confidence: number; box: Box | null; cutout_path: string | null; width_px: number; height_px: number; aspect: number; method: string; notes: string[] };
const fromRow = (productId: string, r: Row): ProductAsset => ({
  productId, sourceUrl: r.source_url, status: r.status, classification: r.classification, targetCount: r.target_count, objectCount: r.object_count,
  confidence: Number(r.confidence), box: r.box, cutoutPath: r.cutout_path, widthPx: r.width_px ?? 0, heightPx: r.height_px ?? 0, aspect: Number(r.aspect ?? 0), method: r.method, notes: r.notes ?? [],
});

/** Processes (or loads) every photo of a product and returns the best usable asset, or null. */
export async function getProductAsset(input: { productId: string; role: string; name: string; urls: string[]; dims: Dims; log?: (m: string) => void }): Promise<{ best: ProductAsset | null; all: ProductAsset[]; png: Buffer | null }> {
  const urls = [...new Set(input.urls)].filter((u) => !/dimen|logo|size-?chart|measure/i.test(u.split("/").pop() ?? "")).slice(0, 4);
  const existing = await q<Row>("select * from product_assets where product_id=$1 and pipeline_version=$2", [input.productId, ASSET_PIPELINE_VERSION]);
  const all: ProductAsset[] = existing.map((r) => fromRow(input.productId, r));
  const ctx = { role: input.role, name: input.name, dims: input.dims };
  const fetchPhoto = async (url: string) => {
    // Two attempts: a photo that fails once (timeout, reset) must not silently drop out of the comparison.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await safeFetch(url, { allowedHosts: [new URL(url).hostname], timeoutMs: 45_000 });
        if (res.ok) return Buffer.from(await res.arrayBuffer());
        input.log?.(`${input.name}: ${url.split("/").pop()} HTTP ${res.status}`);
        if (res.status < 500) return null;
      } catch (e) {
        input.log?.(`${input.name}: ${url.split("/").pop()} download failed (${(e as Error).message.slice(0, 80)})`);
      }
    }
    return null;
  };
  // Pass 1 (fast): detect + classify + SAM every photo. Stop early once a clean, confident photo is found.
  // "Clean" = confident, one piece, and (when the variant size is known) the same proportions as that size.
  const range = HANGING.has(input.role) || /\bset\b/i.test(input.name) ? null : aspectRange(input.dims, input.role);
  const good = (a: ProductAsset) => a.status === "ready" && a.confidence >= 0.85 && a.targetCount === 1 && (!range || aspectDeviation(a.aspect, range) < 0.1);
  for (const url of urls.filter((u) => !existing.some((r) => r.source_url === u))) {
    if (all.some(good)) break;
    try {
      const photo = await fetchPhoto(url);
      if (!photo) continue;
      const { asset, png } = await processPhoto(photo, ctx, { refine: false });
      all.push(await saveAsset(input.productId, url, asset, png));
      input.log?.(`${input.name}: ${url.split("/").pop()} → ${asset.classification}, ${asset.status} (${asset.confidence})`);
    } catch (e) {
      input.log?.(`${input.name}: ${url.split("/").pop()} failed: ${(e as Error).message.slice(0, 100)}`);
    }
  }
  await q("update products set placement_dims=$2 where id=$1", [input.productId, JSON.stringify(input.dims)]).catch(() => {});
  const best0 = pickBest(all, urls, input.dims, input.name, input.role);
  let best = best0;
  // Pass 2 (slow, once): refine the chosen photo's edges with BiRefNet.
  if (best && best.method === "sam:fast") {
    try {
      const photo = await fetchPhoto(best.sourceUrl);
      if (photo) {
        const { asset, png } = await processPhoto(photo, ctx, { refine: true });
        if (png && asset.status !== "unusable") {
          const refined = await saveAsset(input.productId, best.sourceUrl, asset, png);
          all.splice(all.indexOf(best), 1, refined);
          best = refined;
          input.log?.(`${input.name}: edges refined (${asset.method})`);
        }
      }
    } catch (e) {
      input.log?.(`${input.name}: edge refinement skipped: ${(e as Error).message.slice(0, 100)}`);
    }
  }
  const png = best?.cutoutPath ? await getFile(best.cutoutPath) : null;
  return { best, all, png };
}

/**
 * Best reference for a design item: usable before ambiguous, then confidence, with a bonus for the merchant's
 * featured (first) photo, for clean isolated shots, and for proportions matching the requested variant size.
 */
export function pickBest(all: ProductAsset[], urls: string[], dims: Dims, name: string, role = ""): ProductAsset | null {
  const range = HANGING.has(role) || /\bset\b/i.test(name) ? null : aspectRange(dims, role);
  // Seating is photographed from many angles, so its proportions say less about the variant.
  const weight = role === "seating" ? 0.25 : 1;
  const rank = (a: ProductAsset) =>
    (a.status === "ready" ? 2 : a.status === "ambiguous" ? 1 : 0) * 10 +
    a.confidence +
    (urls.indexOf(a.sourceUrl) === 0 ? 0.12 : 0) + // the merchant's featured photo shows THE product
    (a.classification === "isolated" ? 0.05 : 0) -
    (range && a.aspect > 0 && a.classification !== "set" ? weight * Math.min(1.5, aspectDeviation(a.aspect, range)) : 0);
  return all.filter((a) => a.status !== "unusable" && a.cutoutPath).sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

/**
 * Photo height/width range a product of this catalog size can show: width between W (front view) and the W/D
 * diagonal (three-quarter view; round pieces — W = D — look the same from every side); height between H and
 * H + half the depth for pieces whose top is visible (tables, seats). null when the size is unknown/approximate.
 */
export function aspectRange(dims: Dims, role: string): [number, number] | null {
  const W = dims.widthCm, H = dims.heightCm, D = dims.depthCm ?? dims.widthCm;
  if (!W || !H || dims.approximate) return null;
  const wMax = (D && D !== W ? Math.hypot(W, D) : W) * 1.05;
  const top = TOP_VISIBLE.has(role) ? 0.5 * (D ?? 0) : 0;
  return [H / wMax, (H + top) / W];
}
/** |log| distance of a photo aspect from the allowed range (0 inside). */
export const aspectDeviation = (aspect: number, [lo, hi]: [number, number]) => (aspect < lo ? Math.log(lo / aspect) : aspect > hi ? Math.log(aspect / hi) : 0);

/** Stores the cut-out PNG and the asset row (one row per product photo and pipeline version). */
async function saveAsset(productId: string, url: string, asset: Omit<ProductAsset, "productId" | "sourceUrl" | "cutoutPath">, png: Buffer | null): Promise<ProductAsset> {
  let cutoutPath: string | null = null;
  if (png) {
    mkdirSync(join(assetsDir(), productId), { recursive: true });
    cutoutPath = join("product-assets", productId, `${createHash("sha1").update(url).digest("hex").slice(0, 16)}-v${ASSET_PIPELINE_VERSION}.png`).replace(/\\/g, "/");
    await writeFile(resolve(env().STORAGE_DIR, cutoutPath), png);
  }
  await q(
    `insert into product_assets(product_id, source_url, pipeline_version, status, classification, target_count, object_count, confidence, box, cutout_path, width_px, height_px, aspect, method, notes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     on conflict (product_id, source_url, pipeline_version) do update set status=excluded.status, classification=excluded.classification, target_count=excluded.target_count,
       object_count=excluded.object_count, confidence=excluded.confidence, box=excluded.box, cutout_path=excluded.cutout_path, width_px=excluded.width_px,
       height_px=excluded.height_px, aspect=excluded.aspect, method=excluded.method, notes=excluded.notes, processed_at=now()`,
    [productId, url, ASSET_PIPELINE_VERSION, asset.status, asset.classification, asset.targetCount, asset.objectCount, asset.confidence, JSON.stringify(asset.box), cutoutPath, asset.widthPx, asset.heightPx, asset.aspect, asset.method, JSON.stringify(asset.notes)],
  );
  return { ...asset, productId, sourceUrl: url, cutoutPath };
}

/** Normalised dims + readiness for one design item (used by the planner). */
export function dimsFor(role: string, variantLabel: string | null, product: { width_cm: number | null; height_cm: number | null; depth_cm: number | null } | null): Dims {
  return normalizeDims({ role, variantLabel, product: product ? { widthCm: product.width_cm, heightCm: product.height_cm, depthCm: product.depth_cm } : null });
}

export async function readiness(productId: string) {
  return q1<{ readiness: string; classification: string | null; confidence: number | null }>("select readiness, classification, confidence from product_placement_readiness where product_id=$1", [productId]);
}

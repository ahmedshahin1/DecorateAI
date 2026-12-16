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
import { assessQuality, QUALITY_VERSION, type AssetQuality } from "./asset-quality";
import { completeAsset } from "./product-completion";
import { engineStatus } from "./local-engine";

/** Bump when the processing logic changes: old rows are ignored and photos are re-processed. */
export const ASSET_PIPELINE_VERSION = 8;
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
  /** Parts of the product the photo does not show: sides cut by the photo edge, boxes of objects in front. */
  hidden?: { cutSides: ("left" | "top" | "right" | "bottom")[]; occluders: { x: number; y: number; w: number; h: number }[] } | null;
  sourceHash?: string | null;
  qualityStatus?: string | null;
  quality?: unknown;
  completedPath?: string | null;
  reconstruction?: unknown;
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
export function classifyPhoto(targets: Detection[], others: Detection[], opts: { isSet: boolean; plainBackground: boolean; W: number; H: number; expectedAspect?: number | null; sizeRank?: { index: number; count: number } | null; keepInner?: boolean }) {
  const notes: string[] = [];
  const t = nms(targets);
  if (!t.length) return { classification: "no_target" as AssetClass, chosen: [] as Box[], rivals: [] as Box[], targetCount: 0, notes: ["product type not detected in this photo"] };
  const top = t[0]!;
  // Group boxes (one box around several pieces) are dropped when they contain ≥2 confident member boxes.
  const members = t.filter((d) => d !== top && d.score >= top.score * 0.6 && interArea(top.box, d.box) / Math.max(1, area(d.box)) > 0.8);
  let pieces = members.length >= 2 ? members : t.filter((d) => d.score >= Math.max(0.28, top.score * 0.55));
  // Nested boxes are ONE object seen twice (a pot, and the same pot with its plant): a box that almost wholly
  // contains another piece is merged with it. Planters keep the inner box (the pot — foliage is not the product);
  // other products keep the outer one (the whole object, e.g. a lamp and its shade).
  const nested = (outer: Detection, inner: Detection) => outer !== inner && area(outer.box) > area(inner.box) && interArea(outer.box, inner.box) / Math.max(1, area(inner.box)) > 0.85;
  pieces = pieces.filter((p) => opts.keepInner ? !pieces.some((q) => nested(p, q)) : !pieces.some((q) => nested(q, p)));
  // Pieces of a similar size are "instances"; much smaller ones are accessories.
  const big = Math.max(...pieces.map((p) => area(p.box)));
  const instances = pieces.filter((p) => area(p.box) >= big * 0.25);
  const targetCount = instances.length;
  let classification: AssetClass;
  let chosen: Box[];
  let rivals: Box[] = [];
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
      // Several sizes of one product photographed together (2 lamp heights, 4 pot sizes): the requested variant's
      // rank among its siblings (by catalog height) should match the piece's rank by height in the photo.
      let rank = 0;
      if (opts.sizeRank && opts.sizeRank.count > 1) {
        const byH = [...instances].sort((x, y) => x.box.ymax - x.box.ymin - (y.box.ymax - y.box.ymin));
        const r = byH.indexOf(d) / Math.max(1, byH.length - 1);
        const want = opts.sizeRank.index / (opts.sizeRank.count - 1);
        rank = -(instances.length === opts.sizeRank.count ? 0.6 : 0.3) * Math.abs(r - want) * Math.max(1, byH.length - 1);
      }
      return d.score + (area(b) / big) * 0.15 - cut * 0.2 - (occluded ? 0.2 : 0) + shape + rank;
    };
    const best = [...instances].sort((a, b) => scoreOf(b) - scoreOf(a))[0]!;
    chosen = [best.box];
    rivals = instances.filter((i) => i !== best).map((i) => i.box);
    notes.push(`photo shows ${targetCount} pieces of this type — one piece isolated`);
  } else {
    classification = others.length || !opts.plainBackground ? "staged_scene" : "isolated";
    chosen = [instances[0]!.box];
    if (classification === "staged_scene") notes.push(`styled photo with ${others.length} other object(s) — product isolated from the scene`);
  }
  return { classification, chosen, rivals, targetCount, notes };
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

/**
 * Removes plant foliage from a planter mask (pure; unit-tested). Green pixels are dropped, then only the largest
 * connected part is kept and thin rows at its top (stems, a trunk) are trimmed. Not applied when the pot itself is
 * green (green in the lower part of the mask), nor when the plant hides most of the pot.
 */
export function stripFoliage(alpha: Buffer, rgb: Buffer, W: number, H: number): { alpha: Buffer; removed: number; note?: string } {
  const n = W * H;
  const green = (i: number) => {
    const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx < 35 || (mx - mn) / mx < 0.22 || g < r) return false;
    const hue = mx === g ? 60 * ((b - r) / (mx - mn)) + 120 : 60 * ((r - g) / (mx - mn)) + 240; // g ≥ r: max is g or b
    return hue >= 65 && hue <= 170;
  };
  let y0 = H, y1 = -1, on = 0, veg = 0;
  for (let i = 0; i < n; i++) if (alpha[i]! > 127) {
    on++;
    if (green(i)) veg++;
    const y = (i / W) | 0;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (!on || veg / on < 0.03) return { alpha, removed: 0 };
  const low = Math.round(y1 - (y1 - y0) * 0.45);
  let lowOn = 0, lowVeg = 0;
  for (let y = low; y <= y1; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (alpha[i]! > 127) { lowOn++; if (green(i)) lowVeg++; }
  }
  if (lowOn && lowVeg / lowOn > 0.15) return { alpha, removed: 0, note: "green in the pot's own lower part — foliage not separated" };
  const out = Buffer.from(alpha);
  for (let i = 0; i < n; i++) if (out[i]! > 127 && green(i)) out[i] = 0;
  // largest 4-connected part
  const lab = new Int32Array(n).fill(-1);
  let best = -1, bestSize = 0;
  const stack: number[] = [];
  for (let s = 0, id = 0; s < n; s++) {
    if (out[s]! <= 127 || lab[s] !== -1) continue;
    let size = 0;
    lab[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      size++;
      const x = i % W;
      for (const j of [i - W, i + W, x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1]) if (j >= 0 && j < n && lab[j] === -1 && out[j]! > 127) { lab[j] = id; stack.push(j); }
    }
    if (size > bestSize) { bestSize = size; best = id; }
    id++;
  }
  for (let i = 0; i < n; i++) if (lab[i] !== best) out[i] = 0;
  // thin rows on top (stems, trunk): trimmed down to the first row at least 20% of the widest
  const width = (y: number) => { let c = 0; for (let x = 0; x < W; x++) if (out[y * W + x]! > 127) c++; return c; };
  let wmax = 0;
  for (let y = 0; y < H; y++) wmax = Math.max(wmax, width(y));
  for (let y = 0; y < H; y++) {
    const w = width(y);
    if (w >= 0.2 * wmax) break;
    if (w) out.fill(0, y * W, (y + 1) * W);
  }
  let left = 0;
  for (let i = 0; i < n; i++) if (out[i]! > 127) left++;
  if (left < on * 0.35) return { alpha, removed: 0, note: "the plant hides most of the pot — foliage not separated" };
  return { alpha: out, removed: 1 - left / on };
}

/** Tight RGBA cut-out of a crop under an alpha mask (null when nearly empty). */
async function cutoutOf(alpha: Buffer, rgb: Buffer, W: number, H: number): Promise<Buffer | null> {
  const rgba = Buffer.alloc(W * H * 4);
  let x0 = W, y0 = H, x1 = -1, y1 = -1, filled = 0;
  for (let i = 0; i < W * H; i++) {
    const a = alpha[i]! < 20 ? 0 : alpha[i]!;
    rgba.set([rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!, a], i * 4);
    if (a > 128) {
      filled++;
      const x = i % W, y = (i / W) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0 || filled < 400) return null;
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }).png().toBuffer();
}

/** Chooses between the object mask (SAM) and the edge model's mask (BiRefNet) when they disagree. */
async function pickSegmentation(sam: Buffer, bir: Buffer, rgb: Buffer, W: number, H: number, box: Box, role: string): Promise<{ use: "sam" | "birefnet"; why?: string }> {
  const noHidden = { hidden: { cutSides: [], occluders: [] }, notes: [] };
  const samPng = await cutoutOf(sam, rgb, W, H);
  const samQ = samPng ? await assessQuality(samPng, noHidden, role) : null;
  if (samQ && samQ.status !== "needs_review") return { use: "sam" };
  let n = 0, inside = 0, bx0 = W, by0 = H, bx1 = -1, by1 = -1;
  for (let i = 0; i < W * H; i++) if (bir[i]! > 127) {
    n++;
    const x = i % W, y = (i / W) | 0;
    if (x >= box.xmin - 2 && x <= box.xmax + 2 && y >= box.ymin - 2 && y <= box.ymax + 2) inside++;
    bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y);
  }
  if (!n || inside / n < 0.9) return { use: "sam", why: "edge model's mask leaves the detected product" };
  const boxOverlap = boxIoU(box, { xmin: bx0, ymin: by0, xmax: bx1, ymax: by1 });
  if (boxOverlap < 0.5) return { use: "sam", why: `edge model's mask covers another part of the photo (box overlap ${Math.round(boxOverlap * 100)}%)` };
  const birPng = await cutoutOf(bir, rgb, W, H);
  const birQ = birPng ? await assessQuality(birPng, noHidden, role) : null;
  if (!birQ || birQ.status === "needs_review") return { use: "sam", why: "both masks fail the quality gate" };
  return { use: "birefnet", why: `object mask: ${samQ?.reasons[0] ?? "empty"}` };
}

const statusFor = (c: number): AssetStatus => (c >= 0.55 ? "ready" : c >= 0.35 ? "ambiguous" : "unusable");

/** Processes ONE photo into a product reference (no DB). Exported for the evaluation script. */
export async function processPhoto(
  photo: Buffer,
  ctx: { role: string; name: string; dims: Dims; isSet?: boolean; sizeRank?: { index: number; count: number } | null },
  opts: { refine?: boolean } = {},
): Promise<{ asset: Omit<ProductAsset, "productId" | "sourceUrl" | "cutoutPath">; png: Buffer | null }> {
  // Normalise: EXIF rotation, flatten transparency, bounded size (speed; plenty for references).
  const { data: base, info } = await sharp(photo).rotate().flatten({ background: "#ffffff" }).resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const jpeg = await sharp(base, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const isSet = ctx.isSet ?? (/\bset\b/i.test(ctx.name) || piecesPerUnit(ctx.name) > 1);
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
  const cls = classifyPhoto(targets, others, { isSet, plainBackground: plain, W, H, expectedAspect: expected, sizeRank: ctx.sizeRank ?? null, keepInner: ctx.role === "planter" });
  const empty = { classification: cls.classification, targetCount: cls.targetCount, objectCount, box: null, widthPx: 0, heightPx: 0, aspect: 0 };
  if (!cls.chosen.length) return { asset: { ...empty, status: "unusable", confidence: 0, method: "none", notes: cls.notes }, png: null };

  // SAM: one mask per chosen box; negatives on the other objects' centres.
  // Other pieces of the same type (multi-instance photos) are negatives too, so the mask doesn't flow into a
  // touching neighbour of the same colour — unless the point falls inside the chosen piece's own box.
  const centre = (b: Box) => [(b.xmin + b.xmax) / 2, (b.ymin + b.ymax) / 2] as [number, number];
  const inside = (p: [number, number], b: Box) => p[0] > b.xmin && p[0] < b.xmax && p[1] > b.ymin && p[1] < b.ymax;
  const negatives = [...others.map((o) => centre(o.box)), ...cls.rivals.map(centre).filter((p) => !cls.chosen.some((b) => inside(p, b)))];
  const legged = LEGGED.has(ctx.role);
  const masks = await samSegment(jpeg, cls.chosen, negatives, { legged, floorBelow: FLOOR_STANDING.has(ctx.role) });
  const sam = new Uint8Array(W * H);
  for (const m of masks) {
    const mm = m.width === W && m.height === H ? m.mask : new Uint8Array(await sharp(Buffer.from(m.mask), { raw: { width: m.width, height: m.height, channels: 1 } }).resize(W, H, { fit: "fill" }).extractChannel(0).raw().toBuffer());
    for (let i = 0; i < W * H; i++) if (mm[i]! > 127) sam[i] = 255;
  }
  if (cls.classification === "multiple_instances") {
    // One piece of several: nothing outside its detected box (+3% margin) belongs to it.
    const b = cls.chosen[0]!, mx = (b.xmax - b.xmin) * 0.03, my = (b.ymax - b.ymin) * 0.03;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
      if (x < b.xmin - mx || x > b.xmax + mx || y < b.ymin - my || y > b.ymax + my) sam[y * W + x] = 0;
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
  let alpha: Buffer = samSoft;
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
      // Two segmentations disagree: re-segmentation, not a guess. Each is checked by the quality gate; the edge
      // model's mask is used only when the object mask fails the gate, it passes, and it stays on the detected product
      // (≥ 90% inside its box, box overlap ≥ 50%) — a plain studio backdrop can pull SAM onto the background.
      const pick = await pickSegmentation(samSoft, bir, cropRgb, cw, ch, { xmin: unionBox.xmin - cx0, ymin: unionBox.ymin - cy0, xmax: unionBox.xmax - cx0, ymax: unionBox.ymax - cy0 }, ctx.role);
      if (pick.use === "birefnet") {
        alpha = bir;
        method = "birefnet (object mask failed the quality gate)";
      }
      cls.notes.push(`edge model disagreed with the object mask (${Math.round(agree * 100)}%) — ${pick.use === "birefnet" ? "edge model's mask used" : "object mask used"}${pick.why ? ` (${pick.why})` : ""}`);
    }
  } catch {
    /* edge refinement is optional */
  }
  // A planter is sold without its plant: foliage photographed in it is removed from the mask (never for a green pot).
  if (ctx.role === "planter") {
    const f = stripFoliage(alpha, cropRgb, cw, ch);
    if (f.removed > 0) {
      alpha = f.alpha;
      cls.notes.push(`plant removed from the cut-out (${Math.round(f.removed * 100)}% of the mask) — the product is the pot`);
    } else if (f.note) cls.notes.push(f.note);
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
  // What the photo hides, in cut-out pixel coordinates (used by the completion stage).
  const ox = cx0 + left, oy = cy0 + top;
  const cutSides = (["left", "top", "right", "bottom"] as const).filter((_, k) => [unionBox.xmin < W * 0.01, unionBox.ymin < H * 0.01, unionBox.xmax > W * 0.99, unionBox.ymax > H * 0.99][k]);
  const occluders = others
    .filter((o) => o.box.ymax >= unionBox.ymax - (unionBox.ymax - unionBox.ymin) * 0.1 && interArea(o.box, unionBox) > area(unionBox) * 0.03)
    .map((o) => {
      const x0 = Math.max(o.box.xmin, unionBox.xmin) - ox, y0 = Math.max(o.box.ymin, unionBox.ymin) - oy;
      const x1 = Math.min(o.box.xmax, unionBox.xmax) - ox, y1 = Math.min(o.box.ymax, unionBox.ymax) - oy;
      return { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
    })
    .filter((b) => b.w > 4 && b.h > 4);
  const hidden = { cutSides: [...cutSides], occluders };
  const aspect = heightPx / widthPx;
  const expectedAspect = cls.classification === "set" || HANGING.has(ctx.role) || !ctx.dims.heightCm || !ctx.dims.widthCm || ctx.dims.approximate ? null : ctx.dims.heightCm / ctx.dims.widthCm;
  const conf = assetConfidence({ detScore, boxFit, occlusion, cut, aspect, expectedAspect, classification: cls.classification });
  const notes = [...cls.notes, ...conf.notes];
  return {
    asset: { classification: cls.classification, targetCount: cls.targetCount, objectCount, box: unionBox, widthPx, heightPx, aspect, status: statusFor(conf.confidence), confidence: Number(conf.confidence.toFixed(3)), method, notes, hidden },
    png,
  };
}

const assetsDir = () => resolve(env().STORAGE_DIR, "product-assets");

type Row = { source_url: string; status: AssetStatus; classification: AssetClass; target_count: number; object_count: number; confidence: number; box: Box | null; cutout_path: string | null; width_px: number; height_px: number; aspect: number; method: string; notes: string[]; hidden: ProductAsset["hidden"]; source_hash: string | null; quality_status: string | null; quality: unknown; completed_path: string | null; reconstruction: unknown };
const fromRow = (productId: string, r: Row): ProductAsset => ({
  productId, sourceUrl: r.source_url, status: r.status, classification: r.classification, targetCount: r.target_count, objectCount: r.object_count,
  confidence: Number(r.confidence), box: r.box, cutoutPath: r.cutout_path, widthPx: r.width_px ?? 0, heightPx: r.height_px ?? 0, aspect: Number(r.aspect ?? 0), method: r.method, notes: r.notes ?? [],
  hidden: r.hidden, sourceHash: r.source_hash, qualityStatus: r.quality_status, quality: r.quality, completedPath: r.completed_path, reconstruction: r.reconstruction,
});

/** Processes (or loads) every photo of a product and returns the best usable asset, or null. */
export async function getProductAsset(input: {
  productId: string;
  role: string;
  name: string;
  urls: string[];
  dims: Dims;
  /** Non-empty when the variant is one piece of a set ("1 Wall Sconce"): its own cached reference, one piece. */
  variantKey?: string;
  isSet?: boolean;
  log?: (m: string) => void;
}): Promise<{ best: ProductAsset | null; all: ProductAsset[]; png: Buffer | null; quality?: AssetQuality }> {
  const urls = [...new Set(input.urls)].filter((u) => !/dimen|logo|size-?chart|measure/i.test(u.split("/").pop() ?? "")).slice(0, 4);
  const vk = input.variantKey ?? "";
  const isSet = input.isSet ?? /\bset\b/i.test(input.name);
  const existing = await q<Row>("select * from product_assets where product_id=$1 and pipeline_version=$2 and variant_key=$3", [input.productId, ASSET_PIPELINE_VERSION, vk]);
  const all: ProductAsset[] = existing.map((r) => fromRow(input.productId, r));
  const ctx = { role: input.role, name: input.name, dims: input.dims, isSet };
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
  const range = HANGING.has(input.role) || isSet ? null : aspectRange(input.dims, input.role);
  const good = (a: ProductAsset) => a.status === "ready" && a.confidence >= 0.85 && a.targetCount === 1 && (!range || aspectDeviation(a.aspect, range) < 0.1);
  for (const url of urls.filter((u) => !existing.some((r) => r.source_url === u))) {
    if (all.some(good)) break;
    try {
      const photo = await fetchPhoto(url);
      if (!photo) continue;
      const { asset, png } = await processPhoto(photo, ctx, { refine: false });
      all.push(await saveAsset(input.productId, url, asset, png, photo, vk));
      input.log?.(`${input.name}: ${url.split("/").pop()} → ${asset.classification}, ${asset.status} (${asset.confidence})`);
    } catch (e) {
      input.log?.(`${input.name}: ${url.split("/").pop()} failed: ${(e as Error).message.slice(0, 100)}`);
    }
  }
  await q("update products set placement_dims=$2 where id=$1", [input.productId, JSON.stringify(input.dims)]).catch(() => {});
  const best0 = pickBest(all, urls, input.dims, input.name, input.role, isSet);
  let best = best0;
  // Pass 2 (slow, once): refine the chosen photo's edges with BiRefNet.
  if (best && best.method === "sam:fast") {
    try {
      const photo = await fetchPhoto(best.sourceUrl);
      if (photo) {
        const { asset, png } = await processPhoto(photo, ctx, { refine: true });
        if (png && asset.status !== "unusable") {
          const refined = await saveAsset(input.productId, best.sourceUrl, asset, png, photo, vk);
          all.splice(all.indexOf(best), 1, refined);
          best = refined;
          input.log?.(`${input.name}: edges refined (${asset.method})`);
        }
      }
    } catch (e) {
      input.log?.(`${input.name}: edge refinement skipped: ${(e as Error).message.slice(0, 100)}`);
    }
  }
  // Pass 3: quality gate + completion. A broken cut-out is never placed: another authentic photo is tried
  // (bounded), and a product whose photos are all broken is returned with best=null and the reasons.
  let png: Buffer | null = null;
  let tried = 0;
  while (best && tried < 3) {
    tried++;
    const res = await qualityAndCompletion(best, input, (m) => input.log?.(m));
    Object.assign(best, res.asset);
    if (res.png) {
      png = res.png;
      break;
    }
    // Rejected: process the photos not yet tried, then re-pick among the rest.
    for (const url of urls.filter((u) => !all.some((a) => a.sourceUrl === u))) {
      const photo = await fetchPhoto(url).catch(() => null);
      if (!photo) continue;
      try {
        const { asset, png: p } = await processPhoto(photo, ctx, { refine: true });
        all.push(await saveAsset(input.productId, url, asset, p, photo, vk));
        input.log?.(`${input.name}: alternative photo ${url.split("/").pop()} → ${asset.classification}, ${asset.status}`);
        break;
      } catch (e) {
        input.log?.(`${input.name}: ${url.split("/").pop()} failed: ${(e as Error).message.slice(0, 100)}`);
      }
    }
    best = pickBest(all, urls, input.dims, input.name, input.role, isSet);
  }
  if (best && !png) best = null;
  return { best, all, png, quality: all.find((a) => a.quality)?.quality as AssetQuality | undefined };
}

/**
 * Quality gate for one asset (cached in the row). ok → the cut-out; needs_completion → the completed reference
 * when the local engine can estimate the hidden part and the estimate validates, else the cut-out with the
 * status kept (the pipeline warns); needs_review → null.
 */
async function qualityAndCompletion(a: ProductAsset, input: { productId: string; role: string; name: string; dims: Dims; variantKey?: string }, log: (m: string) => void): Promise<{ asset: Partial<ProductAsset>; png: Buffer | null }> {
  const cut = a.cutoutPath ? await getFile(a.cutoutPath) : null;
  if (!cut) return { asset: { qualityStatus: "needs_review" }, png: null };
  const current = (a.quality as AssetQuality | null)?.version === QUALITY_VERSION;
  if (current && a.qualityStatus === "ok") return { asset: {}, png: cut };
  if (current && a.qualityStatus === "needs_review") return { asset: {}, png: null };
  if (current && a.qualityStatus === "completed" && a.completedPath) return { asset: {}, png: await getFile(a.completedPath) };
  const quality = current && a.quality && a.qualityStatus === "needs_completion" ? (a.quality as AssetQuality) : await assessQuality(cut, a, input.role);
  const save = (status: string, extra: { completedPath?: string | null; reconstruction?: unknown } = {}) =>
    q("update product_assets set quality_status=$4, quality=$5, completed_path=$6, reconstruction=$7 where product_id=$1 and source_url=$2 and pipeline_version=$3 and variant_key=$8", [
      input.productId, a.sourceUrl, ASSET_PIPELINE_VERSION, status, JSON.stringify(quality), extra.completedPath ?? null, JSON.stringify(extra.reconstruction ?? null), input.variantKey ?? "",
    ]).catch(() => {});
  if (quality.status === "ok") {
    await save("ok");
    return { asset: { qualityStatus: "ok", quality }, png: cut };
  }
  if (quality.status === "needs_review") {
    log(`${input.name}: ${a.sourceUrl.split("/").pop()} rejected by the quality gate — ${quality.reasons.join("; ")}`);
    await save("needs_review");
    return { asset: { qualityStatus: "needs_review", quality }, png: null };
  }
  // needs_completion
  const engine = await engineStatus();
  if (!engine.ok) {
    await save("needs_completion");
    log(`${input.name}: part of the product is hidden in the photo; not completed (${engine.reason ?? "local engine unavailable"}) — placed as photographed`);
    return { asset: { qualityStatus: "needs_completion", quality }, png: cut };
  }
  const range = aspectRange(input.dims, input.role);
  const sem = (await import("@/server/catalog/product-semantics")).productSemantics({ name: input.name, categoryRole: input.role });
  const c = await completeAsset(cut, a, { name: input.name, role: input.role, functionText: sem.function, expectedAspect: range ? Math.sqrt(range[0] * range[1]) : null }).catch((e) => {
    log(`${input.name}: completion failed: ${(e as Error).message.slice(0, 100)}`);
    return null;
  });
  if (c?.ok && c.png) {
    const completedPath = a.cutoutPath!.replace(/\.png$/, "-completed.png");
    await writeFile(resolve(env().STORAGE_DIR, completedPath), c.png);
    const reconstruction = { method: c.method, confidence: c.confidence, estimatedShare: c.estimatedShare, estimated: true, label: "estimated visual geometry", notes: c.notes };
    await save("completed", { completedPath, reconstruction });
    log(`${input.name}: hidden part completed (${Math.round(c.estimatedShare * 100)}% estimated, confidence ${c.confidence})`);
    return { asset: { qualityStatus: "completed", quality, completedPath, reconstruction }, png: c.png };
  }
  log(`${input.name}: completion not reliable — ${(c?.notes ?? ["engine error"]).join("; ")}`);
  await save("needs_review", { reconstruction: { method: c?.method ?? "sd-inpaint", rejected: c?.notes ?? ["engine error"] } });
  return { asset: { qualityStatus: "needs_review", quality }, png: null };
}

/**
 * Best reference for a design item: usable before ambiguous, then confidence, with a bonus for the merchant's
 * featured (first) photo, for clean isolated shots, and for proportions matching the requested variant size.
 */
export function pickBest(all: ProductAsset[], urls: string[], dims: Dims, name: string, role = "", isSet = /\bset\b/i.test(name)): ProductAsset | null {
  const range = HANGING.has(role) || isSet ? null : aspectRange(dims, role);
  // Seating is photographed from many angles, so its proportions say less about the variant.
  const weight = role === "seating" ? 0.25 : 1;
  const rank = (a: ProductAsset) =>
    (a.status === "ready" ? 2 : a.status === "ambiguous" ? 1 : 0) * 10 +
    a.confidence +
    (urls.indexOf(a.sourceUrl) === 0 ? 0.12 : 0) + // the merchant's featured photo shows THE product
    (a.classification === "isolated" ? 0.05 : 0) -
    (range && a.aspect > 0 && a.classification !== "set" ? weight * Math.min(1.5, aspectDeviation(a.aspect, range)) : 0);
  return all.filter((a) => a.status !== "unusable" && a.cutoutPath && a.qualityStatus !== "needs_review").sort((a, b) => rank(b) - rank(a))[0] ?? null;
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
async function saveAsset(productId: string, url: string, asset: Omit<ProductAsset, "productId" | "sourceUrl" | "cutoutPath">, png: Buffer | null, photo?: Buffer, variantKey = ""): Promise<ProductAsset> {
  const sourceHash = photo ? createHash("sha1").update(photo).digest("hex") : (asset.sourceHash ?? null);
  let cutoutPath: string | null = null;
  if (png) {
    mkdirSync(join(assetsDir(), productId), { recursive: true });
    cutoutPath = join("product-assets", productId, `${createHash("sha1").update(variantKey + url).digest("hex").slice(0, 16)}-v${ASSET_PIPELINE_VERSION}.png`).replace(/\\/g, "/");
    await writeFile(resolve(env().STORAGE_DIR, cutoutPath), png);
  }
  await q(
    `insert into product_assets(product_id, source_url, pipeline_version, status, classification, target_count, object_count, confidence, box, cutout_path, width_px, height_px, aspect, method, notes, hidden, source_hash, variant_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     on conflict (product_id, variant_key, source_url, pipeline_version) do update set status=excluded.status, classification=excluded.classification, target_count=excluded.target_count,
       object_count=excluded.object_count, confidence=excluded.confidence, box=excluded.box, cutout_path=excluded.cutout_path, width_px=excluded.width_px,
       height_px=excluded.height_px, aspect=excluded.aspect, method=excluded.method, notes=excluded.notes, hidden=excluded.hidden, source_hash=excluded.source_hash,
       quality_status=null, quality=null, completed_path=null, reconstruction=null, processed_at=now()`,
    [productId, url, ASSET_PIPELINE_VERSION, asset.status, asset.classification, asset.targetCount, asset.objectCount, asset.confidence, JSON.stringify(asset.box), cutoutPath, asset.widthPx, asset.heightPx, asset.aspect, asset.method, JSON.stringify(asset.notes), JSON.stringify(asset.hidden ?? null), sourceHash, variantKey],
  );
  return { ...asset, productId, sourceUrl: url, cutoutPath, sourceHash, qualityStatus: null, quality: null, completedPath: null, reconstruction: null };
}

/** Normalised dims + readiness for one design item (used by the planner). */
export function dimsFor(role: string, variantLabel: string | null, product: { width_cm: number | null; height_cm: number | null; depth_cm: number | null } | null): Dims {
  return normalizeDims({ role, variantLabel, product: product ? { widthCm: product.width_cm, heightCm: product.height_cm, depthCm: product.depth_cm } : null });
}

export async function readiness(productId: string) {
  return q1<{ readiness: string; classification: string | null; confidence: number | null }>("select readiness, classification, confidence from product_placement_readiness where product_id=$1", [productId]);
}

// ---------------------------------------------------------------------------------------------------------------
// Multi-image product understanding for 3-D reconstruction
// ---------------------------------------------------------------------------------------------------------------
export type RefCandidate = { asset: ProductAsset; png: Buffer; score: number; why: string[]; excluded: string | null; colour: ColourSig; gap: number };
type ColourSig = { lab: [number, number, number]; dark: number };

/** Mean CIELAB colour and share of dark pixels of a cut-out (alpha > 50 %): the product's finish. */
export async function colourSignature(png: Buffer): Promise<ColourSig> {
  const { data, info } = await sharp(png).ensureAlpha().resize(96, 96, { fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
  let n = 0, dark = 0;
  const acc: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < info.width * info.height; i++) {
    if (data[i * 4 + 3]! < 128) continue;
    const [L, a, b] = rgbToLab(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
    acc[0] += L; acc[1] += a; acc[2] += b; n++;
    if (L < 28) dark++;
  }
  return { lab: n ? [acc[0]! / n, acc[1]! / n, acc[2]! / n] : [0, 0, 0], dark: n ? dark / n : 0 };
}
function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export const finishMismatch = (a: ColourSig, b: ColourSig) => {
  const dE = Math.hypot(a.lab[0] - b.lab[0], a.lab[1] - b.lab[1], a.lab[2] - b.lab[2]);
  return { dE, darkDiff: Math.abs(a.dark - b.dark), mismatch: dE > 28 || Math.abs(a.dark - b.dark) > 0.18 };
};
/** Share of the cut-out's height with no product pixels (segmentation lost a part). */
export async function maskGap(png: Buffer): Promise<number> {
  const { data, info } = await sharp(png).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  let first = -1, last = -1;
  const rows: number[] = [];
  for (let y = 0; y < H; y++) {
    let c = 0;
    for (let x = 0; x < W; x++) if (data[y * W + x]! > 127) c++;
    rows.push(c);
    if (c) { if (first < 0) first = y; last = y; }
  }
  if (first < 0) return 1;
  let empty = 0;
  for (let y = first; y <= last; y++) if (rows[y]! < Math.max(2, 0.02 * W)) empty++;
  return empty / (last - first + 1);
}

/** Rank of a variant among its siblings by catalog height (then width): used to pick the right piece in photos that
 *  show several sizes of the same product. null when sizes are unknown or all equal. */
export function variantSizeRank(label: string | null, siblings: string[]): { index: number; count: number } | null {
  const norm = (l: string) => normalizeDims({ role: "decor", variantLabel: l });
  const size = (l: string) => {
    const d = norm(l);
    return d.approximate ? null : (d.heightCm ?? 0) * 1000 + (d.widthCm ?? 0);
  };
  const all = [...new Set([label ?? "", ...siblings])].filter(Boolean).map((l) => ({ l, s: size(l) })).filter((x) => x.s !== null);
  if (all.length < 2 || !label) return null;
  // Rank by height only among sizes of one shape (4 pot sizes, 2 lamp heights). Siblings of clearly different
  // proportions (a tall pot, a squat pot, a trough) are told apart by their h/w instead — box heights in a styled
  // photo include plants and would mislead.
  const aspects = all.map((x) => norm(x.l)).filter((d) => d.widthCm && d.heightCm).map((d) => d.heightCm! / d.widthCm!);
  if (aspects.length >= 2 && Math.max(...aspects) / Math.min(...aspects) > 1.4) return null;
  all.sort((a, b) => a.s! - b.s!);
  const index = all.findIndex((x) => x.l === label);
  return index < 0 ? null : { index, count: all.length };
}

/**
 * Every authentic photo of the product (deduplicated; dimension charts skipped), processed for THIS variant (the
 * piece of the right size is isolated in multi-size photos), then ranked for 3-D reconstruction:
 *   clean studio shot > several pieces on a plain background > styled scene; minus occlusion, cut edges, proportions
 *   that disagree with the variant size, and segmentation gaps. Photos whose finish (colour) differs from the
 *   merchant's featured photo are excluded — another colour of the product never defines this variant's look.
 */
export async function getReconstructionRefs(input: {
  productId: string; role: string; name: string; urls: string[]; dims: Dims; variantLabel: string | null; siblingLabels: string[];
  isSet?: boolean; maxPhotos?: number; log?: (m: string) => void;
}): Promise<RefCandidate[]> {
  const urls = [...new Set(input.urls)].filter((u) => !/dimen|logo|size-?chart|measure/i.test(u.split("/").pop() ?? "")).slice(0, input.maxPhotos ?? 8);
  const vk = `mesh:${input.variantLabel ?? ""}`;
  const sizeRank = variantSizeRank(input.variantLabel, input.siblingLabels);
  const ctx = { role: input.role, name: input.name, dims: input.dims, isSet: input.isSet ?? false, sizeRank };
  const rows = await q<Row>("select * from product_assets where product_id=$1 and pipeline_version=$2 and variant_key=$3", [input.productId, ASSET_PIPELINE_VERSION, vk]);
  const all: ProductAsset[] = rows.map((r) => fromRow(input.productId, r));
  const seenHash = new Set(all.map((a) => a.sourceHash).filter(Boolean));
  for (const url of urls.filter((u) => !all.some((a) => a.sourceUrl === u))) {
    try {
      const res = await safeFetch(url, { allowedHosts: [new URL(url).hostname], timeoutMs: 45_000 });
      if (!res.ok) continue;
      const photo = Buffer.from(await res.arrayBuffer());
      const h = createHash("sha1").update(photo).digest("hex");
      if (seenHash.has(h)) {
        input.log?.(`${input.name}: ${url.split("/").pop()} is a duplicate photo — skipped`);
        continue;
      }
      seenHash.add(h);
      const { asset, png } = await processPhoto(photo, ctx, { refine: true });
      all.push(await saveAsset(input.productId, url, asset, png, photo, vk));
      input.log?.(`${input.name}: ${url.split("/").pop()} → ${asset.classification}, ${asset.status} (${asset.confidence})`);
    } catch (e) {
      input.log?.(`${input.name}: ${url.split("/").pop()} failed: ${(e as Error).message.slice(0, 100)}`);
    }
  }
  const range = input.isSet ? null : aspectRange(input.dims, input.role);
  const featured = all.find((a) => a.sourceUrl === urls[0] && a.cutoutPath) ?? null;
  const featuredSig = featured?.cutoutPath ? await colourSignature(await getFile(featured.cutoutPath)) : null;
  const out: RefCandidate[] = [];
  for (const a of all) {
    if (!a.cutoutPath || a.status === "unusable" || !urls.includes(a.sourceUrl)) continue;
    const png = await getFile(a.cutoutPath);
    const why: string[] = [];
    let excluded: string | null = null;
    const sig = await colourSignature(png);
    const gap = await maskGap(png);
    if (featuredSig && a !== featured) {
      const m = finishMismatch(sig, featuredSig);
      if (m.mismatch) excluded = `different finish from the merchant's featured photo (ΔE ${m.dE.toFixed(0)}, dark share ${Math.round(m.darkDiff * 100)}%)`;
    }
    if (gap > 0.01) excluded ??= `cut-out has a gap (${Math.round(gap * 100)}% of its height empty — part of the product lost)`;
    const occl = (a.hidden?.occluders?.length ?? 0) > 0;
    const cut = (a.hidden?.cutSides?.length ?? 0) > 0;
    let score = a.confidence;
    score += a.classification === "isolated" ? 0.4 : a.classification === "multiple_instances" && a.objectCount <= a.targetCount + 1 ? 0.25 : 0;
    if (a.classification === "isolated") why.push("clean studio photo");
    if (a.classification === "multiple_instances") why.push(`${a.targetCount} pieces in the photo — the ${sizeRank ? `size-rank ${sizeRank.index + 1}/${sizeRank.count}` : "best"} piece isolated`);
    if (occl) { score -= 0.25; why.push("partly hidden by another object"); }
    if (cut) { score -= 0.3; why.push("cut by the photo edge"); }
    if (range && a.aspect > 0) {
      const dev = aspectDeviation(a.aspect, range);
      score -= Math.min(0.6, dev);
      if (dev > 0.1) why.push(`proportions differ from the variant size (h/w ${a.aspect.toFixed(2)})`);
    }
    if (a === featured) score += 0.05;
    out.push({ asset: a, png, score: Number(score.toFixed(3)), why, excluded, colour: sig, gap });
  }
  return out.sort((x, y) => (x.excluded ? 1 : 0) - (y.excluded ? 1 : 0) || y.score - x.score);
}

/**
 * Amodal completion of a product cut-out (the part of the product the photo does not show).
 *
 *   1. canvas = the cut-out on white, extended on every side the photo edge cut off;
 *   2. mask   = the extended strips + the boxes of objects that stood in front of the product, minus every
 *               visible product pixel (visible pixels are never regenerated);
 *   3. the local engine inpaints the mask (SD-1.5 + edge ControlNet on the visible outline), prompt = the
 *      product's name and function, plain studio background;
 *   4. BiRefNet re-segments the completed object; only its pixels INSIDE the mask are added;
 *   5. validation: the added part must touch the visible product, stay a minority (≤ 60 %), keep the segmenter's
 *      view of the visible part (≥ 85 %) and not worsen agreement with the catalog proportions.
 *
 * Accepted completions are stored as a separate "completed reference" with method/confidence and the estimated
 * share — the added pixels are ESTIMATED visual geometry, not product data. Rejected → the asset is reported for
 * manual review instead of placing a broken cut-out.
 */
import sharp from "sharp";
import { birefnetAlpha } from "./cutout";
import { engineInpaint, workingSize } from "./local-engine";
import type { ProductAsset } from "./product-assets";

export type Completion = {
  ok: boolean;
  png: Buffer | null;
  method: string;
  confidence: number;
  estimatedShare: number; // share of the final silhouette that was estimated
  notes: string[];
  stages?: Record<string, Buffer>;
};

const HANGING = new Set(["pendant_light", "lighting"]);

export async function completeAsset(png: Buffer, asset: Pick<ProductAsset, "hidden">, ctx: { name: string; role: string; functionText: string; expectedAspect: number | null; seed?: number }): Promise<Completion> {
  const meta = await sharp(png).metadata();
  const W = meta.width!, H = meta.height!;
  // A pendant cut at the top is only its cord (trimmed anyway).
  const sides = (asset.hidden?.cutSides ?? []).filter((s) => !(HANGING.has(ctx.role) && s === "top"));
  const pad = { left: 0, top: 0, right: 0, bottom: 0 };
  for (const s of sides) pad[s] = Math.max(16, Math.round((s === "left" || s === "right" ? W : H) * 0.25));
  const CW = W + pad.left + pad.right, CH = H + pad.top + pad.bottom;
  const rgba = await sharp(png).ensureAlpha().raw().toBuffer();
  const alphaOrig = Buffer.alloc(CW * CH);
  const canvas = Buffer.alloc(CW * CH * 3, 255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, j = (y + pad.top) * CW + x + pad.left, a = rgba[i * 4 + 3]! / 255;
    alphaOrig[j] = rgba[i * 4 + 3]!;
    for (let c = 0; c < 3; c++) canvas[j * 3 + c] = Math.round(rgba[i * 4 + c]! * a + 255 * (1 - a));
  }
  // Mask: extension strips (only along the product's span) + occluder boxes, never visible pixels.
  const mask = Buffer.alloc(CW * CH);
  const rect = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = Math.max(0, y0); y < Math.min(CH, y1); y++) for (let x = Math.max(0, x0); x < Math.min(CW, x1); x++) mask[y * CW + x] = 255;
  };
  if (pad.bottom) rect(pad.left, CH - pad.bottom - 2, pad.left + W, CH);
  if (pad.top) rect(pad.left, 0, pad.left + W, pad.top + 2);
  if (pad.left) rect(0, pad.top, pad.left + 2, pad.top + H);
  if (pad.right) rect(CW - pad.right - 2, pad.top, CW, pad.top + H);
  for (const o of asset.hidden?.occluders ?? []) rect(o.x + pad.left - 4, o.y + pad.top - 4, o.x + o.w + pad.left + 4, o.y + o.h + pad.top + 4);
  for (let i = 0; i < CW * CH; i++) if (alphaOrig[i]! > 200) mask[i] = 0;
  let masked = 0;
  for (let i = 0; i < CW * CH; i++) if (mask[i]) masked++;
  if (masked < 50) return { ok: true, png, method: "none (nothing hidden)", confidence: 1, estimatedShare: 0, notes: [] };

  const ws = workingSize(CW, CH, 512);
  const canvasPng = await sharp(canvas, { raw: { width: CW, height: CH, channels: 3 } }).png().toBuffer();
  const res = await engineInpaint({
    image: await sharp(canvasPng).resize(ws.width, ws.height, { fit: "fill" }).png().toBuffer(),
    mask: await sharp(mask, { raw: { width: CW, height: CH, channels: 1 } }).resize(ws.width, ws.height, { fit: "fill" }).png().toBuffer(),
    prompt: `studio product photo of the complete ${ctx.name} (${ctx.functionText}), whole object fully visible, same material and colour, plain white background, centered, sharp focus`,
    negativePrompt: "other objects, second object, people, hands, text, watermark, cropped, cut off, shadow on background, blurry, distorted",
    width: ws.width, height: ws.height, strength: 1, depthScale: 0, edgeScale: 0.5, edgesOutsideMaskOnly: true, steps: 8, guidance: 2, seed: ctx.seed ?? 3,
  });
  const gen = await sharp(res.image).resize(CW, CH, { fit: "fill", kernel: "lanczos3" }).removeAlpha().raw().toBuffer();
  // Visible pixels stay the merchant's; generated pixels only inside the mask.
  const merged = Buffer.from(canvas);
  for (let i = 0; i < CW * CH; i++) if (mask[i]) for (let c = 0; c < 3; c++) merged[i * 3 + c] = gen[i * 3 + c]!;
  const alphaNew = await birefnetAlpha(merged, CW, CH, true);

  let visible = 0, seen = 0, added = 0, touching = 0;
  const finalA = Buffer.from(alphaOrig);
  for (let i = 0; i < CW * CH; i++) {
    if (alphaOrig[i]! > 128) {
      visible++;
      if (alphaNew[i]! > 128) seen++;
    }
    if (mask[i] && alphaNew[i]! > 128) {
      added++;
      finalA[i] = Math.max(finalA[i]!, alphaNew[i]!);
      const x = i % CW, y = (i / CW) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < CW && yy < CH && alphaOrig[yy * CW + xx]! > 128) {
          touching++;
          break;
        }
      }
    }
  }
  const notes: string[] = [];
  const share = added / Math.max(1, visible + added);
  const consistency = seen / Math.max(1, visible);
  if (added < 20) notes.push("nothing was added — the hidden part is probably empty background");
  if (added >= 20 && touching < 5) notes.push("the added part does not connect to the visible product");
  if (share > 0.6) notes.push(`the estimate would be ${Math.round(share * 100)}% of the product — too much invented`);
  if (consistency < 0.85) notes.push(`the completed object no longer matches the visible product (${Math.round(consistency * 100)}%)`);
  // Crop the completed silhouette and compare proportions with the catalog when known.
  let x0 = CW, y0 = CH, x1 = -1, y1 = -1;
  for (let i = 0; i < CW * CH; i++) if (finalA[i]! > 128) {
    const x = i % CW, y = (i / CW) | 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return { ok: false, png: null, method: "sd-inpaint+birefnet", confidence: 0, estimatedShare: 0, notes: ["empty result"] };
  if (ctx.expectedAspect) {
    const before = Math.abs(Math.log(H / W / ctx.expectedAspect)), after = Math.abs(Math.log((y1 - y0 + 1) / (x1 - x0 + 1) / ctx.expectedAspect));
    if (after > before + 0.05) notes.push(`completed proportions moved away from the catalog size (${before.toFixed(2)} → ${after.toFixed(2)})`);
  }
  const ok = added >= 20 && touching >= 5 && share <= 0.6 && consistency >= 0.85 && !notes.some((n) => n.startsWith("completed proportions"));
  const out = Buffer.alloc(CW * CH * 4);
  for (let i = 0; i < CW * CH; i++) {
    out[i * 4] = merged[i * 3]!;
    out[i * 4 + 1] = merged[i * 3 + 1]!;
    out[i * 4 + 2] = merged[i * 3 + 2]!;
    out[i * 4 + 3] = finalA[i]! < 20 ? 0 : finalA[i]!;
  }
  const completed = await sharp(out, { raw: { width: CW, height: CH, channels: 4 } }).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }).png().toBuffer();
  const confidence = ok ? Number((0.9 - share * 0.6) * consistency).toFixed(2) : "0";
  return {
    ok,
    png: ok ? completed : null,
    method: "local SD-1.5 inpaint (amodal completion) + BiRefNet re-segmentation",
    confidence: Number(confidence),
    estimatedShare: Number(share.toFixed(3)),
    notes: ok ? [`${Math.round(share * 100)}% of the silhouette estimated (hidden in the photo) — not product data`] : notes,
    stages: { canvas: canvasPng, mask: await sharp(mask, { raw: { width: CW, height: CH, channels: 1 } }).png().toBuffer(), generated: res.image, completed },
  };
}

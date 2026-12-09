/**
 * Asset quality gate: is a product cut-out a complete, clean silhouette — safe to place in a room?
 *
 *   ok               clean, complete silhouette
 *   needs_completion clean, but part of the product is not in the photo (cut by the photo edge or hidden
 *                    behind another object) → the completion stage estimates the missing part
 *   needs_review     broken: background not removed, ragged/dithered edges, fragments → never placed;
 *                    another authentic photo is tried, else the product is reported for manual review
 *
 * Metrics come from the alpha channel only (no guessing from the product's shape).
 */
import sharp from "sharp";
import type { ProductAsset } from "./product-assets";

export type QualityStatus = "ok" | "needs_completion" | "needs_review";
/** Bump when the rules change: cached verdicts of an older version are re-assessed. */
export const QUALITY_VERSION = 2;
export type AssetQuality = {
  version?: number;
  status: QualityStatus;
  reasons: string[];
  metrics: { straightEdges: number; fill: number; jagged: number; soft: number; fragments: number; detail: number; dominant: number; hiddenShare: number; cutSides: string[] };
};

/** Roles whose silhouette may legitimately fill its bounding box (flat or boxy objects). */
const BOXY = new Set(["wall_art", "mirror", "console", "counter", "fireplace", "sink", "bathroom"]);
/** Roles that may consist of separate pieces (slatted wall art, decor sets). */
const MULTIPART = new Set(["wall_art", "decor", "wall_light"]);

export async function assessQuality(png: Buffer, asset: Pick<ProductAsset, "hidden" | "notes">, role: string): Promise<AssetQuality> {
  const { data: rgba, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const data = Buffer.alloc(W * H);
  for (let i = 0; i < W * H; i++) data[i] = rgba[i * 4 + 3]!;
  // Colour detail of the visible product: a real product photo has texture and shading; a flat single colour
  // means the mask captured a wall/background patch, not the product.
  let ln = 0, ls = 0, lss = 0;
  const hist = new Map<number, number>();
  for (let i = 0; i < W * H; i++) if (data[i]! > 200) {
    const l = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
    ln++; ls += l; lss += l * l;
    const k = ((rgba[i * 4]! >> 4) << 8) | ((rgba[i * 4 + 1]! >> 4) << 4) | (rgba[i * 4 + 2]! >> 4);
    hist.set(k, (hist.get(k) ?? 0) + 1);
  }
  const detail = ln ? Math.sqrt(Math.max(0, lss / ln - (ls / ln) ** 2)) : 0;
  const dominant = ln ? Math.max(...hist.values()) / ln : 1;
  let opaque = 0, soft = 0, perim = 0;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && data[y * W + x]! > 128;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = data[y * W + x]!;
    if (a > 128) {
      opaque++;
      if (!on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1)) perim++;
    }
    if (a > 25 && a < 225) soft++;
  }
  // Connected components (4-neighbour) of the opaque mask on a 2-px grid.
  const G = 2, gw = Math.ceil(W / G), gh = Math.ceil(H / G);
  const seen = new Uint8Array(gw * gh);
  const sizes: number[] = [];
  for (let s = 0; s < gw * gh; s++) {
    if (seen[s] || !on((s % gw) * G, ((s / gw) | 0) * G)) continue;
    let n = 0;
    const st = [s];
    seen[s] = 1;
    while (st.length) {
      const k = st.pop()!;
      n++;
      const kx = k % gw, ky = (k / gw) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = kx + dx, ny = ky + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const j = ny * gw + nx;
        if (!seen[j] && on(nx * G, ny * G)) {
          seen[j] = 1;
          st.push(j);
        }
      }
    }
    sizes.push(n);
  }
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  const fragments = sizes.filter((n) => n / total > 0.03).length;
  const fill = opaque / Math.max(1, W * H);
  const jagged = perim / Math.max(1, 2 * Math.sqrt(Math.PI * opaque)); // 1 = circle; ragged edges ≫ 3
  const softShare = soft / Math.max(1, opaque);
  // Share of the product's box covered by objects in front of it (and not by the product's own pixels).
  let hiddenPx = 0;
  for (const o of asset.hidden?.occluders ?? []) for (let y = Math.max(0, o.y); y < Math.min(H, o.y + o.h); y++) for (let x = Math.max(0, o.x); x < Math.min(W, o.x + o.w); x++) if (!on(x, y)) hiddenPx++;
  const hiddenShare = hiddenPx / Math.max(1, W * H);
  const cutSides = asset.hidden?.cutSides ?? (asset.notes.some((n) => n.includes("touches the photo edge")) ? ["unknown"] : []);
  // Straight opaque runs along the cut-out's box sides: a product outline touches its box in short arcs; a mask that
  // captured the wall/backdrop runs straight along two or more sides (e.g. a pendant cut out with the wall behind it).
  const run = (n: number, f: (i: number) => boolean) => {
    let best = 0, cur = 0;
    for (let i = 0; i < n; i++) {
      cur = f(i) ? cur + 1 : 0;
      if (cur > best) best = cur;
    }
    return best / Math.max(1, n);
  };
  const edges = { top: run(W, (i) => on(i, 0)), bottom: run(W, (i) => on(i, H - 1)), left: run(H, (i) => on(0, i)), right: run(H, (i) => on(W - 1, i)) };
  const straight = Object.entries(edges).filter(([, v]) => v > 0.45);

  const reasons: string[] = [];
  if (fragments > 2 && !MULTIPART.has(role)) reasons.push(`silhouette is in ${fragments} pieces`);
  if (detail < 4 && dominant > 0.85) reasons.push("cut-out is one flat colour with no product detail — the mask captured the background, not the product");
  if (jagged > (MULTIPART.has(role) ? 8 : 4.5)) reasons.push(`ragged outline (×${jagged.toFixed(1)} a smooth shape)`);
  if (softShare > 0.3) reasons.push(`${Math.round(softShare * 100)}% of the mask is uncertain (dithered/soft)`);
  if (fill > 0.93 && !BOXY.has(role)) reasons.push("cut-out fills its whole box — background probably not removed");
  if (!BOXY.has(role) && (straight.length >= 2 || straight.some(([k, v]) => v > 0.75 && !(cutSides as string[]).includes(k))))
    reasons.push(`straight backdrop edges on the ${straight.map(([k]) => k).join(" + ")} side — the mask includes the wall/background`);
  if (hiddenShare > 0.3) reasons.push(`${Math.round(hiddenShare * 100)}% of the product is hidden by other objects`);
  let status: QualityStatus = reasons.length ? "needs_review" : "ok";
  if (status === "ok" && (hiddenShare > 0.04 || cutSides.some((s) => s !== "unknown"))) {
    status = "needs_completion";
    if (hiddenShare > 0.04) reasons.push(`${Math.round(hiddenShare * 100)}% of the product box is hidden behind another object`);
    for (const s of cutSides) if (s !== "unknown") reasons.push(`cut by the photo's ${s} edge`);
  }
  return { status, reasons, version: QUALITY_VERSION, metrics: { straightEdges: straight.length, fill: Number(fill.toFixed(3)), jagged: Number(jagged.toFixed(2)), soft: Number(softShare.toFixed(3)), fragments, detail: Number(detail.toFixed(1)), dominant: Number(dominant.toFixed(2)), hiddenShare: Number(hiddenShare.toFixed(3)), cutSides } };
}

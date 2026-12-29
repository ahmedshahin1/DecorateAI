/**
 * VISUAL VERIFICATION — is the AI picture what the plan says?
 * ==========================================================
 * The layout plan knows every product instance, its position and its size, and the guide picture shows exactly that.
 * So the generated picture is compared with two references, patch by patch (dense-features.ts):
 *   - the empty room  → where nothing is planned, the picture must still look like the room;
 *   - the guide       → where a product is planned, the picture must look like that product, not like the empty room.
 *
 * Checks per planned instance: present, same product (features, colour, pattern, and part by part close up), drawn at about the planned size.
 * Checks for the scene: objects nobody planned (extra or duplicate), room kept.
 *
 * No language model and no self-reported confidence: every verdict comes from measured differences. The thresholds were
 * set on the labelled benchmark pictures (docs/BENCHMARKS.md), good and bad ones, and are not tuned per picture. What the
 * check cannot decide is reported as "uncertain" for a person to look at, never as passed.
 */
import sharp from "sharp";
import { denseFeatures, denseFeaturesReady, patchCos, type DenseFeatures } from "./dense-features";
import type { Rect } from "./placement";

export type VerifyInstance = { key: string; index: number; name: string; role: string; rect: Rect; /** product pixels as drawn in the guide; null = only a staged photo exists, so it could not be drawn */ layer: { input: Buffer; left: number; top: number } | null };
export type InstanceVerdict = "ok" | "missing" | "wrong_product" | "wrong_size" | "uncertain";
export type InstanceCheck = { key: string; index: number; name: string; verdict: InstanceVerdict; likeProduct: number; likeRoom: number; colourShift: number; /** drawn size ÷ planned size (width, height); ±0.2 because it is measured in 13 px patches */ size: [number, number] | null; /** where it was actually drawn, if that could be found */ drawn: Rect | null; /** how much of its surface pattern is left (1 = all), null = a plain piece */ pattern?: number | null; /** close-up likeness of its upper, middle and lower part */ parts?: number[] | null; note: string };
export type ExtraObject = { rect: Rect; area: number; note: string; /** how the change looks: a cast shadow is a smooth, colourless darkening */ look?: { dL: number; dAb: number; edge: number } };
export type RenderVerification = {
  available: boolean;
  passed: boolean;
  requested: number;
  correct: number;
  instances: InstanceCheck[];
  extras: ExtraObject[];
  room: { kept: boolean; similarity: number };
  ms: number;
  reason?: string;
};

/** Thresholds (cosine similarity 0–1, Lab distance). See docs/BENCHMARKS.md → "Verifier calibration". */
export const LIMITS = { presentMargin: 0.05, emptyRoom: 0.6, sameProduct: 0.55, sameUnsure: 0.7, colourWrong: 34, colourUnsure: 24, lampHue: 10, partColour: 35, partShare: 0.1, cutOff: 0.15, patternPlan: 4.5, patternLeft: 0.3, shapeWrong: 0.7, shapeWrongSmall: 0.6, shapeSure: 0.76, shapePart: 0.12, shapeRest: 0.85, smallPiece: 45, extraRoomSim: 0.45, extraMinPatches: 7, sizeLike: 0.62, outline: 14, tooBig: 1.4, tooBigBoth: 1.3, tooSmall: 0.6, shadowEdge: 0.07, shadowColour: 9, shadowTint: 14, shadowPattern: 0.6, besideMinPatches: 16, newEdge: 0.14, newEdgeColour: 5, newEdgePatches: 3, roomKept: 0.7, frameColour: 18, footTint: 13, tint: 17 };

type Grid = { cols: number; rows: number };
const tilesFor = (W: number, H: number) => (W >= H ? { x: 5, y: Math.max(2, Math.round((5 * H) / W)) } : { x: Math.max(2, Math.round((5 * W) / H)), y: 5 });

export const HANGING = /pendant|chandelier|lighting/;

/**
 * Width of a hanging lamp in the result ÷ in the plan, from its outline: the pixels around it that differ from the empty
 * room once the overall light is matched. Its glow on the wall is faint and falls below the limit.
 * Against ten hand-measured lamps the error is ≤ 0.12, with one outlier that was still on the right side of the limit (docs/BENCHMARKS.md).
 */
export async function outlineScale(room: Buffer, guide: Buffer, result: Buffer, r: Rect, W: number, H: number, layer?: VerifyInstance["layer"]): Promise<{ scale: number; drawn: Rect } | null> {
  const c = Math.min(W, H, Math.round(Math.max(r.w, r.h) * 3)), S = 192, k = S / c, edge = 16;
  const at = (a: number, len: number, max: number) => Math.round(Math.min(Math.max(0, a + len / 2 - c / 2), max - c));
  const left = at(r.x, r.w, W), top = at(r.y, r.h, H);
  const px = async (b: Buffer) => { const full = await sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().png({ compressionLevel: 1 }).toBuffer(); return sharp(full).extract({ left, top, width: c, height: c }).resize(S, S, { fit: "fill", kernel: "cubic" }).raw().toBuffer(); };
  const [e, g, x] = await Promise.all([px(room), px(guide), px(result)]);
  const widest = (rows: number[], n: number) => rows.sort((p, q) => q - p).slice(0, n).reduce((m, v) => m + v, 0) / n;
  const width = (a: Buffer): { w: number; box: Rect } => {
    const gain = [0, 1, 2].map((ch) => {
      const l: number[] = [];
      for (let y = 0; y < S; y++) for (let q = 0; q < S; q++) if (y < edge || q < edge || y >= S - edge || q >= S - edge) { const i = (y * S + q) * 3 + ch; l.push((a[i]! + 8) / (e[i]! + 8)); }
      return l.sort((p, q) => p - q)[l.length >> 1]!;
    });
    const diff = new Uint8Array(S * S);
    // The AI redraws window frames and mouldings up to a pixel off; such an edge is still the room, so every pixel may match
    // the room anywhere within that distance (a frame behind the lamp was once measured as part of it: 2.0× instead of 1.2×).
    const near = Math.max(1, Math.round(1.2 * k)), roomLab: number[][] = [];
    for (let i = 0; i < S * S; i++) roomLab.push(toLab(...([0, 1, 2].map((ch) => Math.min(255, Math.max(0, (e[i * 3 + ch]! + 8) * gain[ch]! - 8))) as [number, number, number])));
    for (let i = 0; i < S * S; i++) {
      const p = toLab(a[i * 3]!, a[i * 3 + 1]!, a[i * 3 + 2]!), cx = i % S, cy = (i / S) | 0;
      let same = false;
      for (let v = Math.max(0, cy - near); v <= Math.min(S - 1, cy + near) && !same; v++) for (let u = Math.max(0, cx - near); u <= Math.min(S - 1, cx + near) && !same; u++) {
        const q = roomLab[v * S + u]!;
        same = Math.hypot(p[0] - q[0]!, p[1] - q[1]!, p[2] - q[2]!) <= LIMITS.outline;
      }
      if (!same) diff[i] = 1;
    }
    // Only what is connected to the middle of the planned lamp.
    const seen = new Uint8Array(S * S), q: number[] = [];
    const sx = (r.x - left) * k, sy = (r.y - top) * k, sw = r.w * k, sh = r.h * k;
    for (let y = Math.round(sy + sh * 0.3); y < sy + sh * 0.8; y++) for (let xx = Math.round(sx + sw * 0.35); xx < sx + sw * 0.65; xx++) { const i = y * S + xx; if (y >= 0 && y < S && diff[i] && !seen[i]) { seen[i] = 1; q.push(i); } }
    while (q.length) {
      const i = q.pop()!, xx = i % S, y = (i / S) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = xx + dx, ny = y + dy, j = ny * S + nx; if (nx >= 0 && ny >= 0 && nx < S && ny < S && diff[j] && !seen[j]) { seen[j] = 1; q.push(j); } }
    }
    const n = Math.max(3, Math.round(sh * 0.15));
    let x0 = S, x1 = 0, y0 = S, y1 = 0;
    // Each row from edge to edge: parts of the lamp that have the colour of what is behind it do not make it narrower.
    const rows = Array.from({ length: S }, (_, y) => { const l = seen.subarray(y * S, y * S + S), a = l.indexOf(1); return a < 0 ? 0 : l.lastIndexOf(1) - a + 1; });
    for (let i = 0; i < S * S; i++) if (seen[i]) { const xx = i % S, y = (i / S) | 0; x0 = Math.min(x0, xx); x1 = Math.max(x1, xx + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    const box = { x: Math.round(left + x0 / k), y: Math.round(top + y0 / k), w: Math.round((x1 - x0) / k), h: Math.round((y1 - y0) / k) };
    return { w: widest(rows, n), box };
  };
  const planned = width(g), drawn = width(x), hidden = planned.w < r.w * k * 0.5; // the lamp hardly differs from what is behind it
  if (!drawn.w || (hidden && (!layer || drawn.w < r.w * k * 0.5))) return null; // cannot be measured
  // The planned width is known from the product's own pixels; measured in the picture it is too small in front of a similar colour.
  if (layer) {
    const { data, info } = await sharp(layer.input).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    const rows = Array.from({ length: info.height }, (_, y) => { let m = 0; for (let q = 0; q < info.width; q++) if (data[y * info.width + q]! > 127) m++; return m * k; });
    planned.w = Math.max(planned.w, widest(rows, Math.max(3, Math.round(r.h * 0.15))));
  }
  return { scale: Math.round((drawn.w / planned.w) * 100) / 100, drawn: drawn.box };
}

/** Share of each patch covered by the product's own pixels (0–1). */
async function coverage(inst: VerifyInstance, W: number, H: number, g: Grid): Promise<Float32Array> {
  const layer = inst.layer ?? { input: await sharp({ create: { width: Math.max(1, Math.min(inst.rect.w, W - Math.max(0, inst.rect.x))), height: Math.max(1, Math.min(inst.rect.h, H - Math.max(0, inst.rect.y))), channels: 4, background: "#fff" } }).png().toBuffer(), left: Math.max(0, inst.rect.x), top: Math.max(0, inst.rect.y) };
  const full = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([layer]).png().toBuffer();
  const a = await sharp(full).extractChannel(3).resize(g.cols, g.rows, { fit: "fill", kernel: "cubic" }).raw().toBuffer();
  return Float32Array.from(a, (v) => v / 255);
}

const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export function toLab(r: number, g: number, b: number): [number, number, number] {
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** Angle between two Lab colours on the colour wheel, in degrees (0–180). */
const hueTurn = (p: number[], q: number[]) => { const d = Math.abs(Math.atan2(p[2]!, p[1]!) - Math.atan2(q[2]!, q[1]!)) * (180 / Math.PI); return Math.min(d, 360 - d); };

/** Median Lab colour of the picture under well-covered patches. */
function patchColour(rgb: Buffer, cov: Float32Array, min: number): [number, number, number] | null {
  const l: number[][] = [[], [], []];
  for (let i = 0; i < cov.length; i++) if (cov[i]! >= min) toLab(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!).forEach((v, k) => l[k]!.push(v));
  if (!l[0]!.length) return null;
  return l.map((a) => a.sort((p, q) => p - q)[a.length >> 1]!) as [number, number, number];
}

const full = new WeakMap<Buffer, Promise<Buffer>>();
/** Raw pixels at the working size, decoded once per picture. */
const fullSize = (b: Buffer, W: number, H: number) => { const had = full.get(b) ?? sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer(); full.set(b, had); return had; };
/**
 * CLOSE LOOK at one piece: the planned and the drawn piece are cut out, enlarged to the same size and compared part by part. At full
 * view a small piece is only a few patches wide, so a lamp foot of another shape or another wall light looked "similar enough".
 * Returns the likeness (0–1) of its upper, middle and lower third (1 = too little to see there); null = too little of it is visible.
 * The piece may stand a little beside its place: position and size have their own checks. `drawn` = where a hanging lamp really is:
 * it is cut out there, so a lamp drawn a little larger is still compared part by part.
 */
export async function closeLook(plan: Buffer, got: Buffer, inst: VerifyInstance, front: VerifyInstance[], W: number, H: number, drawnAt?: Rect | null): Promise<[number, number, number] | null> {
  if (!inst.layer) return null;
  const N = 16, r = inst.rect;
  const around = (q: Rect, size: number) => { const side = Math.round(Math.min(W, H, size * 1.3)), pos = (a: number, l: number, m: number) => Math.round(Math.min(Math.max(0, a + l / 2 - side / 2), m - side)); return { left: pos(q.x, q.w, W), top: pos(q.y, q.h, H), width: side, height: side }; };
  const box = around(r, Math.max(r.w, r.h)), side = box.width;
  // Same width as planned after enlarging; the lamp's lower edge is measured, its cord is not part of the lamp.
  const f = drawnAt ? Math.min(1.6, Math.max(0.6, drawnAt.w / r.w)) : 1, there = drawnAt ? around({ x: drawnAt.x, w: drawnAt.w, y: drawnAt.y + drawnAt.h - r.h * f, h: r.h * f }, Math.max(r.w, r.h) * f) : box;
  const crop = async (b: Buffer, box: { left: number; top: number; width: number; height: number }) => sharp(await fullSize(b, W, H), { raw: { width: W, height: H, channels: 3 } }).extract(box).resize(224, 224, { fit: "fill", kernel: "cubic" }).png({ compressionLevel: 1 }).toBuffer();
  const cover = async (l: NonNullable<VerifyInstance["layer"]>) => sharp(await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([l]).png({ compressionLevel: 1 }).toBuffer()).extractChannel(3).extract(box).resize(N, N, { fit: "fill", kernel: "cubic" }).raw().toBuffer();
  const mask = await cover(inst.layer), hidden = await Promise.all(front.filter((f) => f.layer && f.rect.x < box.left + side && f.rect.x + f.rect.w > box.left && f.rect.y < box.top + side && f.rect.y + f.rect.h > box.top).map((f) => cover(f.layer!)));
  const idx = [...mask.keys()].filter((i) => mask[i]! > 128 && !hidden.some((f) => f[i]! > 60));
  if (idx.length < 8) return null;
  const planned = await crop(plan, box), drawn = await denseFeatures(await crop(got, there), 1, 1), top = Math.min(...idx.map((i) => (i / N) | 0)), high = Math.max(...idx.map((i) => (i / N) | 0)) + 1 - top;
  const compare = (want: DenseFeatures, own: number[]): [number, number, number] => {
    let best = -1, at: number[] = [];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      // Every part may also lie one patch beside its place: the same piece seen from a slightly different angle.
      const sim = own.map((i) => {
        const x = (i % N) + dx, y = ((i / N) | 0) + dy;
        let m = -1;
        for (let v = Math.max(0, y - 1); v <= Math.min(N - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(N - 1, x + 1); u++) m = Math.max(m, patchCos(want, i, drawn, v * N + u));
        return m;
      });
      const mean = sim.reduce((a, b) => a + b, 0) / sim.length;
      if (mean > best) { best = mean; at = sim; }
    }
    return [0, 1, 2].map((b) => { const l = at.filter((_, k) => Math.min(2, Math.floor(((((own[k]! / N) | 0) - top + 0.5) / high) * 3)) === b); return l.length < 3 ? 1 : l.reduce((m, v) => m + v, 0) / l.length; }) as [number, number, number];
  };
  const straight = compare(await denseFeatures(planned, 1, 1), idx);
  if (Math.min(...straight) >= LIMITS.shapeSure) return straight;
  // The same piece turned the other way round is as good.
  const turned = compare(await denseFeatures(await sharp(planned).flop().png({ compressionLevel: 1 }).toBuffer(), 1, 1), idx.map((i) => ((i / N) | 0) * N + (N - 1 - (i % N))));
  return Math.min(...turned) > Math.min(...straight) ? turned : straight;
}
/**
 * What the close look says about the shape; null = nothing against it. From 271 pieces of the old test pictures: lamps, wall lights and
 * a chair of another shape had a worst part of 0.33–0.69, right pieces 0.71 and more, tiny right lamps 0.61. A lamp with a plain ball
 * for a foot: 0.91 / 0.87 / 0.73.
 */
export function shapeVerdict(parts: [number, number, number], shortSide: number): { verdict: "wrong_product" | "uncertain"; note: string } | null {
  const worst = Math.min(...parts), sure = Math.max(...parts.filter((v) => v < 1));
  if (worst < (shortSide < LIMITS.smallPiece ? LIMITS.shapeWrongSmall : LIMITS.shapeWrong)) return { verdict: "wrong_product", note: "its shape is different from the product photo" };
  if (worst < LIMITS.shapeSure && sure > LIMITS.shapeRest && sure - worst > LIMITS.shapePart) return { verdict: "wrong_product", note: "a part of it has another shape than in the product photo" };
  return worst < LIMITS.shapeWrong ? { verdict: "uncertain", note: "too small to be sure that it is the same product" } : null;
}

const PART = 48; // samples along the longer side of the product
/**
 * Largest single part of a product (share of its visible area) whose colour differs from the planned picture, after the
 * overall change of light is taken out. The median colour cannot see one wrong part: a black table with a white top.
 * Every sample may match any planned colour close by, so small shifts do not count; the mirrored product is as good.
 * lamp: switching it on makes parts lighter or warmer, never much darker, so only darker parts count (a white foot drawn black).
 */
export function wrongPart(guide: Buffer, result: Buffer, visible: (i: number) => boolean, r: Rect, W: number, H: number, lamp = false): number {
  const w = r.w >= r.h ? PART : Math.max(8, Math.round((PART * r.w) / r.h)), h = r.h >= r.w ? PART : Math.max(8, Math.round((PART * r.h) / r.w));
  const plan: (number[] | null)[] = [], got: number[][] = [];
  const at = (b: Buffer, i: number) => toLab(b[i * 3]!, b[i * 3 + 1]!, b[i * 3 + 2]!);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = Math.round(r.x + ((x + 0.5) * r.w) / w), py = Math.round(r.y + ((y + 0.5) * r.h) / h), inside = px >= 0 && py >= 0 && px < W && py < H, i = py * W + px;
    plan.push(inside && visible(i) ? at(guide, i) : null);
    got.push(inside ? at(result, i) : [0, 0, 0]);
  }
  const share = (want: (number[] | null)[]) => {
    const idx = plan.map((a, i) => (a && want[i] ? i : -1)).filter((i) => i >= 0);
    if (idx.length < 60) return 0; // too little of it is visible
    const light = [0, 1, 2].map((q) => idx.map((i) => got[i]![q]! - want[i]![q]!).sort((a, b) => a - b)[idx.length >> 1]!);
    const dark = Math.min(15, Math.max(-15, light[0]!)); // a darker room, not a darker lamp
    const bad = new Set(idx.filter((i) => {
      const x = i % w, y = (i / w) | 0;
      for (let v = Math.max(0, y - 4); v <= Math.min(h - 1, y + 4); v++) for (let u = Math.max(0, x - 4); u <= Math.min(w - 1, x + 4); u++) {
        const a = want[v * w + u];
        if (a && (lamp ? a[0]! + dark - got[i]![0]! : Math.hypot(...[0, 1, 2].map((q) => got[i]![q]! - a[q]! - light[q]!))) <= LIMITS.partColour) return false;
      }
      return true;
    }));
    let top = 0;
    for (const s of bad) {
      const queue = [s];
      let size = 0;
      bad.delete(s);
      while (queue.length) {
        const i = queue.pop()!, x = i % w;
        size++;
        for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (bad.delete(j)) queue.push(j);
      }
      top = Math.max(top, size);
    }
    return top / idx.length;
  };
  return Math.min(share(plan), share(plan.map((_, i) => plan[((i / w) | 0) * w + (w - 1 - (i % w))]!)));
}

/**
 * Median colour change (Lab) of one zone of a piece: the outer rim (a mirror's frame; its glass may show anything) or the lower
 * third (a lamp's foot, which does not light up). The colour of the whole piece hides both: a beige frame drawn as brown wood and a
 * light grey foot drawn honey-coloured both passed. null = the zone is too small to judge.
 */
export function zoneColour(guide: Buffer, result: Buffer, visible: (i: number) => boolean, r: Rect, W: number, H: number, zone: "rim" | "foot"): [number, number, number] | null {
  const band = Math.max(2, Math.round(Math.min(r.w, r.h) * 0.12)), diff: number[][] = [[], [], []], plan: number[][] = [[], [], []];
  const seen = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && visible(y * W + x);
  const edge = (x: number, y: number, e: number) => !seen(x - e, y) || !seen(x + e, y) || !seen(x, y - e) || !seen(x, y + e);
  for (let y = Math.max(0, zone === "foot" ? Math.floor(r.y + r.h * 0.67) : r.y); y < Math.min(H, r.y + r.h); y++) for (let x = Math.max(0, r.x); x < Math.min(W, r.x + r.w); x++) {
    if (!seen(x, y) || edge(x, y, 2) || (zone === "rim" && !edge(x, y, band))) continue; // the outermost pixels are mixed with the room
    const i = (y * W + x) * 3, a = toLab(guide[i]!, guide[i + 1]!, guide[i + 2]!), b = toLab(result[i]!, result[i + 1]!, result[i + 2]!);
    for (let q = 0; q < 3; q++) { plan[q]!.push(a[q]!); diff[q]!.push(b[q]!); }
  }
  if (plan[0]!.length < 30) return null;
  const mid = (l: number[]) => l.sort((x, y) => x - y)[l.length >> 1]!;
  return [0, 1, 2].map((q) => mid(diff[q]!) - mid(plan[q]!)) as [number, number, number];
}

/**
 * How much of the fine surface pattern (speckles, ribs, veins) the drawn piece still has, compared with the planned picture: mean
 * difference in lightness to the 7×7 px around, inside the piece. The model sometimes draws a speckled grey lamp as a smooth one.
 * null = the product is plain or too small.
 */
export function patternLeft(plan: Buffer, got: Buffer, visible: (i: number) => boolean, r: Rect, W: number, H: number): number | null {
  const R = 3, m = Math.max(R, Math.round(Math.min(r.w, r.h) * 0.12)), x0 = Math.max(m, r.x), y0 = Math.max(m, r.y), x1 = Math.min(W - m, r.x + r.w), y1 = Math.min(H - m, r.y + r.h);
  const at: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * W + x; if ([i, i - m, i + m, i - m * W, i + m * W].every(visible)) at.push(i); }
  if (at.length < 60) return null;
  const rough = (b: Buffer) => {
    const L = new Float32Array(W * H).fill(-1), light = (i: number) => (L[i]! >= 0 ? L[i]! : (L[i] = toLab(b[i * 3]!, b[i * 3 + 1]!, b[i * 3 + 2]!)[0]));
    let sum = 0;
    for (const i of at) { let t = 0; for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) t += light(i + v * W + u); sum += Math.abs(light(i) - t / 49); }
    return sum / at.length;
  };
  const p = rough(plan);
  return p < LIMITS.patternPlan ? null : rough(got) / p;
}

type Look = { dL: number; dAb: number; edge: number };
/**
 * How the changed patches differ from the empty room: median lightness change, median colour change and the 97th
 * percentile of the gradient of log(result ÷ room). Light and shadow multiply the surface smoothly; a new object brings
 * its own edges. Measured only inside the patches, so a planned product next to them does not count.
 */
const C = 12; // 12 px per patch
const lookPixels = (b: Buffer, g: Grid) => sharp(b).resize(g.cols * C, g.rows * C, { fit: "fill" }).removeAlpha().blur(1.1).raw().toBuffer();
function changeLook(a: Buffer, b: Buffer, comp: number[], g: Grid): Look {
  const W = g.cols * C;
  const L = (d: Buffer, k: number) => toLab(d[k * 3]!, d[k * 3 + 1]!, d[k * 3 + 2]!);
  const dL: number[] = [], dAb: number[] = [], grad: number[] = [];
  const ratio = (k: number) => Math.log((L(b, k)[0] + 6) / (L(a, k)[0] + 6));
  for (const i of comp) {
    const x0 = (i % g.cols) * C, y0 = ((i / g.cols) | 0) * C;
    for (let y = y0 + 2; y < y0 + C - 2; y += 2) for (let x = x0 + 2; x < x0 + C - 2; x += 2) {
      const k = y * W + x, p = L(a, k), q = L(b, k);
      // A shadow darkens a coloured floor and takes the same share of its colour, so colour is compared after scaling.
      const f = Math.min(1.5, Math.max(0.3, (q[0] + 6) / (p[0] + 6)));
      dL.push(q[0] - p[0]); dAb.push(Math.hypot(q[1] - p[1] * f, q[2] - p[2] * f));
      grad.push(Math.hypot(ratio(k + 2) - ratio(k - 2), ratio(k + 2 * W) - ratio(k - 2 * W)));
    }
  }
  const at = (l: number[], f: number) => l.sort((m, n) => m - n)[Math.min(l.length - 1, Math.floor(l.length * f))] ?? 0;
  return { dL: Math.round(at(dL, 0.5)), dAb: Math.round(at(dAb, 0.5) * 10) / 10, edge: Math.round(at(grad, 0.97) * 1000) / 1000 };
}
/**
 * Light or shadow, not an object: smooth and colourless; or a plain darkening whose edges are only the floor's own pattern
 * (boards, tiles). Right next to a product a stronger pattern is accepted, because that is where its shadow falls.
 */
export const isLighting = (l: Look, nextToProduct: boolean) =>
  (l.edge < LIMITS.shadowEdge && l.dAb < LIMITS.shadowColour) ||
  (l.dL <= -4 && l.dL >= -40 && l.dAb < LIMITS.shadowTint && l.edge < (nextToProduct ? LIMITS.shadowPattern : LIMITS.shadowPattern / 2));

/**
 * A small object inside a patch of light (a lamp nobody asked for, with its glow on the wall) is lost in the average of the whole
 * patch. Light and shadow on a plain surface are soft: sharp new edges with another colour, where the room was plain, are an object.
 */
export function objectInLight(a: Buffer, b: Buffer, comp: number[], g: Grid): number[] {
  const W = g.cols * C, L = (d: Buffer, k: number) => toLab(d[k * 3]!, d[k * 3 + 1]!, d[k * 3 + 2]!);
  const log = (d: Buffer, k: number) => Math.log(L(d, k)[0] + 6);
  const slope = (d: Buffer, k: number) => Math.hypot(log(d, k + 2) - log(d, k - 2), log(d, k + 2 * W) - log(d, k - 2 * W));
  const at = (l: number[], f: number) => l.sort((m, n) => m - n)[Math.floor(l.length * f)] ?? 0;
  const hit = comp.filter((i) => {
    const x0 = (i % g.cols) * C, y0 = ((i / g.cols) | 0) * C, was: number[] = [], is: number[] = [], colour: number[] = [];
    for (let y = y0 + 1; y < y0 + C - 1; y += 2) for (let x = x0 + 1; x < x0 + C - 1; x += 2) {
      if (x < 2 || y < 2 || x > W - 3 || y > g.rows * C - 3) continue;
      const k = y * W + x, p = L(a, k), q = L(b, k);
      was.push(slope(a, k)); is.push(slope(b, k)); colour.push(Math.hypot(q[1] - p[1], q[2] - p[2]));
    }
    return at(was, 0.85) < 0.03 && at(is, 0.85) >= LIMITS.newEdge && at(colour, 0.5) >= LIMITS.newEdgeColour;
  });
  return hit.length >= LIMITS.newEdgePatches ? hit : [];
}

/**
 * How much of a planned piece's height is missing at its top or bottom, because the picture shows the bare room there: a lamp
 * that is too short, a pendant without its upper part. Only places where the piece differs clearly from the room behind it
 * count, and not its rim (small shifts are allowed). null = the piece looks too much like the room to tell.
 */
export function cutOff(room: Buffer, plan: Buffer, got: Buffer, on: (i: number) => boolean, free: (i: number) => boolean, r: Rect, W: number, H: number): number | null {
  const lab = (b: Buffer, i: number, gain: number[]) => toLab(...([0, 1, 2].map((c) => Math.min(255, Math.max(0, (b[i * 3 + c]! + 8) * gain[c]! - 8))) as [number, number, number]));
  // Light around the piece, in the plan and in the picture, compared with the room photo.
  const m = Math.max(12, Math.round(Math.max(r.w, r.h) * 0.4)), x0 = Math.max(0, r.x - m), x1 = Math.min(W, r.x + r.w + m), y0 = Math.max(0, r.y - m), y1 = Math.min(H, r.y + r.h + m);
  const gainOf = (b: Buffer) => [0, 1, 2].map((c) => { const l: number[] = []; for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = y * W + x; if (free(i)) l.push((b[i * 3 + c]! + 8) / (room[i * 3 + c]! + 8)); } return l.length > 20 ? l.sort((p, q) => p - q)[l.length >> 1]! : 1; });
  const gp = gainOf(plan), gg = gainOf(got), none = [1, 1, 1], rim = Math.max(2, Math.round(Math.min(r.w, r.h) * 0.08));
  const far = (p: number[], q: number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
  // A pale piece in front of a pale wall has the wall's colour, but it still has an outline on both sides that the empty room
  // does not have. (On one side only: the cord of a lamp.)
  const step = (b: Buffer, x: number, y: number) => far(lab(b, y * W + x - 3, none), lab(b, y * W + x + 3, none));
  const outlined = (y: number) => {
    let left = false, right = false;
    for (let x = Math.max(6, r.x - 4); x < Math.min(W - 6, r.x + r.w + 4); x++) {
      if (free(y * W + x - 3) === free(y * W + x + 3) || step(got, x, y) <= 4 + Math.max(step(room, x - 2, y), step(room, x, y), step(room, x + 2, y))) continue;
      if (x < r.x + r.w / 2) left = true; else right = true;
    }
    return left && right;
  };
  let all = 0, seen = 0;
  const rows: (number | null)[] = []; // share of bare places per row; null = nothing to see in this row
  for (let y = Math.max(rim, r.y); y < Math.min(H - rim, r.y + r.h); y += 2) {
    let n = 0, bare = 0, here = 0;
    for (let x = Math.max(rim, r.x); x < Math.min(W - rim, r.x + r.w); x += 2) {
      const i = y * W + x;
      if (!on(i) || !on(i - rim) || !on(i + rim) || !on(i - rim * W) || !on(i + rim * W)) continue;
      here++;
      if (far(lab(plan, i, none), lab(room, i, gp)) < 16) continue;
      n++;
      if (far(lab(got, i, none), lab(room, i, gg)) < 8) bare++;
    }
    all += here; seen += n;
    if (here) rows.push(n >= 2 && n >= here * 0.4 ? (outlined(y) ? 0 : bare / n) : null);
  }
  if (seen < 20 || seen < all * 0.3) return null;
  // Rows that cannot be judged do not end the run, but they do not count as missing either.
  const run = (l: (number | null)[]) => { let bare = 0; for (const v of l) { if (v !== null && v < 0.8) break; if (v !== null) bare++; } return bare / l.length; };
  return Math.max(run(rows), run([...rows].reverse()));
}

/** Groups of neighbouring flagged patches. */
export function components(flag: Uint8Array, g: Grid): number[][] {
  const seen = new Uint8Array(flag.length), out: number[][] = [];
  for (let s = 0; s < flag.length; s++) {
    if (!flag[s] || seen[s]) continue;
    const q = [s], comp: number[] = [];
    seen[s] = 1;
    while (q.length) {
      const i = q.pop()!;
      comp.push(i);
      const x = i % g.cols, y = (i / g.cols) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx, ny = y + dy, j = ny * g.cols + nx;
        if (nx < 0 || ny < 0 || nx >= g.cols || ny >= g.rows || seen[j] || !flag[j]) continue;
        seen[j] = 1;
        q.push(j);
      }
    }
    out.push(comp);
  }
  return out;
}

/**
 * Drawn size ÷ planned size: grow from the planned place over neighbouring patches that look like this product (nearest
 * product patch) and not like the room, and compare the extent with the plan. Shadows do not look like the product, so they
 * do not count. The plan is measured the same way, so half-covered edge patches and parts hidden behind other products cancel out.
 */
function drawnSize(o: { fx: DenseFeatures; fg: DenseFeatures; fr: DenseFeatures; cov: Float32Array; mine: (i: number) => boolean; taken: (i: number) => boolean }): { size: [number, number]; got: number[] } | null {
  const { cols, rows } = o.fx, core: number[] = [], plan: number[] = [];
  for (let i = 0; i < cols * rows; i++) if (o.cov[i]! >= 0.35 && o.mine(i)) { plan.push(i); if (o.cov[i]! >= 0.7) core.push(i); }
  if (plan.length < 4) return null;
  const src = core.length >= 3 ? core : plan;
  const extent = (f: DenseFeatures) => {
    const room = (i: number) => patchCos(f, i, o.fr, i);
    const seen = new Uint8Array(cols * rows), q = plan.filter((i) => room(i) < 0.6), got = [...q];
    q.forEach((i) => { seen[i] = 1; });
    while (q.length) {
      const i = q.pop()!, x = i % cols, y = (i / cols) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx, ny = y + dy, j = ny * cols + nx;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || seen[j]) continue;
        seen[j] = 1;
        if (o.taken(j) || room(j) >= 0.5) continue;
        let like = 0;
        for (const c of src) like = Math.max(like, patchCos(f, j, o.fg, c));
        if (like < LIMITS.sizeLike) continue;
        got.push(j); q.push(j);
      }
    }
    if (!got.length) return null;
    const xs = got.map((i) => i % cols), ys = got.map((i) => (i / cols) | 0);
    return { got, w: Math.max(...xs) - Math.min(...xs) + 1, h: Math.max(...ys) - Math.min(...ys) + 1 };
  };
  const a = extent(o.fx), b = extent(o.fg);
  return a && b ? { got: a.got, size: [Math.round((a.w / b.w) * 100) / 100, Math.round((a.h / b.h) * 100) / 100] } : null;
}

export async function verifyRender(o: { room: Buffer; guide: Buffer; result: Buffer; width: number; height: number; instances: VerifyInstance[]; debug?: (d: Record<string, unknown>) => void }): Promise<RenderVerification> {
  const t0 = Date.now();
  const empty = { requested: o.instances.length, correct: 0, instances: [], extras: [], room: { kept: true, similarity: 0 } };
  if (!denseFeaturesReady()) return { available: false, passed: false, ...empty, ms: 0, reason: "the checking model is not installed" };
  const { width: W, height: H } = o;
  const t = tilesFor(W, H);
  const [fr, fg, fx] = [await denseFeatures(o.room, t.x, t.y), await denseFeatures(o.guide, t.x, t.y), await denseFeatures(o.result, t.x, t.y)] as [DenseFeatures, DenseFeatures, DenseFeatures];
  const g: Grid = { cols: fr.cols, rows: fr.rows };
  const n = g.cols * g.rows;
  const simRoom = new Float32Array(n), simGuide = new Float32Array(n);
  for (let i = 0; i < n; i++) { simRoom[i] = patchCos(fx, i, fr, i); simGuide[i] = patchCos(fx, i, fg, i); }
  const small = (b: Buffer) => sharp(b).resize(g.cols, g.rows, { fit: "fill", kernel: "cubic" }).removeAlpha().raw().toBuffer();
  const [cg, cx] = await Promise.all([small(o.guide), small(o.result)]);

  const covs = await Promise.all(o.instances.map((i) => coverage(i, W, H, g)));
  // Nearer products cover farther ones: a patch belongs to the last-drawn (nearest) product. The caller passes them far → near.
  const owner = new Int16Array(n).fill(-1);
  covs.forEach((c, k) => { for (let i = 0; i < n; i++) if (c[i]! >= 0.35) owner[i] = k; });

  const grown = new Uint8Array(n); // patches that belong to a product although the plan did not cover them
  const sizes = await Promise.all(o.instances.map(async (inst, k): Promise<{ size: [number, number]; drawn: Rect } | null> => {
    const d = drawnSize({ fx, fg, fr, cov: covs[k]!, mine: (i) => owner[i] === k, taken: (i) => owner[i]! >= 0 && owner[i] !== k });
    d?.got.forEach((i) => { grown[i] = 1; });
    // Hanging lamps are only a few patches wide, too few to measure; they stand free in the air, so their outline can be used.
    if (HANGING.test(inst.role)) { const x = await outlineScale(o.room, o.guide, o.result, inst.rect, W, H, inst.layer); return x && { size: [x.scale, 1], drawn: x.drawn }; }
    if (!d) return null;
    const xs = d.got.map((i) => i % g.cols), ys = d.got.map((i) => (i / g.cols) | 0), x0 = Math.min(...xs), y0 = Math.min(...ys);
    return { size: d.size, drawn: { x: Math.round((x0 * W) / g.cols), y: Math.round((y0 * H) / g.rows), w: Math.round(((Math.max(...xs) + 1 - x0) * W) / g.cols), h: Math.round(((Math.max(...ys) + 1 - y0) * H) / g.rows) } };
  }));

  // Mirrors are left out: they show the room.
  const pixels = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().blur(1).raw().toBuffer();
  const [planPx, gotPx, roomPx] = await Promise.all([pixels(o.guide), pixels(o.result), pixels(o.room)]);
  const masks = await Promise.all(o.instances.map(async (inst) => inst.layer ? sharp(await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([inst.layer]).png().toBuffer()).extractChannel(3).raw().toBuffer() : null));
  const visible = (k: number) => (i: number) => masks[k]![i]! > 200 && !masks.some((m, j) => j > k && m && m[i]! > 60);
  const parts = o.instances.map((inst, k) => masks[k] && inst.role !== "mirror" ? wrongPart(planPx, gotPx, visible(k), inst.rect, W, H, /lamp|light|chandelier/.test(inst.role)) : 0);
  const missing = o.instances.map((inst, k) => (masks[k] ? cutOff(roomPx, planPx, gotPx, visible(k), (i) => !masks.some((m) => m && m[i]! > 20), inst.rect, W, H) : null));

  const sharpPx = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer(), [planSharp, gotSharp] = await Promise.all([sharpPx(o.guide), sharpPx(o.result)]);
  const zones = o.instances.map((inst, k) => (!masks[k] ? null : inst.role === "mirror" ? zoneColour(planPx, gotPx, visible(k), inst.rect, W, H, "rim") : /table_lamp|floor_lamp/.test(inst.role) ? zoneColour(planPx, gotPx, visible(k), inst.rect, W, H, "foot") : null));
  const patterns = o.instances.map((inst, k) => (masks[k] && inst.role !== "mirror" ? patternLeft(planSharp, gotSharp, visible(k), inst.rect, W, H) : null));

  // One after the other: each look is a run of the same model.
  const looks: ([number, number, number] | null)[] = [];
  for (const [k, inst] of o.instances.entries()) looks.push(await closeLook(o.guide, o.result, inst, o.instances.slice(k + 1), W, H, HANGING.test(inst.role) ? sizes[k]?.drawn : null));

  const checks: InstanceCheck[] = o.instances.map((inst, k) => {
    const cov = covs[k]!.map((v, i) => (owner[i] === k ? v : 0));
    let w = 0, sg = 0, sr = 0;
    for (let i = 0; i < n; i++) if (cov[i]! >= 0.35) { w += cov[i]!; sg += cov[i]! * simGuide[i]!; sr += cov[i]! * simRoom[i]!; }
    const base = { key: inst.key, index: inst.index, name: inst.name };
    if (!w) return { ...base, verdict: "uncertain", likeProduct: 0, likeRoom: 0, colourShift: 0, size: null, drawn: null, note: "too small or hidden to check" };
    sg /= w; sr /= w;
    const a = patchColour(cg, cov, 0.8) ?? patchColour(cg, cov, 0.35)!, b = patchColour(cx, cov, 0.8) ?? patchColour(cx, cov, 0.35)!;
    // Lamps may be switched on and the room light changes brightness, so lightness counts a third of hue.
    const colourShift = Math.hypot((a[0] - b[0]) / 3, a[1] - b[1], a[2] - b[2]);
    const r = { ...base, likeProduct: Math.round(sg * 100) / 100, likeRoom: Math.round(sr * 100) / 100, colourShift: Math.round(colourShift), size: sizes[k]?.size ?? null, drawn: sizes[k]?.drawn ?? null, pattern: patterns[k] === null ? null : Math.round(patterns[k]! * 100) / 100, parts: looks[k]?.map((v) => Math.round(v * 100) / 100) ?? null };
    if (!inst.layer) // no clean product picture to compare with: presence only, the design is for a person to check
      return sr > LIMITS.emptyRoom ? { ...r, verdict: "missing", note: "the place planned for it still looks like the empty room" } : { ...r, verdict: "uncertain", note: "something stands there; this product has only a staged photo, so its design was not checked" };
    if (sg < sr + LIMITS.presentMargin) return { ...r, verdict: "missing", note: "the place planned for it still looks like the empty room" };
    if (sg < LIMITS.sameProduct) return { ...r, verdict: "wrong_product", note: "something stands there, but it does not look like the product" };
    // A switched-on lamp may be lighter or stronger in colour, but a coloured shade keeps its kind of colour: right lamps turned
    // the hue by 0–5°, terracotta drawn amber or pale yellow by 15–49° (24 benchmark pictures).
    if (HANGING.test(inst.role) && Math.hypot(a[1], a[2]) >= 15 && hueTurn(a, b) > LIMITS.lampHue) return { ...r, verdict: "wrong_product", note: "its colour is different from the product photo" };
    if (colourShift > LIMITS.colourWrong) return { ...r, verdict: "wrong_product", note: "its colour is different from the product photo" };
    // Right products: at most 3 % of their area (about 200 checked), a black table drawn with a white top 21 %. Lamps: right ones
    // at most 1 %, a white foot drawn black 66 %.
    if (parts[k]! > LIMITS.partShare) return { ...r, verdict: "wrong_product", note: "a part of it has a different colour than in the product photo" };
    // Right frames change by at most 9 (18 checked), a beige one drawn as brown wood by 32.
    const zone = zones[k];
    if (zone && inst.role === "mirror" && Math.hypot(...zone) > LIMITS.frameColour) return { ...r, verdict: "wrong_product", note: "its frame has a different colour than in the product photo" };
    // Right pieces keep at least 45 % of their pattern (160 checked), a speckled lamp drawn smooth 13 %.
    if (r.pattern !== null && r.pattern < LIMITS.patternLeft) return { ...r, verdict: "wrong_product", note: "its surface pattern is missing" };
    const scale = r.size ?? [];
    // Pieces a few patches wide: one patch of error is a large share, so the limit is wider for them (not for lamps, see outlineScale).
    const wide = Math.max(2, Math.round((inst.rect.w / W) * g.cols));
    if (scale.some((x) => x > (HANGING.test(inst.role) ? LIMITS.tooBig : Math.max(LIMITS.tooBig, 1 + 1.7 / wide)))) return { ...r, verdict: "wrong_size", note: `drawn about ${Math.max(...scale).toFixed(1)}× its real size` };
    // Too large in both directions is hardly a measuring error: right pieces reach 1.26 together (220 checked), a table drawn 1.4× had 1.34.
    if (scale.length === 2 && Math.sqrt(scale[0]! * scale[1]!) > LIMITS.tooBigBoth) return { ...r, verdict: "wrong_size", note: `drawn about ${Math.sqrt(scale[0]! * scale[1]!).toFixed(1)}× its real size` };
    // Right pieces lack at most 8 % of their height (300 checked), a lamp drawn too short 22 %, a pendant without its upper part 31 %.
    if (missing[k] !== null && missing[k]! > LIMITS.cutOff) return { ...r, verdict: "wrong_size", note: `about ${Math.round(missing[k]! * 100)} % of its height is missing` };
    if (scale.some((x) => x < LIMITS.tooSmall)) return { ...r, verdict: "wrong_size", note: `drawn about ${Math.min(...scale).toFixed(1)}× its real size` };
    const shape = looks[k] ? shapeVerdict(looks[k]!, Math.min(inst.rect.w, inst.rect.h)) : null;
    if (shape) return { ...r, ...shape };
    // Small wall lights of another shape reached 0.58, 0.63 and 0.64; right products 0.71 and more (one tiny pendant 0.66).
    if (sg < LIMITS.sameUnsure) return { ...r, verdict: "uncertain", note: "too small or too different to be sure that it is the same product" };
    if (colourShift > LIMITS.colourUnsure) return { ...r, verdict: "uncertain", note: "its colour may differ from the product photo" };
    // Right feet change their tint by at most 10 (40 lamps), a light grey one drawn honey-coloured by 16.
    if (zone && inst.role !== "mirror" && Math.hypot(zone[1], zone[2]) > LIMITS.footTint) return { ...r, verdict: "uncertain", note: "the colour of its foot may differ from the product photo" };
    // Pieces that give no light keep their tint: right ones changed it by at most 13 (220 checked), a navy pattern drawn brown by 17.
    if (!/lamp|light|chandelier|mirror/.test(inst.role) && Math.hypot(a[1] - b[1], a[2] - b[2]) > LIMITS.tint) return { ...r, verdict: "uncertain", note: "its colour may differ from the product photo" };
    return { ...r, verdict: "ok", note: "" };
  });

  // Anything that no longer looks like the room, away from the planned products. `near` = the product itself (plus one
  // patch of mixed content); `beside` = where its shadow falls: checked too, but a plain darkening is allowed there.
  const near = new Uint8Array(n), beside = new Uint8Array(n);
  const spread = (to: Uint8Array, x: number, y: number, l: number, r: number, up: number, down: number) => {
    for (let ny = Math.max(0, y - up); ny <= Math.min(g.rows - 1, y + down); ny++) for (let nx = Math.max(0, x - l); nx <= Math.min(g.cols - 1, x + r); nx++) to[ny * g.cols + nx] = 1;
  };
  covs.forEach((c) => { for (let i = 0; i < n; i++) if (c[i]! > 0.05) { const x = i % g.cols, y = (i / g.cols) | 0; spread(near, x, y, 1, 1, 1, 1); spread(beside, x, y, 6, 6, 2, 6); } });
  // A hanging lamp's cord runs up to the ceiling.
  o.instances.forEach((inst) => {
    if (!HANGING.test(inst.role)) return;
    const cx0 = Math.floor(((inst.rect.x + inst.rect.w * 0.3) / W) * g.cols), cx1 = Math.ceil(((inst.rect.x + inst.rect.w * 0.7) / W) * g.cols);
    for (let y = 0; y < (inst.rect.y / H) * g.rows; y++) for (let x = Math.max(0, cx0 - 1); x <= Math.min(g.cols - 1, cx1 + 1); x++) near[y * g.cols + x] = 1;
  });
  const flag = new Uint8Array(n);
  let rs = 0, rn = 0;
  for (let i = 0; i < n; i++) {
    if (near[i] || grown[i]) continue;
    if (!beside[i]) { rs += simRoom[i]!; rn++; }
    if (simRoom[i]! < LIMITS.extraRoomSim) flag[i] = 1;
  }
  const px = W / g.cols, py = H / g.rows;
  const extras: ExtraObject[] = [];
  const lighting: ExtraObject[] = [];
  const found = components(flag, g).map((c) => ({ c, touching: c.filter((i) => beside[i]).length * 2 >= c.length }));
  const [pa, pb] = await Promise.all([lookPixels(o.room, g), lookPixels(o.result, g)]);
  const boxOf = (c: number[]) => {
    const xs = c.map((i) => i % g.cols), ys = c.map((i) => (i / g.cols) | 0);
    const x0 = Math.min(...xs), x1 = Math.max(...xs) + 1, y0 = Math.min(...ys), y1 = Math.max(...ys) + 1;
    return { x: Math.round(x0 * px), y: Math.round(y0 * py), w: Math.round((x1 - x0) * px), h: Math.round((y1 - y0) * py) };
  };
  // One patch more on every side: the edges are found, not the whole object.
  const around = (c: number[]) => c.flatMap((i) => { const x = i % g.cols, y = (i / g.cols) | 0; return [Math.max(0, y - 1) * g.cols + Math.max(0, x - 1), Math.min(g.rows - 1, y + 1) * g.cols + Math.min(g.cols - 1, x + 1)]; });
  for (const { c, touching } of found.filter((x) => x.c.length >= (x.touching ? LIMITS.besideMinPatches : LIMITS.extraMinPatches))) {
    const look = changeLook(pa, pb, c, g);
    const light = isLighting(look, touching);
    (light ? lighting : extras).push({ rect: boxOf(c), area: c.length, look, note: light ? "light or shadow" : "something here is not in the plan" });
    const small = light ? objectInLight(pa, pb, c, g) : [];
    if (small.length) extras.push({ rect: boxOf(around(small)), area: small.length, look: changeLook(pa, pb, small, g), note: "something here is not in the plan" });
  }
  const similarity = rn ? rs / rn : 1;
  o.debug?.({ simRoom, simGuide, near, lighting, grid: g });
  const correct = checks.filter((c) => c.verdict === "ok").length;
  const room = { kept: similarity >= LIMITS.roomKept, similarity: Math.round(similarity * 100) / 100 };
  return { available: true, passed: correct === checks.length && !extras.length && room.kept, requested: checks.length, correct, instances: checks, extras, room, ms: Date.now() - t0 };
}

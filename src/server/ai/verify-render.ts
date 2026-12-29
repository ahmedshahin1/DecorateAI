/**
 * VISUAL VERIFICATION — is the AI picture what the plan says?
 * ==========================================================
 * The layout plan knows every product instance, its position and its size, and the guide picture shows exactly that.
 * So the generated picture is compared with two references, patch by patch (dense-features.ts):
 *   - the empty room  → where nothing is planned, the picture must still look like the room;
 *   - the guide       → where a product is planned, the picture must look like that product, not like the empty room.
 *
 * Checks per planned instance: present, same product (features + colour), about the planned size/position.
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
export type InstanceVerdict = "ok" | "missing" | "wrong_product" | "uncertain";
export type InstanceCheck = { key: string; index: number; name: string; verdict: InstanceVerdict; likeProduct: number; likeRoom: number; colourShift: number; note: string };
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
export const LIMITS = { presentMargin: 0.05, emptyRoom: 0.6, sameProduct: 0.55, colourWrong: 34, colourUnsure: 24, extraRoomSim: 0.45, extraMinPatches: 7, shadowEdge: 0.07, shadowColour: 9, shadowPattern: 0.6, besideMinPatches: 16, roomKept: 0.7 };

type Grid = { cols: number; rows: number };
const tilesFor = (W: number, H: number) => (W >= H ? { x: 5, y: Math.max(2, Math.round((5 * H) / W)) } : { x: Math.max(2, Math.round((5 * W) / H)), y: 5 });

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

/** Median Lab colour of the picture under well-covered patches. */
function patchColour(rgb: Buffer, cov: Float32Array, min: number): [number, number, number] | null {
  const l: number[][] = [[], [], []];
  for (let i = 0; i < cov.length; i++) if (cov[i]! >= min) toLab(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!).forEach((v, k) => l[k]!.push(v));
  if (!l[0]!.length) return null;
  return l.map((a) => a.sort((p, q) => p - q)[a.length >> 1]!) as [number, number, number];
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
      dL.push(q[0] - p[0]); dAb.push(Math.hypot(q[1] - p[1], q[2] - p[2]));
      grad.push(Math.hypot(ratio(k + 2) - ratio(k - 2), ratio(k + 2 * W) - ratio(k - 2 * W)));
    }
  }
  const at = (l: number[], f: number) => l.sort((m, n) => m - n)[Math.min(l.length - 1, Math.floor(l.length * f))] ?? 0;
  return { dL: Math.round(at(dL, 0.5)), dAb: Math.round(at(dAb, 0.5) * 10) / 10, edge: Math.round(at(grad, 0.97) * 1000) / 1000 };
}
/** Smooth and colourless = light or shadow. On a patterned floor a shadow also carries the pattern, so next to a product a plain, moderate darkening counts as its shadow too. */
export const isLighting = (l: Look, nextToProduct: boolean) =>
  (l.edge < LIMITS.shadowEdge && l.dAb < LIMITS.shadowColour) || (nextToProduct && l.dL <= -4 && l.dL >= -40 && l.dAb < LIMITS.shadowColour && l.edge < LIMITS.shadowPattern);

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

  const checks: InstanceCheck[] = o.instances.map((inst, k) => {
    const cov = covs[k]!.map((v, i) => (owner[i] === k ? v : 0));
    let w = 0, sg = 0, sr = 0;
    for (let i = 0; i < n; i++) if (cov[i]! >= 0.35) { w += cov[i]!; sg += cov[i]! * simGuide[i]!; sr += cov[i]! * simRoom[i]!; }
    const base = { key: inst.key, index: inst.index, name: inst.name };
    if (!w) return { ...base, verdict: "uncertain", likeProduct: 0, likeRoom: 0, colourShift: 0, note: "too small or hidden to check" };
    sg /= w; sr /= w;
    const a = patchColour(cg, cov, 0.8) ?? patchColour(cg, cov, 0.35)!, b = patchColour(cx, cov, 0.8) ?? patchColour(cx, cov, 0.35)!;
    // Lamps may be switched on and the room light changes brightness, so lightness counts a third of hue.
    const colourShift = Math.hypot((a[0] - b[0]) / 3, a[1] - b[1], a[2] - b[2]);
    const r = { ...base, likeProduct: Math.round(sg * 100) / 100, likeRoom: Math.round(sr * 100) / 100, colourShift: Math.round(colourShift) };
    if (!inst.layer) // no clean product picture to compare with: presence only, the design is for a person to check
      return sr > LIMITS.emptyRoom ? { ...r, verdict: "missing", note: "the place planned for it still looks like the empty room" } : { ...r, verdict: "uncertain", note: "something stands there; this product has only a staged photo, so its design was not checked" };
    if (sg < sr + LIMITS.presentMargin) return { ...r, verdict: "missing", note: "the place planned for it still looks like the empty room" };
    if (sg < LIMITS.sameProduct) return { ...r, verdict: "wrong_product", note: "something stands there, but it does not look like the product" };
    if (colourShift > LIMITS.colourWrong) return { ...r, verdict: "wrong_product", note: "its colour is different from the product photo" };
    if (colourShift > LIMITS.colourUnsure) return { ...r, verdict: "uncertain", note: "its colour may differ from the product photo" };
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
    if (!/pendant|lighting/.test(inst.role)) return;
    const cx0 = Math.floor(((inst.rect.x + inst.rect.w * 0.3) / W) * g.cols), cx1 = Math.ceil(((inst.rect.x + inst.rect.w * 0.7) / W) * g.cols);
    for (let y = 0; y < (inst.rect.y / H) * g.rows; y++) for (let x = Math.max(0, cx0 - 1); x <= Math.min(g.cols - 1, cx1 + 1); x++) near[y * g.cols + x] = 1;
  });
  const flag = new Uint8Array(n);
  let rs = 0, rn = 0;
  for (let i = 0; i < n; i++) {
    if (near[i]) continue;
    if (!beside[i]) { rs += simRoom[i]!; rn++; }
    if (simRoom[i]! < LIMITS.extraRoomSim) flag[i] = 1;
  }
  const px = W / g.cols, py = H / g.rows;
  const extras: ExtraObject[] = [];
  const lighting: ExtraObject[] = [];
  const found = components(flag, g).map((c) => ({ c, touching: c.filter((i) => beside[i]).length * 2 >= c.length }));
  const [pa, pb] = await Promise.all([lookPixels(o.room, g), lookPixels(o.result, g)]);
  for (const { c, touching } of found.filter((x) => x.c.length >= (x.touching ? LIMITS.besideMinPatches : LIMITS.extraMinPatches))) {
    const xs = c.map((i) => i % g.cols), ys = c.map((i) => (i / g.cols) | 0);
    const x0 = Math.min(...xs), x1 = Math.max(...xs) + 1, y0 = Math.min(...ys), y1 = Math.max(...ys) + 1;
    const look = changeLook(pa, pb, c, g);
    const light = isLighting(look, touching);
    (light ? lighting : extras).push({ rect: { x: Math.round(x0 * px), y: Math.round(y0 * py), w: Math.round((x1 - x0) * px), h: Math.round((y1 - y0) * py) }, area: c.length, look, note: light ? "light or shadow" : "something here is not in the plan" });
  }
  const similarity = rn ? rs / rn : 1;
  o.debug?.({ simRoom, simGuide, near, lighting, grid: g });
  const correct = checks.filter((c) => c.verdict === "ok").length;
  const room = { kept: similarity >= LIMITS.roomKept, similarity: Math.round(similarity * 100) / 100 };
  return { available: true, passed: correct === checks.length && !extras.length && room.kept, requested: checks.length, correct, instances: checks, extras, room, ms: Date.now() - t0 };
}

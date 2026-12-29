/**
 * TRUE COLOURS (2026-12-29)
 * The image model draws the right lamp in a stronger orange, or a grey stool slightly green. The shape is right, so a new
 * picture is not needed: the colour of the drawn piece is measured, compared with the product photo in the light of the room,
 * and brought to it. Light, shadow, shine and texture stay as the model drew them. No AI call.
 *
 * Only for plain-coloured pieces that the check recognised. A piece the check calls wrong (a yellow glowing shade instead of a
 * terracotta one) stays wrong and is drawn again: changing its colour alone gave a pink glass lamp.
 */
import sharp from "sharp";
import { HANGING, LIMITS, toLab, type RenderVerification, type VerifyInstance } from "./verify-render";

type Lab = [number, number, number];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smooth = (v: number, from: number, to: number) => { const t = clamp((v - from) / (to - from), 0, 1); return t * t * (3 - 2 * t); };
const median = (l: number[]) => l.sort((a, b) => a - b)[l.length >> 1]!;
const turn = (a: number) => ((a + 540) % 360) - 180;
const hue = (a: number, b: number) => (Math.atan2(b, a) * 180) / Math.PI;

export function fromLab(L: number, a: number, b: number): Lab {
  const y = (L + 16) / 116, inv = (t: number) => (t > 0.206893 ? t ** 3 : (t - 16 / 116) / 7.787);
  const X = inv(y + a / 500) * 0.95047, Y = inv(y), Z = inv(y - b / 200) * 1.08883;
  const out = (v: number) => Math.round(255 * clamp(v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055, 0, 1));
  return [out(3.2406 * X - 1.5372 * Y - 0.4986 * Z), out(-0.9689 * X + 1.8758 * Y + 0.0415 * Z), out(0.0557 * X - 0.204 * Y + 1.057 * Z)];
}

/** What has to change so that `drawn` gets the colour of `real`; null = nothing worth changing, or too different to be only a colour error. */
export function colourChange(real: Lab, drawn: Lab): { turn: number; strength: number; light: number; add?: [number, number] } | null {
  const cr = Math.hypot(real[1], real[2]), cd = Math.hypot(drawn[1], drawn[2]);
  const off = Math.hypot(real[1] - drawn[1], real[2] - drawn[2]), dark = real[0] - drawn[0];
  if (off < 7) return null; // darker or lighter only: that is the light of the room
  if (cr > 10 && cd < 5) return null; // a coloured piece drawn grey: there is no colour to strengthen
  // A pale warm piece drawn pure white: there is no colour to strengthen, so its tone is added, and half of the difference in brightness.
  if (cd < 6 && cr <= 10) return { turn: 0, strength: 1, light: Math.abs(dark) < 6 ? 0 : clamp(dark * 0.5, -12, 12), add: [real[1] - drawn[1], real[2] - drawn[2]] };
  const t = cr > 6 && cd > 6 ? turn(hue(real[1], real[2]) - hue(drawn[1], drawn[2])) : 0;
  if (Math.abs(t) > 40 || off > 45) return null;
  // Brightness follows for coloured pieces, half of the difference, and less when the piece is brighter (a lamp that is on). A pale piece is only
  // made lighter, when it was drawn clearly too dark (an off-white lamp as grey stone).
  return { turn: t, strength: cd < 3 ? 1 : clamp(cr / cd, 0.35, 1.8), light: Math.abs(dark) < 6 || (cr < 10 && dark < 12) ? 0 : clamp(dark * (dark > 0 ? 0.5 : 0.25), -10, 14) };
}

/** The row where a drawn lamp changes from shade to foot: the cleanest split into two colours. Null = one colour. */
export function twoParts(points: { y: number; lab: Lab }[], mid: (l: Lab[]) => Lab): number | null {
  const weigh = (l: Lab): Lab => [l[0] * 0.5, l[1], l[2]]; // light and shade count less than colour
  const rows = new Map<number, { n: number; sum: Lab }>(), all: Lab = [0, 0, 0];
  for (const p of points) { const r = rows.get(p.y) ?? { n: 0, sum: [0, 0, 0] as Lab }; r.n++; weigh(p.lab).forEach((v, c) => { r.sum[c]! += v; all[c]! += v; }); rows.set(p.y, r); }
  let n = 0, best = 0, row: number | null = null;
  const up: Lab = [0, 0, 0];
  for (const y of [...rows.keys()].sort((a, b) => a - b)) {
    const m = points.length - n;
    if (n >= 25 && m >= 25) { const d = n * m * up.reduce((q, v, c) => q + (v / n - (all[c]! - v) / m) ** 2, 0); if (d > best) { best = d; row = y; } }
    n += rows.get(y)!.n; rows.get(y)!.sum.forEach((v, c) => { up[c]! += v; });
  }
  if (row === null) return null;
  const a = weigh(mid(points.filter((p) => p.y < row!).map((p) => p.lab))), b = weigh(mid(points.filter((p) => p.y >= row!).map((p) => p.lab)));
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 9 ? row : null; // less apart is only light and shade
}

export async function trueColours(image: Buffer, guide: Buffer, instances: VerifyInstance[], v: RenderVerification, W: number, H: number): Promise<{ image: Buffer; changed: string[] } | null> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const [pic, plan] = [await raw(image), await raw(guide)], changed: string[] = [];
  const shapes = await Promise.all(instances.map(async (i) => (i.layer ? sharp(await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([i.layer]).png().toBuffer()).extractChannel(3).raw().toBuffer() : null)));
  const out = Buffer.from(pic), at = (b: Buffer, i: number, gain: number[]): Lab => toLab(...([0, 1, 2].map((c) => clamp((b[i * 3 + c]! + 8) * gain[c]! - 8, 0, 255)) as Lab));
  for (const [k, inst] of instances.entries()) {
    const shape = shapes[k], c = v.instances.find((x) => x.key === inst.key && x.index === inst.index), r = inst.rect;
    if (!shape || !c || (c.verdict !== "ok" && c.verdict !== "uncertain") || c.likeProduct < LIMITS.sameUnsure) continue;
    const mine = (i: number) => shape[i]! > 200 && !shapes.some((s, j) => j > k && s && s[i]! > 40);
    // Of a mirror only the frame has a colour of its own; the glass shows the room.
    const mirror = inst.role === "mirror", band = Math.max(2, Math.round(Math.min(r.w, r.h) * 0.12)), at4 = (i: number, e: number) => [i - e, i + e, i - e * W, i + e * W].every((n) => n >= 0 && n < W * H && shape[n]! > 200);
    const frame = (i: number) => !mirror || (at4(i, 2) && !at4(i, band));
    const m = Math.max(12, Math.round(Math.max(r.w, r.h) * 0.4)), x0 = Math.max(0, r.x - m), x1 = Math.min(W, r.x + r.w + m), y0 = Math.max(0, r.y - m), y1 = Math.min(H, r.y + r.h + m);
    // The light of the picture against the light of the room photo, right around the piece.
    const ratio: number[][] = [[], [], []], whole: number[] = [], wall: Lab[] = [];
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
      const i = y * W + x;
      if (mine(i)) { if (frame(i)) whole.push(i); }
      else if (!shapes.some((s) => s && s[i]! > 10)) { ratio.forEach((l, q) => l.push((pic[i * 3 + q]! + 8) / (plan[i * 3 + q]! + 8))); wall.push(at(pic, i, [1, 1, 1])); }
    }
    if (whole.length < 25) continue;
    const gain = ratio.map((l) => (l.length > 20 ? clamp(median(l), 0.75, 1.3) : 1)), none = [1, 1, 1];
    const mid = (l: Lab[]) => [0, 1, 2].map((q) => median(l.map((p) => p[q]!))) as Lab, G = wall.length > 20 ? mid(wall) : null, far = (p: Lab, q: Lab) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    // Of a lamp the shade and the foot are judged apart: a shade in the right colour must not hide a foot in the wrong one.
    const cut = /lamp/i.test(inst.role) ? twoParts(whole.map((i) => ({ y: (i / W) | 0, lab: at(pic, i, none) })), mid) : null;
    for (const [top, end] of cut ? [[y0, cut], [cut, y1]] as const : [[y0, y1]] as const) {
    const own = whole.filter((i) => i >= top * W && i < end * W);
    if (own.length < 25) continue;
    const real = own.map((i) => at(plan, i, gain)), R = mid(real);
    // Drawn a little beside its planned outline, the outline also holds wall: that is not the piece's colour. Mostly wall: nothing can be said.
    const apart = !!G && far(R, G) > 16, seen = own.map((i) => at(pic, i, none)), drawn = apart ? seen.filter((p) => far(p, G) > 8) : seen;
    if (drawn.length < own.length * 0.6) continue;
    const D = mid(drawn);
    // Plain in the product photo: three quarters of it lie close to the middle colour.
    if (real.filter((p) => Math.hypot(p[1] - R[1], p[2] - R[2]) < 9).length < real.length * 0.75) continue;
    const change = colourChange(R, D);
    if (!change) continue;
    const cd = Math.hypot(D[1], D[2]), hd = hue(D[1], D[2]), cos = Math.cos((change.turn * Math.PI) / 180), sin = Math.sin((change.turn * Math.PI) / 180);
    const inner: Lab[] = [];
    if (mirror) for (let y = r.y; y < r.y + r.h; y += 2) for (let x = r.x; x < r.x + r.w; x += 2) if (y > 0 && y < H && x > 0 && x < W && mine(y * W + x) && at4(y * W + x, band * 2)) inner.push(at(pic, y * W + x, none));
    const glass = inner.length > 20 ? mid(inner) : null;
    if (mirror && !glass) continue; // too small to tell frame and glass apart
    // The drawn piece can be a little larger than planned: a soft rim around the silhouette, but only pixels in the piece's own colour.
    // A hanging lamp stands free in the air and its outline was measured: everything in its colour inside the outline counts.
    const body = HANGING.test(inst.role) && cd > 12 ? c.drawn : null;
    const rim = clamp(Math.min(r.w, r.h) * 0.1, 3, 10), only = Buffer.alloc(W * H);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (mine(y * W + x)) only[y * W + x] = 255;
    const { data: near, info } = await sharp(only, { raw: { width: W, height: H, channels: 1 } }).blur(rim).raw().toBuffer({ resolveWithObject: true });
    const share = Buffer.alloc(W * H);
    for (let y = top; y < end; y++) for (let x = x0; x < x1; x++) {
      const i = y * W + x, w0 = Math.max(smooth(near[i * info.channels]!, 30, 90), body && x >= body.x - 2 && x < body.x + body.w + 2 && y >= body.y - 2 && y < body.y + body.h + 2 ? 1 : 0);
      if (w0 <= 0 || shapes.some((s, j) => j !== k && s && s[i]! > 128 && !(j < k && shape[i]! > 128))) continue;
      const here = at(pic, i, none), [L, a, b] = here, chroma = Math.hypot(a, b);
      // A white piece on a white wall: beside the planned silhouette only what is nearer to the piece's colour than to the wall's.
      const notWall = !G ? 1 : mine(i) ? smooth(far(here, G), 3, 8) : smooth(far(here, G) - far(here, D), 0, 5);
      // A coloured wall inside the outline of a lamp stays the wall.
      // Beside the outline, a pixel that shows the same as the plan is the room itself (a lattice door behind the lamp).
      const free = mine(i) ? 1 : (apart ? smooth(far(here, G!) - far(here, D), -4, 4) : 1) * smooth(far(here, at(plan, i, gain)), 5, 12);
      const like = cd < 6 ? smooth(24 - Math.hypot(L - D[0], 2 * (a - D[1]), 2 * (b - D[2])), 0, 10) * notWall : smooth(chroma / cd, 0.15, 0.45) * smooth(55 - Math.abs(turn(hue(a, b) - hd)), 0, 25);
      const notGlass = glass && at4(i, band) ? smooth(far(here, glass) - far(here, D), -2, 6) : 1;
      share[i] = Math.round(255 * w0 * free * notGlass * Math.max(like, mine(i) && cd < 6 ? 0.8 * notWall : 0));
    }
    // Decided pixel by pixel, the edge would be ragged: a very small blur makes it as soft as the edges the model draws.
    const { data: fine, info: fi } = await sharp(share, { raw: { width: W, height: H, channels: 1 } }).blur(0.8).raw().toBuffer({ resolveWithObject: true });
    for (let y = top; y < end; y++) for (let x = x0; x < x1; x++) {
      const i = y * W + x, w = fine[i * fi.channels]! / 255;
      if (w <= 0.01) continue;
      const [L, a, b] = at(pic, i, none);
      const na = change.add ? a + change.add[0] : (a * cos - b * sin) * change.strength, nb = change.add ? b + change.add[1] : (a * sin + b * cos) * change.strength;
      const rgb = fromLab(clamp(L + change.light * w, 0, 100), a + (na - a) * w, b + (nb - b) * w);
      for (let q = 0; q < 3; q++) out[i * 3 + q] = rgb[q]!;
    }
    if (!changed.includes(inst.name)) changed.push(inst.name);
    }
  }
  return changed.length ? { image: await sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer(), changed } : null;
}

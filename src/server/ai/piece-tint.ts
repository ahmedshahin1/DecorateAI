/**
 * A CORRECTED PIECE KEEPS ITS OWN COLOUR (2026-12-29)
 * The model's answer for a small part of the picture is brought to the light of the finished picture, measured on the wall and floor
 * around it. In a strongly coloured room the model paints the wall paler and the product right: the same change of colour then turned
 * navy stripes olive and a white lamp brown. So the wall gets the whole change and the product only as much of the tint (none, half, all)
 * as brings it closest to the plan; the brightness always follows. No AI call.
 */
import sharp from "sharp";
import type { Rect } from "./placement";
import { toLab } from "./verify-render";

const lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b + 8;
const median = (l: number[]) => l.sort((p, q) => p - q)[l.length >> 1] ?? 0;

/**
 * `matched` = the answer in the light of the picture, `answer` = as the model gave it, `plan` = the plan with the product photos, `base` = the
 * picture without the pieces, `solid` = silhouettes of the pieces drawn again.
 */
export async function keepPieceTint(matched: Buffer, { answer, plan, base, solid, areas }: { answer: Buffer; plan: Buffer; base: Buffer; solid: Buffer; areas: Rect[] }, W: number, H: number): Promise<Buffer> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const [m, a, p, c] = await Promise.all([raw(matched), raw(answer), raw(plan), raw(base)]);
  // Pixel n of the answer with the whole change of brightness and the share t of the change of tint.
  const tinted = (n: number, t: number) => {
    const i = n * 3, grey = lum(m[i]!, m[i + 1]!, m[i + 2]!) / lum(a[i]!, a[i + 1]!, a[i + 2]!);
    return [0, 1, 2].map((k) => Math.min(255, Math.max(0, (a[i + k]! + 8) * ((m[i + k]! + 8) / (a[i + k]! + 8)) ** t * grey ** (1 - t) - 8))) as [number, number, number];
  };
  const out = Buffer.from(m); let any = false;
  for (const r of areas) {
    const own: number[] = [];
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) if (solid[y * W + x]! > 200) own.push(y * W + x);
    if (own.length < 40) continue;
    const step = Math.max(1, Math.floor(own.length / 4000)), some = own.filter((_, k) => k % step === 0);
    const off = (t: number) => median(some.map((n) => { const q = toLab(p[n * 3]!, p[n * 3 + 1]!, p[n * 3 + 2]!), s = toLab(...tinted(n, t)); return Math.hypot(q[1] - s[1], q[2] - s[2]); }));
    const all = off(1), half = [0, 0.5].map((t) => ({ t, off: off(t) })).sort((x, y) => x.off - y.off)[0]!, best = all - half.off < 2 ? { t: 1, off: all } : half; // no clear gain: as it is
    // The piece as it was drawn: its planned outline and what is joined to it in a colour that is not the wall's. A shadow has the wall's colour.
    // (Clearly brighter than the wall is the piece too: a white lamp on a white wall.) Where the change of light was limited, the whole wall is still a little off: that is measured along the border and taken out first.
    const w = r.w, h = r.h, differs = new Uint8Array(w * h), state = new Uint8Array(w * h), queue: number[] = [], shift = new Float32Array(w * h * 2), rim: [number[], number[], number[]] = [[], [], []];
    const ratio = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const n = (y + r.y) * W + x + r.x, q = y * w + x, i = n * 3, k = lum(m[i]!, m[i + 1]!, m[i + 2]!) / lum(c[i]!, c[i + 1]!, c[i + 2]!);
      const wall = toLab(...([0, 1, 2].map((v) => Math.min(255, (c[i + v]! + 8) * k - 8)) as [number, number, number])), s = toLab(m[i]!, m[i + 1]!, m[i + 2]!);
      shift[q * 2] = s[1] - wall[1]; shift[q * 2 + 1] = s[2] - wall[2];
      ratio[q] = k;
      if (Math.min(x, y, w - 1 - x, h - 1 - y) < 4 && !solid[n]) { rim[0].push(shift[q * 2]!); rim[1].push(shift[q * 2 + 1]!); rim[2].push(k); }
      if (solid[n]! > 128) { state[q] = 2; queue.push(q); }
    }
    const da = median(rim[0]), db = median(rim[1]), level = median(rim[2]) || 1, wallOff = Math.hypot(da, db) > 4;
    if (best.t === 1 && !wallOff) continue;
    any = true;
    for (let q = 0; q < w * h; q++) if (ratio[q]! > level * 1.08 || Math.hypot(shift[q * 2]! - da, shift[q * 2 + 1]! - db) > 7) differs[q] = 1;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      if (state[y * w + x]) continue;
      let n = 0;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) n += differs[(y + v) * w + x + u]!;
      if (n >= 6) state[y * w + x] = 1;
    }
    while (queue.length) {
      const k = queue.pop()!, x = k % w, y = (k / w) | 0;
      for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) if (u >= 0 && v >= 0 && u < w && v < h && state[v * w + u] === 1) { state[v * w + u] = 2; queue.push(v * w + u); }
    }
    // It ran along the border of the area: then this is the wall after all, and only the planned outline counts.
    let edge = 0, along = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.min(x, y, w - 1 - x, h - 1 - y) === 1) { along++; if (state[y * w + x] === 2) edge++; }
    const mask = Buffer.alloc(w * h), wild = edge > along * 0.2;
    for (let k = 0; k < w * h; k++) if (wild ? solid[(((k / w) | 0) + r.y) * W + (k % w) + r.x]! > 128 : state[k] === 2) mask[k] = 255;
    const { data, info } = await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).blur(1).raw().toBuffer({ resolveWithObject: true });
    // The wall itself came out in another colour than the client's: it is the client's photo then, and only light and shadow come from the model.
    const soft = async (from: Buffer) => { const l = Buffer.alloc(w * h); for (let k = 0; k < w * h; k++) { const i = (((k / w) | 0) + r.y) * W * 3 + ((k % w) + r.x) * 3; l[k] = Math.min(255, Math.round(lum(from[i]!, from[i + 1]!, from[i + 2]!) - 8)); } const o = await sharp(l, { raw: { width: w, height: h, channels: 1 } }).blur(1.5).raw().toBuffer({ resolveWithObject: true }); return (k: number) => o.data[k * o.info.channels]! + 8; };
    const [now, was] = wallOff ? await Promise.all([soft(m), soft(c)]) : [null, null];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const q = y * w + x, share = data[q * info.channels]! / 255, n = (y + r.y) * W + x + r.x;
      if (share <= 0.01 && !now) continue;
      const v = tinted(n, best.t), light = now ? Math.min(1.35, Math.max(0.35, now(q) / was!(q) / level)) : 1;
      for (let k = 0; k < 3; k++) { const behind = now ? Math.min(255, Math.max(0, (c[n * 3 + k]! + 8) * light - 8)) : m[n * 3 + k]!; out[n * 3 + k] = Math.round(v[k]! * share + behind * (1 - share)); }
    }
  }
  return any ? sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer() : matched;
}

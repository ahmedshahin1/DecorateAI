/**
 * The model likes to "correct" a photo: an orange-brown wall comes back olive, warm light comes back white. The room is the client's, so
 * its own colours are given back. One colour transform for the whole picture (white balance, exposure, contrast) is measured on everything
 * that is not a product and undone; new shadows and lamp light stay, because they are local. No AI call.
 */
import sharp from "sharp";
import type { Rect } from "./placement";

const lab = (r: number, g: number, b: number): [number, number, number] => {
  const f = (v: number) => { const c = v / 255; return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92; }, q = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const R = f(r), G = f(g), B = f(b), x = q((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = q(0.2126 * R + 0.7152 * G + 0.0722 * B), z = q((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const median = (a: number[]) => { a.sort((x, y) => x - y); return a.length ? a[a.length >> 1]! : 0; };

/** Solves A·x = b (small, symmetric, positive) by elimination. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length, M = A.map((r, i) => [...r, b[i]!]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(M[k]![i]!) > Math.abs(M[p]![i]!)) p = k;
    [M[i], M[p]] = [M[p]!, M[i]!];
    const d = M[i]![i]! || 1e-9;
    for (let k = 0; k < n; k++) if (k !== i) { const f = M[k]![i]! / d; for (let j = i; j <= n; j++) M[k]![j]! -= f * M[i]![j]!; }
  }
  return M.map((r, i) => r[n]! / (r[i]! || 1e-9));
}

export type RoomTones = { /** the picture with the room's own colours, null when nothing had to be done */ image: Buffer | null; /** median colour distance of the room to the client's photo (Lab) */ before: number; after: number };

export async function roomTones(image: Buffer, room: Buffer, pieces: Rect[], W: number, H: number): Promise<RoomTones> {
  const w = 256, h = Math.max(1, Math.round((256 * H) / W)), sx = W / w, sy = H / h;
  const small = (b: Buffer) => sharp(b).resize(w, h, { fit: "fill" }).blur(1).removeAlpha().raw().toBuffer();
  const [a, r] = await Promise.all([small(image), small(room)]);
  const mine = (x: number, y: number) => pieces.some((p) => { const mx = p.w * 0.35 + 8, my = p.h * 0.35 + 8; return x > p.x - mx && x < p.x + p.w + mx && y > p.y - my && y < p.y + p.h + my; });
  const at: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, lo = Math.min(a[i]!, a[i + 1]!, a[i + 2]!, r[i]!, r[i + 1]!, r[i + 2]!), hi = Math.max(a[i]!, a[i + 1]!, a[i + 2]!, r[i]!, r[i + 1]!, r[i + 2]!);
    if (hi < 250 && lo > 3 && !mine((x + 0.5) * sx, (y + 0.5) * sy)) at.push(i);
  }
  const far = (m: number[][] | null) => median(at.map((i) => {
    const p = [a[i]!, a[i + 1]!, a[i + 2]!, 255], q = m ? m.map((c) => Math.min(255, Math.max(0, c.reduce((s, v, k) => s + v * p[k]!, 0)))) : p, l = lab(q[0]!, q[1]!, q[2]!), t = lab(r[i]!, r[i + 1]!, r[i + 2]!);
    return Math.hypot(l[0] - t[0], l[1] - t[1], l[2] - t[2]);
  }));
  const before = at.length ? far(null) : 0;
  if (at.length < w * h * 0.15 || before < 4) return { image: null, before, after: before };
  // Least squares per channel, held near "no change"; what still differs a lot (a new shadow, a lit wall) counts less each round.
  let m = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], weight = at.map(() => 1);
  for (let round = 0; round < 6; round++) {
    m = m.map((_, c) => {
      const A = Array.from({ length: 4 }, () => [0, 0, 0, 0]), b = [0, 0, 0, 0];
      at.forEach((i, k) => { const p = [a[i]!, a[i + 1]!, a[i + 2]!, 255], u = weight[k]!; for (let x = 0; x < 4; x++) { b[x]! += u * p[x]! * r[i + c]!; for (let y = 0; y < 4; y++) A[x]![y]! += u * p[x]! * p[y]!; } });
      const hold = at.length * 60;
      for (let x = 0; x < 4; x++) { A[x]![x]! += hold; if (x === c) b[x]! += hold; }
      return solve(A, b);
    });
    weight = at.map((i) => { const p = [a[i]!, a[i + 1]!, a[i + 2]!, 255], e = Math.hypot(...m.map((c, k) => c.reduce((s, v, q) => s + v * p[q]!, 0) - r[i + k]!)); return 1 / Math.max(1, e / 8); });
  }
  const after = far(m);
  if (after > before * 0.75) return { image: null, before, after: before };
  const px = await sharp(image).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer(), out = Buffer.alloc(px.length);
  for (let i = 0; i < px.length; i += 3) for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.max(0, Math.round(m[c]![0]! * px[i]! + m[c]![1]! * px[i + 1]! + m[c]![2]! * px[i + 2]! + m[c]![3]! * 255)));
  return { image: await sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer(), before, after };
}

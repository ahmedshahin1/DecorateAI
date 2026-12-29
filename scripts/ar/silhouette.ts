/**
 * Independent check of a finished model: it is "photographed" with a virtual camera and its silhouette laid over the product
 * cut-out. Only the camera (tilt, distance) and the position in the picture are fitted, never the model, so a wrong shape or
 * a catalog size that contradicts the photo lowers the overlap.
 */
import { partsOf, readGlb } from "@/lib/glb";
import type { Cut } from "./turned";

const N = 220;
/** Mask scaled so that its longer side is N pixels, on an N+20 square. */
function shrink(cut: Cut, from = 0): { m: Uint8Array; w: number; h: number; side: number } {
  const y0 = Math.round(from * cut.H), H = cut.H - y0, k = N / Math.max(cut.W, H), w = Math.round(cut.W * k), h = Math.round(H * k), side = N + 20, m = new Uint8Array(side * side);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (cut.alpha[(y0 + Math.min(H - 1, Math.floor((y + 0.5) / k))) * cut.W + Math.min(cut.W - 1, Math.floor((x + 0.5) / k))]) m[(y + 10) * side + x + 10] = 1;
  return { m, w, h, side };
}
export type View = { overlap: number; tilt: number; distance: number };
/** Best overlap over all plausible cameras. `from` skips rows above the piece (a cord). `half`: only the front half exists (wall piece). */
export function silhouette(glb: Buffer, cut: Cut, from = 0): View {
  const p = partsOf(readGlb(glb)), t = shrink(cut, from), V = p.positions, I = p.indices, n = V.length / 3, size = Math.max(...p.bounds.size), my = p.bounds.size[1]! / 2;
  let areaT = 0; for (const v of t.m) areaT += v;
  let tx0 = t.side, tx1 = 0, ty0 = t.side, ty1 = 0; t.m.forEach((v, i) => { if (v) { const x = i % t.side, y = (i / t.side) | 0; tx0 = Math.min(tx0, x); tx1 = Math.max(tx1, x + 1); ty0 = Math.min(ty0, y); ty1 = Math.max(ty1, y + 1); } });
  const X = new Float32Array(n), Y = new Float32Array(n), buf = new Uint8Array(t.side * t.side);
  const look = (tilt: number, dist: number): number => {
    const s = Math.sin((tilt * Math.PI) / 180), c = Math.cos((tilt * Math.PI) / 180), D = dist * size;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) { const x = V[i * 3]!, y = V[i * 3 + 1]! - my, z = V[i * 3 + 2]!, up = y * c - z * s, near = y * s + z * c, f = D / (D - near); X[i] = x * f; Y[i] = -up * f; x0 = Math.min(x0, X[i]!); x1 = Math.max(x1, X[i]!); y0 = Math.min(y0, Y[i]!); y1 = Math.max(y1, Y[i]!); }
    // One scale for both directions (geometric mean of the two that would fit), centred on the photo.
    const k = Math.sqrt(((tx1 - tx0) / (x1 - x0)) * ((ty1 - ty0) / (y1 - y0))), ox = (tx0 + tx1) / 2 - (k * (x0 + x1)) / 2, oy = (ty0 + ty1) / 2 - (k * (y0 + y1)) / 2;
    buf.fill(0);
    for (let q = 0; q < I.length; q += 3) {
      const a = I[q]!, b = I[q + 1]!, d = I[q + 2]!, ax = X[a]! * k + ox, ay = Y[a]! * k + oy, bx = X[b]! * k + ox, by = Y[b]! * k + oy, cx = X[d]! * k + ox, cy = Y[d]! * k + oy;
      const lo = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), hi = Math.min(t.side - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
      for (let y = lo; y <= hi; y++) {
        const yy = y + 0.5; let l = Infinity, r = -Infinity;
        for (const [px, py, qx, qy] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]] as const) if ((py <= yy) !== (qy <= yy)) { const x = px + ((yy - py) / (qy - py)) * (qx - px); l = Math.min(l, x); r = Math.max(r, x); }
        for (let x = Math.max(0, Math.ceil(l - 0.5)); x <= Math.min(t.side - 1, Math.floor(r - 0.5)); x++) buf[y * t.side + x] = 1;
      }
    }
    let both = 0, own = 0; for (let i = 0; i < buf.length; i++) if (buf[i]) { own++; if (t.m[i]) both++; }
    return both / (own + areaT - both);
  };
  let best: View = { overlap: 0, tilt: 0, distance: 0 };
  const tryAt = (tilt: number, distance: number) => { const overlap = look(tilt, distance); if (overlap > best.overlap) best = { overlap, tilt, distance }; };
  for (const d of [1.6, 2.2, 3.2, 6, 20]) for (let e = -6; e <= 24; e += 3) tryAt(e, d);
  const c0 = best; for (const d of [c0.distance * 0.85, c0.distance, c0.distance * 1.18]) for (const e of [-2, -1, 0, 1, 2]) tryAt(c0.tilt + e, d);
  return best;
}

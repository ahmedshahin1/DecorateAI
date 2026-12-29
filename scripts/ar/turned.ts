/**
 * 3-D models of round products from ONE merchant photo, without AI: the outline is measured in the photo and turned around
 * its axis, the surface comes from the same photo. For vases, planters, basins, round tables and lamps this is far more exact
 * than an AI reconstruction (clean edges, no holes) and every assumption can be named:
 *   known    — size (catalog), front outline and front surface (photo)
 *   assumed  — the piece is round; the back repeats the front (mirrored); wall thickness and depth inside, where not visible
 *
 * The camera looks slightly down (`tilt`), so every horizontal circle appears as an ellipse. The radius at a height is the
 * largest such ellipse that fits inside the cut-out: that removes the bulge of front edges, which a plain outline would keep.
 */
import { writeGlb } from "@/lib/glb";
import sharp from "sharp";

export type Cut = { W: number; H: number; rgb: Buffer; alpha: Uint8Array };
export type TurnedPart = {
  /** rows of the photo this part covers, as shares of the cut-out's height */ from?: number; to?: number;
  /** thin and open at both ends, like a lamp shade (cm) */ shade?: number;
  /** continues upwards behind the part above it (cm) */ up?: number;
  /** the topmost circle as a share of the widest one near the top: 0.97 = flat top edge, less = rounded or pointed */ start?: number;
  /** the same for the lowest circle (0.93 = flat lower edge) */ end?: number;
  /** one plain material: studio light and shadows are taken out of the photo, the viewer adds its own light (blur, cm) */ even?: number;
  /** rows at the lower end where the photo shows something else (the pole in front of a shade), in cm */ skip?: number;
};
export type TurnedSpec = {
  tilt: number;
  parts?: TurnedPart[];
  /** open vessel: wall thickness and depth inside in cm; `hole` = opening radius as a share of the top radius */ open?: { wall: number; depth: number; hole?: number; lip?: number; plain?: boolean };
  /** closed flat top whose surface is visible in the photo */ top?: boolean;
  /** rounded top / bottom edge (cm) */ round?: [number, number];
  /** three equal balls under a round top (radius, distance from the centre, cm; `photo` = a ball in the cut-out: centre x, y and radius as shares) */ balls?: { r: number; at: number; photo: [number, number, number]; slab: number };
  /** half round, flat side to the wall: depth in cm (not in the catalog, an estimate) */ wall?: { depth: number };
  /** a painted picture, not a material: only very wide light differences are taken out */ motif?: boolean;
  roughness: number;
  /** leave the light of the photo as it is */ keepLight?: boolean;
};
export type Built = { glb: Buffer; /** photo proportion ÷ catalog proportion */ proportion: number };

const TEX = 2048, BAND = 1024, SEG = 80, M = 3;
type Ring = [r: number, h: number, y: number]; // cm, cm, photo row of the axis

/** Cut-out of the reference pack laid on the full-size merchant photo (sharper surface, same mask). */
export async function fullSizeCut(photo: Buffer, ref: Buffer, at: { scale: number; left: number; top: number }): Promise<Cut> {
  const r = await sharp(ref).metadata(), W = Math.round(r.width! / at.scale), H = Math.round(r.height! / at.scale), left = Math.round(at.left), top = Math.round(at.top);
  const rgb = await sharp(photo).rotate().removeAlpha().extend({ right: 8, bottom: 8, extendWith: "copy" }).toColourspace("srgb").png().toBuffer().then((b) => sharp(b).extract({ left, top, width: W, height: H }).raw().toBuffer());
  const a = await sharp(ref).ensureAlpha().extractChannel(3).resize(W, H, { fit: "fill", kernel: "cubic" }).raw().toBuffer();
  return { W, H, rgb, alpha: Uint8Array.from(a, (v) => (v > 127 ? 1 : 0)) };
}

/** Radius (px) of the piece at every row of `[y0, y1)`, for a camera that looks down by `sin`. */
function radii(cut: Cut, y0: number, y1: number, cx: number, sin: number): Float64Array {
  const half = new Float64Array(y1 - y0);
  for (let y = y0; y < y1; y++) {
    let l = Math.round(cx), r = l;
    if (!cut.alpha[y * cut.W + l]) continue;
    while (l > 0 && cut.alpha[y * cut.W + l - 1]) l--;
    while (r < cut.W - 1 && cut.alpha[y * cut.W + r + 1]) r++;
    half[y - y0] = Math.min(cx - l, r - cx) + 0.5;
  }
  const out = new Float64Array(half.length);
  for (let k = 0; k < half.length; k++) {
    let lo = 0, hi = half[k]!;
    const fits = (r: number) => {
      const b = r * sin;
      for (let d = -Math.floor(b); d <= b; d++) {
        const h = k + d < 0 || k + d >= half.length ? 0 : half[k + d]!;
        if (r * Math.sqrt(Math.max(0, 1 - (d / b) ** 2)) > h + 1.5) return false;
      }
      return true;
    };
    if (!fits(hi)) { for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; } } else lo = hi;
    out[k] = lo;
  }
  return out;
}
/** Fewer points along the outline, never more than `tol` away from it. */
function simplify(p: Ring[], tol: number): Ring[] {
  if (p.length < 3) return p;
  const a = p[0]!, b = p[p.length - 1]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let at = 0, far = 0;
  for (let i = 1; i < p.length - 1; i++) { const d = Math.abs((b[0] - a[0]) * (a[1] - p[i]![1]) - (a[0] - p[i]![0]) * (b[1] - a[1])) / l; if (d > far) { far = d; at = i; } }
  return far <= tol ? [a, b] : [...simplify(p.slice(0, at + 1), tol).slice(0, -1), ...simplify(p.slice(at), tol)];
}
const smooth = (v: Float64Array, s: number) => Float64Array.from(v, (_, i) => { let t = 0, w = 0; for (let d = -3 * s; d <= 3 * s; d++) { const x = v[Math.max(0, Math.min(v.length - 1, i + d))]!, g = Math.exp(-(d * d) / (2 * s * s)); t += x * g; w += g; } return t / w; });

export async function turnedGlb(name: string, cut: Cut, size: { w: number; d: number; h: number }, spec: TurnedSpec): Promise<Built> {
  const sin = Math.sin((spec.tilt * Math.PI) / 180), cos = Math.sqrt(1 - sin * sin), { W, H } = cut;
  // Axis: the middle of the piece over all rows.
  const mids: number[] = [];
  for (let y = 0; y < H; y++) { let l = -1, r = -1; for (let x = 0; x < W; x++) if (cut.alpha[y * W + x]) { if (l < 0) l = x; r = x; } if (l >= 0) mids.push((l + r) / 2); }
  const cx = mids.sort((a, b) => a - b)[mids.length >> 1]!;
  const parts = (spec.parts ?? [{}]).map((p) => {
    const y0 = Math.round((p.from ?? 0) * H), y1 = Math.round((p.to ?? 1) * H), r = radii(cut, y0, y1, cx, sin);
    // First and last circle. Rows before it show only the far edge of the top (after it: the near edge of the bottom).
    const near = Math.max(6, Math.round(r.length * 0.15), Math.round(1.3 * Math.max(...r) * sin)), low = Math.max(4, Math.round(r.length * 0.07), Math.round(1.3 * (r[Math.floor(r.length * 0.8)] ?? 0) * sin));
    const widestTop = Math.max(...r.slice(0, near)), widestLow = Math.max(...r.slice(-low));
    let a = r.findIndex((q) => q >= (p.start ?? 0.97) * widestTop); if (a < 0) a = 0;
    let b = r.length - 1; while (b > a && r[b]! < (p.end ?? 0.93) * widestLow) b--;
    const rr = smooth(r.slice(a, b + 1), 2);
    return { ...p, y: y0 + a, r: rr, top: y0, end: y1 };
  });
  const foot = parts[parts.length - 1]!, yBase = spec.balls ? H - 1 : foot.y + foot.r.length - 1, yTop = parts[0]!.y;
  const pxR = Math.max(...parts.map((p) => Math.max(...p.r))), px = pxR / (size.w / 2);
  // On balls the lowest visible point is not the point on the floor, and the front balls stand nearer than the middle.
  const pxH = spec.balls ? (H - 1 - spec.balls.r * px * (1 - cos) - yTop - (spec.balls.at / 2) * px * sin) / cos : (yBase - yTop) / cos, kh = size.h / pxH, kr = size.w / 2 / pxR;
  const proportion = ((2 * pxR) / pxH) / (size.w / size.h);

  if (process.env.AR_DEBUG) console.log(name, JSON.stringify({ W, H, cx, yTop, yBase, pxR, pxH, parts: parts.map((p) => [p.y, p.y + p.r.length, ...[0, .25, .5, .75, .99].map((f) => Math.round(p.r[Math.floor(f * p.r.length)]!))]) }));
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const v = (y: number) => (M + ((y - yTop) / Math.max(1, yBase - yTop)) * (BAND - 2 * M)) / TEX, u = (s: number) => (M + (s / SEG) * (TEX - 2 * M)) / TEX;
  const half = spec.wall ? Math.PI : 2 * Math.PI, zk = spec.wall ? spec.wall.depth / (size.w / 2) : size.d / size.w;
  const angle = (s: number) => (s / SEG) * half - (spec.wall ? 0 : Math.PI / 2); // +z faces the visitor; a full piece starts at the back, so the seam is behind
  /** A strip of circles; `inside` turns the surface inwards. `map` gives the place in the surface picture. */
  const strip = (rings: Ring[], inside: boolean, map: (s: number, i: number) => [number, number]) => {
    const n = rings.map((q, i) => { const a = rings[Math.max(0, i - 1)]!, b = rings[Math.min(rings.length - 1, i + 1)]!, dr = b[0] - a[0], dh = b[1] - a[1], l = Math.hypot(dr, dh) || 1; return [-dh / l, dr / l] as const; }); // rings run from top to bottom
    const first = pos.length / 3, f = inside ? -1 : 1;
    rings.forEach(([r, h], i) => { for (let s = 0; s <= SEG; s++) { const t = angle(s), c = Math.cos(t), z = Math.sin(t); pos.push((r * c) / 100, h / 100, (r * z * zk) / 100); const nx = f * n[i]![0] * c, ny = f * n[i]![1], nz = (f * n[i]![0] * z) / zk, l = Math.hypot(nx, ny, nz) || 1; nor.push(nx / l, ny / l, nz / l); uv.push(...map(s, i)); } });
    for (let i = 0; i < rings.length - 1; i++) for (let s = 0; s < SEG; s++) { const a = first + i * (SEG + 1) + s, b = a + SEG + 1; if (inside) idx.push(a, b, a + 1, b, b + 1, a + 1); else idx.push(a, a + 1, b, b, a + 1, b + 1); }
  };
  /** Edges sharper than ~35° get their own normals. */
  const surface = (rings: Ring[], inside: boolean, map: (s: number, y: number) => [number, number]) => {
    let from = 0;
    for (let i = 1; i < rings.length; i++) {
      const dir = (a: Ring, b: Ring) => Math.atan2(b[1] - a[1], b[0] - a[0]);
      const turn = i < rings.length - 1 ? Math.abs(((dir(rings[i]!, rings[i + 1]!) - dir(rings[i - 1]!, rings[i]!) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) : 9;
      if (turn > 0.6) { const piece = rings.slice(from, i + 1); strip(piece, inside, (s, k) => map(s, piece[k]![2])); from = i; }
    }
  };
  const band = (s: number, y: number): [number, number] => [u(s), v(y)];
  const inner = (s: number, y: number): [number, number] => [0.5 + (M + (s / SEG) * (1024 - 2 * M)) / TEX, 0.5 + (M + ((y - yTop) / Math.max(1, yBase - yTop)) * (1024 - 2 * M)) / TEX];

  for (const [pi, p] of parts.entries()) {
    let rings: Ring[] = Array.from(p.r, (r, k) => [r * kr, (yBase - (p.y + k)) / cos * kh, p.y + k]);
    rings = simplify(rings, 0.0012 * Math.max(size.h, size.w));
    if (p.up) { const k = Math.floor(p.r.length * 0.12), lean = ((p.r[0]! - p.r[k]!) * kr) / ((k / cos) * kh); rings = [[Math.max(0.5, rings[0]![0] + Math.min(0, lean) * p.up), rings[0]![1] + p.up, rings[0]![2]], ...rings]; } // on in the same direction
    if (spec.balls) { // the slab only: its lower edge is given, the balls follow below
      const R = size.w / 2; rings = [[R, size.h, yTop], [R, size.h - spec.balls.slab, yTop + (spec.balls.slab / kh) * cos]];
    }
    const top = rings[0]!, last = rings[rings.length - 1]!, isLast = pi === parts.length - 1;
    if (spec.round && pi === 0 && spec.round[0]) { const k = spec.round[0], keep = rings.filter((q) => q[1] < size.h - k), R = Math.max(...rings.filter((q) => q[1] >= size.h - k).map((q) => q[0])); rings = [...Array.from({ length: 7 }, (_, i) => { const a = ((6 - i) / 6) * (Math.PI / 2); return [R - k + k * Math.cos(a), size.h - k + k * Math.sin(a), yTop + ((k - k * Math.sin(a)) / kh) * cos] as Ring; }), ...keep]; }
    if (spec.round && isLast && spec.round[1]) { const k = spec.round[1], keep = rings.filter((q) => q[1] > k), R = Math.max(...rings.filter((q) => q[1] <= k).map((q) => q[0])); rings = [...keep, ...Array.from({ length: 7 }, (_, i) => { const a = (i / 6) * (Math.PI / 2); return [R - k + k * Math.cos(a), k - k * Math.sin(a), yBase - ((k - k * Math.sin(a)) / kh) * cos] as Ring; })]; }
    surface(rings, false, band);
    if (p.shade) { surface(rings.map(([r, h, y]) => [r - p.shade!, h, y] as Ring), true, band); const [q, z] = [rings[0]!, rings[rings.length - 1]!], t = p.shade * px;
      strip([[q[0] - p.shade, q[1], q[2]], q], false, (s, i) => band(s, q[2] + (i ? 0 : t))); strip([z, [z[0] - p.shade, z[1], z[2]]], false, (s, i) => band(s, z[2] - (i ? t : 0))); continue; }
    const t0 = rings[0]!;
    if (pi === 0 && spec.open) {
      const o = spec.open, hole = o.hole ? t0[0] * o.hole : t0[0] - o.wall, hb = size.h - o.depth;
      const flat = hole + (o.lip ?? 0); if (flat < t0[0]) strip([[flat, t0[1], t0[2]], t0], false, (s, i) => band(s, t0[2] + (i ? 0 : (t0[0] - flat) * px)));
      const lip = o.lip ?? 0, edge = Array.from({ length: lip ? 6 : 1 }, (_, i) => { const a = (i / 5) * (Math.PI / 2); return [hole + lip * (1 - Math.sin(a)), size.h - lip * (1 - Math.cos(a)), yTop] as Ring; });
      const lining = (o.hole ? [...(lip ? edge : [[hole, size.h, yTop]]), [hole, hb, yTop + (o.depth / kh) * cos]] : [[hole, size.h, yTop], ...rings.filter((q) => q[1] < size.h - 0.5 && q[1] > hb).map((q) => [Math.max(0.5, q[0] - o.wall), q[1], q[2]] as Ring), [Math.max(0.5, (rings.find((q) => q[1] <= hb) ?? last)[0] - o.wall), hb, yTop + (o.depth / kh) * cos]]) as Ring[];
      surface(lining, true, inner);
      const e = lining[lining.length - 1]!; strip([[0, hb, e[2]], e], false, () => [0.75, 1 - 8 / TEX]); // plain, dark floor
    } else if (pi === 0 && (spec.top || spec.balls)) strip([[0, t0[1], t0[2]], t0], false, (s, i) => { const t = angle(s); return [(M + (0.5 + (i ? 0.5 * Math.cos(t) : 0)) * (1024 - 2 * M)) / TEX, 0.5 + (M + (0.5 + (i ? 0.5 * Math.sin(t) : 0)) * (1024 - 2 * M)) / TEX]; });
    else if (top[0] > 0.2) strip([[0, t0[1], t0[2]], t0], false, () => band(SEG / 2, t0[2] + 4));
    const e = rings[rings.length - 1]!; strip([e, [0, e[1], e[2]]], false, () => band(SEG / 2, e[2] - 4));
  }
  if (spec.balls) {
    const b = spec.balls;
    for (const a of [60, 180, 300]) {
      const x0 = b.at * Math.sin((a * Math.PI) / 180), z0 = b.at * Math.cos((a * Math.PI) / 180), first = pos.length / 3, N = 28, L = 40;
      for (let i = 0; i <= N; i++) for (let s = 0; s <= L; s++) { const la = Math.PI / 2 - (i / N) * Math.PI, t = (s / L) * 2 * Math.PI, n = [Math.cos(la) * Math.cos(t), Math.sin(la), Math.cos(la) * Math.sin(t)] as const; pos.push((x0 + b.r * n[0]) / 100, (b.r + b.r * n[1]) / 100, (z0 + b.r * n[2]) / 100); nor.push(...n); uv.push(0.5 + (M + (s / L) * (1024 - 2 * M)) / TEX, 0.5 + (M + (i / N) * (1024 - 2 * M)) / TEX); }
      for (let i = 0; i < N; i++) for (let s = 0; s < L; s++) { const p = first + i * (L + 1) + s, q = p + L + 1; idx.push(p, p + 1, q, q, p + 1, q + 1); }
    }
  }
  // ---- even material: only the fine grain of the photo stays, on the average colour of the part
  for (const p of parts) if (p.even) {
    const h = p.end - p.top, f = Buffer.alloc(W * h * 3), m = Buffer.alloc(W * h), mean = [0, 0, 0]; let n = 0;
    for (let i = 0; i < W * h; i++) { const j = p.top * W + i; if (cut.alpha[j]) { m[i] = 255; n++; for (let c = 0; c < 3; c++) { f[i * 3 + c] = cut.rgb[j * 3 + c]!; mean[c]! += cut.rgb[j * 3 + c]!; } } }
    const blur = (b: Buffer, ch: 1 | 3) => sharp(b, { raw: { width: W, height: h, channels: ch } }).blur(Math.max(1, p.even! * px)).toColourspace(ch === 1 ? "b-w" : "srgb").raw().toBuffer();
    const [lf, lm] = await Promise.all([blur(f, 3), blur(m, 1)]), share = new Float32Array(W * h), sq = Buffer.alloc(W * h); let all = 0;
    // Grain relative to its surroundings, with the same contrast in lit and shaded areas.
    const lum = (b: Buffer, i: number) => 0.3 * b[i * 3]! + 0.59 * b[i * 3 + 1]! + 0.11 * b[i * 3 + 2]!;
    for (let i = 0; i < W * h; i++) if (m[i]) { const low = (lum(lf, i) / Math.max(1, lm[i]!)) * 255; share[i] = lum(f, i) / Math.max(6, low) - 1; const e = Math.min(1, share[i]! ** 2 * 12); sq[i] = Math.round(e * 255); all += e; }
    const ls = await blur(sq, 1), usual = Math.sqrt(all / n);
    for (let i = 0; i < W * h; i++) if (m[i]) { const local = Math.sqrt(Math.max(0.02, ls[i]! / Math.max(1, lm[i]!))), k = 1 + share[i]! * Math.max(0.6, Math.min(1.8, usual / local)); for (let c = 0; c < 3; c++) cut.rgb[(p.top * W + i) * 3 + c] = Math.max(0, Math.min(255, Math.round(k * (mean[c]! / n)))); }
  }
  // ---- surface picture: [side, unrolled] on top; [round top seen from above | inside or balls] below
  const tex = Buffer.alloc(TEX * TEX * 3), at = (x: number, y: number, c: number) => { // bilinear, photo pixels
    x = Math.max(0, Math.min(W - 1.001, x)); y = Math.max(0, Math.min(H - 1.001, y)); const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, g = (a: number, b: number) => cut.rgb[(b * W + a) * 3 + c]!;
    return g(x0, y0) * (1 - fx) * (1 - fy) + g(x0 + 1, y0) * fx * (1 - fy) + g(x0, y0 + 1) * (1 - fx) * fy + g(x0 + 1, y0 + 1) * fx * fy;
  };
  const partAt = (y: number) => { for (const p of parts) if (y < p.y + p.r.length) return { p, k: Math.max(0, Math.min(p.r.length - 1, Math.round(y - p.y))) }; return { p: foot, k: foot.r.length - 1 }; };
  // Around the piece: the photographed front once (its strongly foreshortened sides are not used); behind it the front again, mirrored.
  const edge = (62 * Math.PI) / 180;
  const look = (t: number) => { const a = Math.atan2(Math.sin(t), Math.cos(t)), w = Math.abs(a); return w <= edge ? a : spec.wall ? Math.sign(a) * (2 * edge - w) : Math.sign(a) * edge * ((Math.PI - w) / (Math.PI - edge)); };
  const inset = 0.95;
  // The light of the studio (one side brighter) is taken out: average brightness per direction, over all rows.
  const light = new Float64Array(181).fill(1);
  if (!spec.keepLight) {
    const sum = new Float64Array(181), row: number[] = [];
    for (let i = 0; i < 120; i++) { const y = yTop + ((i + 0.5) / 120) * (yBase - yTop), { p, k } = partAt(y), r = p.r[k]!; row.length = 0; for (let d = 0; d <= 180; d++) { const a = ((d - 90) * 0.88 * Math.PI) / 180, x = cx + r * inset * Math.sin(a), yy = y + r * sin * Math.cos(a); row.push(0.3 * at(x, yy, 0) + 0.59 * at(x, yy, 1) + 0.11 * at(x, yy, 2)); } const m = row.reduce((s, q) => s + q, 0) / 181 || 1; row.forEach((q, d) => { sum[d]! += q / m; }); }
    const s2 = smooth(Float64Array.from(sum, (q) => q / 120), spec.motif ? 24 : 7); s2.forEach((q, d) => { light[d] = Math.max(0.55, Math.min(1.7, q)); });
  }
  const put = (X: number, Y: number, rgb: number[]) => { const i = (Y * TEX + X) * 3; for (let c = 0; c < 3; c++) tex[i + c] = Math.max(0, Math.min(255, Math.round(rgb[c]!))); };
  const side = (t: number, y: number) => { const a = look(t), { p, k } = partAt(y), r = p.r[k]!, l = light[Math.round((a * 180) / Math.PI / 0.88) + 90] ?? 1; const yy = Math.max(p.y + 2, Math.min(p.end - 3 - (p.skip ?? 0) * px, y + r * inset * sin * Math.cos(a))); return [0, 1, 2].map((c) => at(cx + r * inset * Math.sin(a), yy, c) / l); };
  const turn = (X: number, w: number) => (Math.max(0, Math.min(1, (X - M) / (w - 2 * M)))) * half; // 0 = where the strip starts

  const front = (X: number, w: number) => (spec.wall ? Math.PI / 2 : Math.PI) - turn(X, w); // direction as seen from the front
  const slabRows = spec.balls ? { a: yTop, b: yTop + (spec.balls.slab / kh) * cos } : null;
  for (let Y = 0; Y < BAND; Y++) { const f = Math.max(0, Math.min(1, (Y - M) / (BAND - 2 * M))), y = yTop + f * (yBase - yTop); for (let X = 0; X < TEX; X++) put(X, Y, side(front(X, TEX), slabRows ? Math.min(slabRows.b - 2, Math.max(slabRows.a + 2, y)) : y)); }
  if (spec.top || spec.balls) for (let Y = 0; Y < 1024; Y++) for (let X = 0; X < 1024; X++) { let x = ((X - M) / (1024 - 2 * M)) * 2 - 1, z = ((Y - M) / (1024 - 2 * M)) * 2 - 1; const l = Math.hypot(x, z); if (l > 0.97) { x *= 0.97 / l; z *= 0.97 / l; } put(X, 1024 + Y, [0, 1, 2].map((c) => at(cx + parts[0]!.r[0]! * x, yTop + parts[0]!.r[0]! * sin * z, c))); }
  if (spec.balls) { const [bx, by, br] = spec.balls.photo; for (let Y = 0; Y < 1024; Y++) for (let X = 0; X < 1024; X++) { let a = ((X / 1024) * 2 * Math.PI) % Math.PI; if (a > Math.PI / 2) a = Math.PI - a; a -= Math.PI / 4; const la = (0.5 - Y / 1024) * Math.PI * 0.62 - 0.12; put(1024 + X, 1024 + Y, [0, 1, 2].map((c) => at(bx * W + br * W * Math.sin(a) * Math.cos(la), by * H - br * W * Math.sin(la), c))); } }
  else if (spec.open) {
    const rim = [0, 1, 2].map((c) => { let t = 0; for (let k = 0; k < 40; k++) t += side((k / 40) * 2 * Math.PI, yTop + 6)[c]!; return t / 40; });
    const deep = Math.min(1, spec.open.depth / size.h);
    for (let Y = 0; Y < 1024; Y++) { const f = Math.max(0, Math.min(1, (Y - M) / (1024 - 2 * M))), shade = 1 - 0.6 * Math.min(1, f / deep) ** 0.7; for (let X = 0; X < 1024; X++) put(1024 + X, 1024 + Y, (spec.open.plain || Y > 1000 ? rim : side(front(X, 1024) * 1, yTop + f * (yBase - yTop))).map((q) => q * shade)); }
  }
  const lower = spec.top || spec.balls || spec.open;
  // Smaller file when the lower half is not needed: the same places in the picture stay valid because v is a share of TEX.
  if (!lower) for (let i = 1; i < uv.length; i += 2) uv[i]! *= 2;
  const texture = await sharp(tex, { raw: { width: TEX, height: TEX, channels: 3 } }).extract({ left: 0, top: 0, width: TEX, height: lower ? TEX : BAND }).jpeg({ quality: 84, chromaSubsampling: "4:4:4" }).toBuffer();
  if (spec.wall) for (let i = 2; i < pos.length; i += 3) pos[i] = Math.max(0, pos[i]!);
  return { glb: writeGlb({ name, pos, nor, uv, idx, texture, roughness: spec.roughness, repeat: false }), proportion };
}

/**
 * THE CLIENT'S OWN ROOM (2026-12-29)
 * The image model paints the whole picture again, and small things of the room change on the way: a dark TV panel became a window, toys
 * and plants disappeared. Around every planned product the picture of the model is used (volume, contact shadow, light on the wall).
 * Everywhere else the client's photo itself is used, relit by the soft part of the model's light: broad shadows and the glow of a lamp stay,
 * objects that came or went do not. No AI call.
 */
import sharp from "sharp";
import type { Rect } from "./placement";
import type { VerifyInstance } from "./verify-render";

type Piece = Pick<VerifyInstance, "rect" | "role"> & Partial<Pick<VerifyInstance, "layer">>;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** How far around a planned product the model's own picture is used: it may be drawn a little larger, and its shadow lies beside it. */
const AROUND = 0.3;

/** Where the model's picture is used. A hanging lamp brings its cord, up to the ceiling. */
export function productZones(pieces: Piece[], W: number, H: number): Rect[] {
  return pieces.flatMap(({ rect: r, role }) => {
    const mx = Math.max(14, r.w * AROUND), my = Math.max(14, r.h * AROUND * 0.7), x = Math.max(0, Math.round(r.x - mx)), y = Math.max(0, Math.round(r.y - my));
    const zone = { x, y, w: Math.min(W, Math.round(r.x + r.w + mx)) - x, h: Math.min(H, Math.round(r.y + r.h + my)) - y };
    if (!/pendant|chandelier/.test(role)) return [zone];
    const c = r.x + r.w / 2, half = Math.max(12, r.w * 0.16), left = Math.max(0, Math.round(c - half));
    return [zone, { x: left, y: 0, w: Math.min(W, Math.round(c + half)) - left, h: Math.max(1, y + 4) }];
  });
}

export async function ownRoom(image: Buffer, room: Buffer, pieces: Piece[], W: number, H: number): Promise<Buffer> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer(), n = W * H;
  const [a, r] = await Promise.all([raw(image), raw(room)]);
  const soft = 9, inside = pieces.length ? productZones(pieces, W, H) : [];
  const boxes = inside.map((z) => `<rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="${Math.min(24, z.w / 4, z.h / 4)}" fill="white"/>`).join("");
  const one = async (svg: string, blur: number) => { const { data, info } = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="black"/>${svg}</svg>`)).blur(blur).greyscale().raw().toBuffer({ resolveWithObject: true }); return { data, ch: info.channels }; };
  const zone = await one(boxes, soft), lum = (b: Buffer, i: number) => 0.3 * b[i * 3]! + 0.59 * b[i * 3 + 1]! + 0.11 * b[i * 3 + 2]! + 6;
  // The outlines as planned, a few pixels wider; a product without a clean cut-out counts with its whole box.
  const cut = pieces.filter((p) => p.layer), box = pieces.filter((p) => !p.layer).map(({ rect: p }) => `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" fill="white"/>`).join("");
  const drawn = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${box}</svg>`)).composite(cut.map((p) => p.layer!)).png().toBuffer();
  const alpha = (blur?: number) => { const p = sharp(drawn).extractChannel(3); return (blur ? p.blur(blur) : p).toColourspace("b-w").raw().toBuffer(); };
  const [exact, wide] = await Promise.all([alpha(), alpha(2.5)]), mine = (i: number) => wide[i]! > 12;
  const other = await foreign(a, r, (i) => exact[i]! > 128, inside, W, H, lum);

  // The model's light ÷ the light of the photo, from pixels that show the same thing in both pictures, spread softly. Worked out small.
  const w = Math.max(8, Math.round(W / 4)), h = Math.max(8, Math.round(H / 4)), m = w * h, sum = [new Float32Array(m), new Float32Array(m), new Float32Array(m)], weight = new Float32Array(m);
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const i = y * W + x, la = lum(a, i), lr = lum(r, i), q = Math.log(la / lr);
    if (Math.abs(q) > 0.45 || mine(i) || (la > 250 && lr > 250)) continue; // another thing, or the product itself
    const k = Math.min(h - 1, (y * h / H) | 0) * w + Math.min(w - 1, (x * w / W) | 0), u = 1 / (1 + (q / 0.25) ** 2);
    weight[k]! += u;
    for (let c = 0; c < 3; c++) { const own = Math.log((a[i * 3 + c]! + 6) / (r[i * 3 + c]! + 6)); sum[c]![k]! += u * (q + (q > 0.05 ? clamp(own - q, -0.06, 0.06) : 0)); } // only light that was added may bring its colour
  }
  // A small constant weight for "no change", so that places without any common pixel stay as they are in the photo.
  const spread = (v: Float32Array) => { let s = v; for (let k = 0; k < 3; k++) s = blurred(s, w, h, 4); return s; };
  const total = spread(weight), light = sum.map((s) => { const b = spread(s); return b.map((v, k) => v / (total[k]! + 0.15)); });
  const at = (f: Float32Array, x: number, y: number) => {
    const fx = clamp((x + 0.5) * w / W - 0.5, 0, w - 1), fy = clamp((y + 0.5) * h / H - 0.5, 0, h - 1), x0 = fx | 0, y0 = fy | 0, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), dx = fx - x0, dy = fy - y0;
    return (f[y0 * w + x0]! * (1 - dx) + f[y0 * w + x1]! * dx) * (1 - dy) + (f[y1 * w + x0]! * (1 - dx) + f[y1 * w + x1]! * dx) * dy;
  };
  const lit = Buffer.alloc(n * 3), out = Buffer.alloc(n * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) { const i = (y * W + x) * 3 + c; lit[i] = clamp(Math.round((r[i]! + 6) * Math.exp(clamp(at(light[c]!, x, y), -0.4, 0.4)) - 6), 0, 255); }
  const more = await reachingOut(a, lit, (i) => exact[i]! > 128, (i) => (other ? other.data[i * other.ch]! > 128 : false), inside, pieces, W, H);
  for (let i = 0; i < n; i++) {
    const z = Math.max(zone.data[i * zone.ch]!, more.joined ? more.joined.data[i * more.joined.ch]! : 0) / 255 * (other ? 1 - other.data[i * other.ch]! / 255 : 1) * (more.stray && !mine(i) ? 1 - more.stray.data[i * more.stray.ch]! / 255 : 1);
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(z * a[i * 3 + c]! + (1 - z) * lit[i * 3 + c]!);
  }
  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
}

/**
 * Things of the room beside a product that the model changed (the edge of a TV panel, a toy): strong differences that are not joined to the
 * product. They come from the photo as well. A product drawn larger than planned and its shadow are joined to it and stay.
 */
async function foreign(a: Buffer, r: Buffer, mine: (i: number) => boolean, zones: Rect[], W: number, H: number, lum: (b: Buffer, i: number) => number): Promise<{ data: Buffer; ch: number } | null> {
  const w = Math.ceil(W / 2), h = Math.ceil(H / 2), state = new Uint8Array(w * h), queue: number[] = []; // 1 = strongly changed, 2 = joined to a product
  const within = (l: Rect[], x: number, y: number, m: number) => l.some((p) => x >= p.x - m && x < p.x + p.w + m && y >= p.y - m && y < p.y + p.h + m);
  const changed = (i: number) => Math.abs(Math.log(lum(a, i) / lum(r, i))) > 0.4 || [0, 1, 2].some((c) => Math.abs(Math.log((a[i * 3 + c]! + 12) / (r[i * 3 + c]! + 12))) > 0.55);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = Math.min(W - 1, x * 2), Y = Math.min(H - 1, y * 2), i = Y * W + X;
    if (mine(i)) { state[y * w + x] = 2; queue.push(y * w + x); }
    else if (within(zones, X, Y, 14) && changed(i)) state[y * w + x] = 1;
  }
  while (queue.length) {
    const k = queue.pop()!, x = k % w, y = (k / w) | 0;
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) if (nx >= 0 && ny >= 0 && nx < w && ny < h && state[ny * w + nx] === 1) { state[ny * w + nx] = 2; queue.push(ny * w + nx); }
  }
  // Single points are noise and moved edges; a changed thing is a patch.
  const mask = Buffer.alloc(w * h); let n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let c = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) if (state[(y + v) * w + x + u] === 1) c++;
    if (c >= 7) { mask[y * w + x] = 255; n++; }
  }
  if (!n) return null;
  const wide = await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).blur(2.5).linear(6, 0).toColourspace("b-w").raw().toBuffer();
  const { data, info } = await sharp(wide, { raw: { width: w, height: h, channels: 1 } }).resize(W, H, { fit: "fill" }).blur(1.5).raw().toBuffer({ resolveWithObject: true });
  // Never over the product itself.
  for (let i = 0; i < W * H; i++) if (mine(i)) data[i * info.channels] = 0;
  return { data, ch: info.channels };
}

/**
 * A product that was drawn much too large reaches out of its zone. It is kept in one piece, never cut off: the check then sees its real size and
 * asks for a correction. Only what is joined to the product and is no change of light counts, up to one product size away.
 * `stray`: something else that crosses the edge of a zone (an invented vase next to a table); half of it must not stay behind.
 */
async function reachingOut(a: Buffer, lit: Buffer, mine: (i: number) => boolean, other: (i: number) => boolean, zones: Rect[], pieces: Piece[], W: number, H: number): Promise<Record<"joined" | "stray", { data: Buffer; ch: number } | null>> {
  const w = Math.ceil(W / 2), h = Math.ceil(H / 2), full = (k: number) => Math.min(H - 1, ((k / w) | 0) * 2) * W + Math.min(W - 1, (k % w) * 2);
  const differs = new Uint8Array(w * h), state = new Uint8Array(w * h), queue: number[] = [];
  const reach = pieces.map(({ rect: p }) => ({ x: p.x - p.w, y: p.y - p.h * 0.8, w: p.w * 3, h: p.h * 2.6 })), within = (l: Rect[], x: number, y: number) => l.some((p) => x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h);
  for (let k = 0; k < w * h; k++) { const i = full(k) * 3; if (!other(i / 3) && Math.max(Math.abs(a[i]! - lit[i]!), Math.abs(a[i + 1]! - lit[i + 1]!), Math.abs(a[i + 2]! - lit[i + 2]!)) > 20) differs[k] = 1; }
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const k = y * w + x;
    if (mine(full(k))) { state[k] = 2; queue.push(k); continue; }
    if (!within(reach, x * 2, y * 2)) continue;
    let c = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) c += differs[k + v * w + u]!;
    if (c >= 7) state[k] = 1; // a patch, not a line that moved by a pixel
  }
  while (queue.length) { const k = queue.pop()!; for (const q of [k - 1, k + 1, k - w, k + w]) if (state[q] === 1) { state[q] = 2; queue.push(q); } }
  const inZone = (k: number) => within(zones, (k % w) * 2, ((k / w) | 0) * 2), enough = 0.02 / 4 * Math.min(...pieces.map(({ rect: p }) => p.w * p.h));
  const joined = Buffer.alloc(w * h), stray = Buffer.alloc(w * h); let out = 0, crossing = false;
  for (let k = 0; k < w * h; k++) if (state[k] === 2) { joined[k] = 255; if (!inZone(k)) out++; }
  for (let k = 0; k < w * h; k++) {
    if (state[k] !== 1) continue;
    const patch = [k]; let ins = 0; state[k] = 3;
    for (let j = 0; j < patch.length; j++) { const p = patch[j]!; if (inZone(p)) ins++; for (const q of [p - 1, p + 1, p - w, p + w]) if (state[q] === 1) { state[q] = 3; patch.push(q); } }
    if (Math.min(ins, patch.length - ins) >= enough) { crossing = true; for (const p of patch) stray[p] = 255; }
  }
  // A few pixels wider, with small gaps closed.
  const spread = async (mask: Buffer, by: number) => {
    const wide = await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).blur(by).linear(5, 0).toColourspace("b-w").raw().toBuffer();
    const { data, info } = await sharp(wide, { raw: { width: w, height: h, channels: 1 } }).resize(W, H, { fit: "fill" }).blur(2).raw().toBuffer({ resolveWithObject: true });
    return { data, ch: info.channels };
  };
  return { joined: out >= enough ? await spread(joined, 3) : null, stray: crossing ? await spread(stray, 5) : null };
}

/** Mean over a square of ±s, in two passes. */
function blurred(v: Float32Array, w: number, h: number, s: number): Float32Array {
  const pass = (src: Float32Array, len: number, lines: number, step: number, next: number) => {
    const out = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) {
      let sum = 0;
      for (let k = -s; k <= s; k++) sum += src[l * next + clamp(k, 0, len - 1) * step]!;
      for (let k = 0; k < len; k++) { out[l * next + k * step] = sum / (2 * s + 1); sum += src[l * next + Math.min(len - 1, k + s + 1) * step]! - src[l * next + Math.max(0, k - s) * step]!; }
    }
    return out;
  };
  return pass(pass(v, w, h, 1, w), h, w, w, 1);
}

/**
 * Compositing helpers shared by the placement renderer (plan-render.ts) and the AI blending step:
 *  - colour/light matching of product photos to the room;
 *  - checking whether an AI-blended image kept every product in place, and restoring exact product pixels.
 * (Layout and sizing live in placement.ts; drawing in plan-render.ts.)
 */
import sharp from "sharp";

type Rect = { x: number; y: number; w: number; h: number };

/** Average colour of a region (for light/colour matching). */
export async function meanColour(img: Buffer, r: Rect): Promise<[number, number, number]> {
  const st = await sharp(img).extract({ left: Math.round(r.x), top: Math.round(r.y), width: Math.max(1, Math.round(r.w)), height: Math.max(1, Math.round(r.h)) }).stats();
  return [st.channels[0]!.mean, st.channels[1]!.mean, st.channels[2]!.mean];
}

/**
 * Matches a product photo to the room: brightness toward the room's light level and a
 * slight shift toward the room's colour cast (15%), so studio-lit products don't glow.
 */
export async function matchColour(cut: Buffer, room: [number, number, number]): Promise<Buffer> {
  const st = await sharp(cut).stats();
  const a = st.channels[3]?.mean ?? 255;
  if (a < 5) return cut;
  const prod = [0, 1, 2].map((c) => st.channels[c]!.mean) as [number, number, number];
  const roomL = (room[0] + room[1] + room[2]) / 3, prodL = (prod[0] + prod[1] + prod[2]) / 3 || 1;
  const bright = Math.min(1.12, Math.max(0.82, Math.pow(roomL / prodL, 0.3)));
  const mult = [0, 1, 2].map((c) => bright * (0.85 + 0.15 * Math.min(1.4, Math.max(0.7, (room[c]! / roomL) / ((prod[c]! || 1) / prodL)))));
  return sharp(cut).linear([mult[0]!, mult[1]!, mult[2]!, 1], [0, 0, 0, 0]).png().toBuffer();
}

/**
 * Mean grey-level difference (0–255) inside the product areas between an AI-blended image and the composite.
 * Low = the AI kept every product in place (lighting changes only); high = products moved, vanished or changed.
 */
export async function productAlignmentError(blended: Buffer, composite: Buffer, productLayer: Buffer, size: { width: number; height: number }): Promise<number> {
  const { width: W, height: H } = size;
  const gw = 96, gh = Math.round((96 * H) / W);
  const [a, c, m] = await Promise.all([
    sharp(blended).resize(W, H, { fit: "fill" }).greyscale().resize(gw, gh).raw().toBuffer(),
    sharp(composite).greyscale().resize(gw, gh).raw().toBuffer(),
    sharp(productLayer).extractChannel(3).resize(gw, gh).raw().toBuffer(),
  ]);
  let diff = 0, n = 0;
  for (let i = 0; i < gw * gh; i++) if (m[i]! > 200) { diff += Math.abs(a[i]! - c[i]!); n++; }
  return n === 0 ? 0 : diff / n;
}

/**
 * How much the AI changed the room OUTSIDE the placed products (mean grey-level difference, 0–255, on a coarse grid;
 * the product areas are widened so their new shadows do not count). High values mean the service reframed the photo or
 * added things that are not in the product list (e.g. a sofa or a rug).
 */
export async function roomChangeError(result: Buffer, guide: Buffer, productLayer: Buffer, size: { width: number; height: number }): Promise<number> {
  const { width: W, height: H } = size;
  const gw = 96, gh = Math.round((96 * H) / W);
  const [a, c, m] = await Promise.all([
    sharp(result).resize(W, H, { fit: "fill" }).greyscale().resize(gw, gh).raw().toBuffer(),
    sharp(guide).greyscale().resize(gw, gh).raw().toBuffer(),
    sharp(productLayer).extractChannel(3).resize(gw, gh).blur(3).raw().toBuffer(),
  ]);
  let diff = 0, n = 0;
  for (let i = 0; i < gw * gh; i++) if (m[i]! < 8) { diff += Math.abs(a[i]! - c[i]!); n++; }
  return n === 0 ? 0 : diff / n;
}

/**
 * After AI blending, puts the exact product pixels back (so products stay identical to the
 * catalog photos) — but only if the AI kept everything in place; otherwise keeps the AI image.
 */
export async function reapplyProducts(blended: Buffer, composite: Buffer, productLayer: Buffer, size: { width: number; height: number }) {
  const { width: W, height: H } = size;
  const ai = await sharp(blended).resize(W, H, { fit: "fill" }).toBuffer();
  const aligned = (await productAlignmentError(ai, composite, productLayer, size)) < 38;
  if (!aligned) return { image: await sharp(ai).jpeg({ quality: 92 }).toBuffer(), exactProducts: false };
  // Feather the product edges by ~1px so they sit naturally in the AI-lit scene.
  const soft = await sharp(productLayer).blur(0.6).png().toBuffer();
  return { image: await sharp(ai).composite([{ input: soft }]).jpeg({ quality: 92 }).toBuffer(), exactProducts: true };
}

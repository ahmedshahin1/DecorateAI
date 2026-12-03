/**
 * Places the REAL product cut-outs into the client's room photo.
 *
 * Deterministic layout (no AI): finds the floor/wall line, derives a pixels-per-cm
 * scale from a typical 270 cm wall, sizes each product from its real catalog
 * dimensions with simple perspective (closer to the camera = larger), puts each
 * product type in a sensible slot, and adds soft contact shadows. An AI pass can
 * then blend lighting (see pipeline.ts) — but the products themselves are the
 * merchant's own photos, so the picture shows what the client can actually buy.
 */
import sharp from "sharp";

export type PlacedItem = {
  role: string;
  cutout: Buffer; // RGBA PNG, tightly cropped
  cutW: number;
  cutH: number;
  widthCm: number | null;
  heightCm: number | null;
  quantity: number;
};

type Box = { x: number; y: number; w: number; h: number; role: string; img: Buffer; shadow: boolean };

/** Typical sizes when the catalog has no dimensions (cm): [height, width]. */
const DEFAULT_CM: Record<string, [number, number]> = {
  coffee_table: [42, 110], side_table: [52, 45], dining_table: [75, 180], console: [80, 120], counter: [95, 160],
  seating: [80, 90], floor_lamp: [160, 40], table_lamp: [55, 30], lighting: [45, 40], pendant_light: [45, 40],
  wall_light: [30, 20], planter: [75, 50], fountain: [120, 90], sink: [45, 60], bathroom: [60, 60], mirror: [100, 70],
  wall_art: [90, 70], decor: [30, 20], fireplace: [110, 120],
};

/** Finds the strongest long horizontal edge in the lower-middle band (floor meets wall). */
async function floorLine(room: Buffer, W: number, H: number): Promise<number> {
  const g = await sharp(room).greyscale().resize(W, H).raw().toBuffer();
  let best = Math.round(H * 0.62), bestScore = 0;
  for (let y = Math.round(H * 0.42); y < Math.round(H * 0.82); y++) {
    let score = 0;
    for (let x = Math.round(W * 0.2); x < Math.round(W * 0.8); x++) score += Math.abs(g[(y + 1) * W + x]! - g[(y - 1) * W + x]!);
    if (score > bestScore) {
      bestScore = score;
      best = y;
    }
  }
  // Weak edge = no visible floor line: keep a typical eye-level horizon.
  return bestScore / (W * 0.6) < 6 ? Math.round(H * 0.62) : best;
}

export async function composeRoom(roomJpeg: Buffer, items: PlacedItem[], size: { width: number; height: number }) {
  const W = size.width, H = size.height;
  const room = await sharp(roomJpeg).resize(W, H, { fit: "cover" }).jpeg().toBuffer();
  const fy = await floorLine(room, W, H);
  const ppcWall = fy / 270; // px per cm at the back wall
  const ppcAt = (y: number) => ppcWall * (1 + 0.8 * Math.max(0, (y - fy) / Math.max(1, H - fy)));
  const depth = (t: number) => fy + t * (H - fy); // 0 = at the wall, 1 = bottom edge

  const used: Record<string, number> = {};
  const next = (role: string) => (used[role] = (used[role] ?? 0) + 1) - 1;
  const boxes: Box[] = [];
  const supports: Record<string, Box> = {};

  /** Real size in cm → pixels: fit BOTH the known/typical width and height (never stretch the photo). */
  const sizeFor = async (it: PlacedItem, ppc: number, maxW: number, maxH: number) => {
    const [dh, dw] = DEFAULT_CM[it.role] ?? [60, 50];
    // Height is the most reliable (photos may show several pieces side by side); then width; then typical sizes.
    const fit = it.heightCm ? (it.heightCm * ppc) / it.cutH : it.widthCm ? (it.widthCm * ppc) / it.cutW : Math.min((dw * ppc) / it.cutW, (dh * ppc) / it.cutH);
    // A photo may show a set; never let it grow past ~2.5x the listed width.
    const setCap = it.widthCm ? (it.widthCm * 2.5 * ppc) / it.cutW : Infinity;
    const k = Math.min(fit, setCap, maxW / it.cutW, maxH / it.cutH);
    const w = Math.max(12, Math.round(it.cutW * k));
    const h = Math.max(12, Math.round(it.cutH * k));
    return { w, h, img: await sharp(it.cutout).resize(w, h, { fit: "fill" }).png().toBuffer() };
  };

  // Each role: slot list of [x fraction, depth t] (floor) or special anchors.
  // Designer-style grouping: a seating/table group in the middle-front, lamps and plants framing it.
  const FLOOR: Record<string, [number, number][]> = {
    coffee_table: [[0.5, 0.64], [0.5, 0.82]], dining_table: [[0.5, 0.58]], seating: [[0.27, 0.52], [0.73, 0.52]],
    side_table: [[0.31, 0.56], [0.69, 0.56], [0.5, 0.4]], floor_lamp: [[0.19, 0.42], [0.81, 0.42]],
    planter: [[0.1, 0.55], [0.9, 0.55], [0.14, 0.22], [0.86, 0.22]], fountain: [[0.78, 0.5]],
    console: [[0.5, 0.05]], counter: [[0.5, 0.08]], fireplace: [[0.5, 0.02]], decor: [[0.6, 0.72]],
  };

  for (const it of [...items].sort((a, b) => order(a.role) - order(b.role))) {
    for (let n = 0; n < Math.min(it.quantity, 2); n++) {
      const i = next(it.role);
      const role = it.role;
      if (role === "pendant_light" || role === "lighting") {
        const xs = [0.5, 0.32, 0.68];
        const s = await sizeFor(it, ppcWall * 1.15, W * 0.3, fy * 0.55);
        boxes.push({ x: Math.round(W * xs[i % 3]! - s.w / 2), y: 0, w: s.w, h: s.h, role, img: s.img, shadow: false });
      } else if (role === "wall_art" || role === "mirror" || role === "wall_light" || role === "sink" || role === "bathroom") {
        const xs = role === "wall_light" ? [0.28, 0.72] : role === "mirror" ? [0.7, 0.3] : [0.3, 0.7, 0.5];
        const s = await sizeFor(it, ppcWall, W * 0.35, fy * 0.6);
        const cy = role === "sink" || role === "bathroom" ? fy - 80 * ppcWall + s.h / 2 : fy * (role === "wall_light" ? 0.42 : 0.48);
        boxes.push({ x: Math.round(W * xs[i % xs.length]! - s.w / 2), y: Math.round(cy - s.h / 2), w: s.w, h: s.h, role, img: s.img, shadow: false });
      } else if ((role === "table_lamp" || role === "decor") && (supports.side_table || supports.coffee_table || supports.console)) {
        const base = role === "table_lamp" ? supports.side_table ?? supports.console ?? supports.coffee_table! : supports.coffee_table ?? supports.side_table!;
        const s = await sizeFor(it, ppcAt(base.y + base.h), W * 0.2, H * 0.4);
        const topY = base.y + Math.round(base.h * 0.12);
        boxes.push({ x: Math.round(base.x + base.w / 2 - s.w / 2), y: topY - s.h, w: s.w, h: s.h, role, img: s.img, shadow: false });
      } else {
        const slots = FLOOR[role] ?? [[0.5 + (i % 2 ? 0.2 : -0.2), 0.5]];
        const [fx, t] = slots[i % slots.length]!;
        const cof = supports.coffee_table ?? supports.dining_table;
        // Side tables flank the coffee table (just outside it, slightly behind) when there is one.
        const flank = role === "side_table" && cof && i < 2;
        const baseY = flank ? cof.y + cof.h - Math.round((H - fy) * 0.05) : depth(t);
        const s = await sizeFor(it, ppcAt(baseY), role === "coffee_table" || role === "dining_table" ? W * 0.42 : W * 0.3, H * 0.85);
        const gap = Math.round(W * 0.025);
        const wantX = flank ? (i === 0 ? cof.x - gap - s.w : cof.x + cof.w + gap) : Math.round(W * fx - s.w / 2);
        const x = Math.min(W - s.w, Math.max(0, wantX));
        const box = { x, y: Math.round(baseY - s.h), w: s.w, h: s.h, role, img: s.img, shadow: true };
        boxes.push(box);
        if (!supports[role]) supports[role] = box;
      }
    }
  }

  // Draw back-to-front: wall/ceiling items, then floor items by their base line.
  boxes.sort((a, b) => (a.shadow === b.shadow ? a.y + a.h - (b.y + b.h) : a.shadow ? 1 : -1));
  const layers: { input: Buffer; left: number; top: number }[] = [];
  const isShadow: boolean[] = [];
  for (const b of boxes) {
    if (b.shadow) {
      const sw = Math.round(b.w * 0.95), sh = Math.max(6, Math.round(b.w * 0.12));
      const svg = `<svg width="${sw + 40}" height="${sh + 40}"><ellipse cx="${(sw + 40) / 2}" cy="${(sh + 40) / 2}" rx="${sw / 2}" ry="${sh / 2}" fill="black" fill-opacity="0.38"/></svg>`;
      const shadow = await sharp(Buffer.from(svg)).blur(Math.max(2, sh / 3)).png().toBuffer();
      layers.push({ input: shadow, left: Math.max(0, b.x + Math.round((b.w - sw) / 2) - 20), top: Math.min(H - sh - 40, Math.max(0, b.y + b.h - Math.round(sh / 2) - 20)) });
      isShadow.push(true);
    }
    // Clip to the canvas (sharp requires overlays inside the image).
    const left = Math.max(0, b.x), top = Math.max(0, b.y);
    const cropL = left - b.x, cropT = top - b.y;
    const w = Math.min(b.w - cropL, W - left), h = Math.min(b.h - cropT, H - top);
    if (w < 4 || h < 4) continue;
    const img = cropL || cropT || w !== b.w || h !== b.h ? await sharp(b.img).extract({ left: cropL, top: cropT, width: w, height: h }).png().toBuffer() : b.img;
    layers.push({ input: img, left, top });
    isShadow.push(false);
  }
  const out = await sharp(room).composite(layers).jpeg({ quality: 92 }).toBuffer();
  // Products only (no room, no shadows), full canvas, for re-applying exact product pixels after AI blending.
  const productLayers = layers.filter((_, i) => !isShadow[i]);
  const productLayer = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(productLayers)
    .png()
    .toBuffer();
  return { image: out, productLayer, floorY: fy, placed: boxes.length };
}

/** Supports (tables) are placed before the things that stand on them. */
function order(role: string) {
  if (["coffee_table", "dining_table", "console", "counter"].includes(role)) return 0;
  if (role === "side_table") return 1;
  return role === "table_lamp" || role === "decor" ? 3 : 2;
}

/** Visible size from a size label: width = longest of W / L / D (diameter), height = H. Unknown → null. */
export function visibleDims(label: string | null | undefined): { widthCm: number | null; heightCm: number | null } {
  const t = (label ?? "").replace(/,/g, ".");
  const nums = (re: RegExp) => [...t.matchAll(re)].map((m) => Number(m[1])).filter((n) => n > 0 && n < 1000);
  const across = nums(/\b(?:W|L|D|Dia|D1|D2|Width|Length|Diameter)\s*[:=]?\s*(\d+(?:\.\d+)?)/gi);
  const tall = nums(/\b(?:H|Height)\s*[:=]?\s*(\d+(?:\.\d+)?)/gi);
  return { widthCm: across.length ? Math.max(...across) : null, heightCm: tall.length ? Math.max(...tall) : null };
}

/**
 * After AI blending, puts the exact product pixels back (so products stay identical to the
 * catalog photos) — but only if the AI kept everything in place; otherwise keeps the AI image.
 */
export async function reapplyProducts(blended: Buffer, composite: Buffer, productLayer: Buffer, size: { width: number; height: number }) {
  const { width: W, height: H } = size;
  const ai = await sharp(blended).resize(W, H, { fit: "fill" }).toBuffer();
  // Alignment check on a small grid: mean difference inside the product areas.
  const gw = 96, gh = Math.round((96 * H) / W);
  const [a, c, m] = await Promise.all([
    sharp(ai).greyscale().resize(gw, gh).raw().toBuffer(),
    sharp(composite).greyscale().resize(gw, gh).raw().toBuffer(),
    sharp(productLayer).extractChannel(3).resize(gw, gh).raw().toBuffer(),
  ]);
  let diff = 0, n = 0;
  for (let i = 0; i < gw * gh; i++) if (m[i]! > 200) { diff += Math.abs(a[i]! - c[i]!); n++; }
  const aligned = n === 0 || diff / n < 38;
  if (!aligned) return { image: await sharp(ai).jpeg({ quality: 92 }).toBuffer(), exactProducts: false };
  // Feather the product edges by ~1px so they sit naturally in the AI-lit scene.
  const soft = await sharp(productLayer).blur(0.6).png().toBuffer();
  return { image: await sharp(ai).composite([{ input: soft }]).jpeg({ quality: 92 }).toBuffer(), exactProducts: true };
}

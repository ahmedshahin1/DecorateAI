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

type Box = { x: number; y: number; w: number; h: number; role: string; img: Buffer; shadow: boolean; z?: number };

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

/** Something already in the room (from detection), in output-image pixels. */
export type RoomObstacle = { label: string; x: number; y: number; w: number; h: number };

type Rect = { x: number; y: number; w: number; h: number };
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Average colour of a region (for light/colour matching). */
async function meanColour(img: Buffer, r: Rect): Promise<[number, number, number]> {
  const st = await sharp(img).extract({ left: Math.round(r.x), top: Math.round(r.y), width: Math.max(1, Math.round(r.w)), height: Math.max(1, Math.round(r.h)) }).stats();
  return [st.channels[0]!.mean, st.channels[1]!.mean, st.channels[2]!.mean];
}

/**
 * Matches a product photo to the room: brightness toward the room's light level and a
 * slight shift toward the room's colour cast (15%), so studio-lit products don't glow.
 */
async function matchColour(cut: Buffer, room: [number, number, number]): Promise<Buffer> {
  const st = await sharp(cut).stats();
  const a = st.channels[3]?.mean ?? 255;
  if (a < 5) return cut;
  const prod = [0, 1, 2].map((c) => st.channels[c]!.mean) as [number, number, number];
  const roomL = (room[0] + room[1] + room[2]) / 3, prodL = (prod[0] + prod[1] + prod[2]) / 3 || 1;
  const bright = Math.min(1.12, Math.max(0.82, Math.pow(roomL / prodL, 0.3)));
  const mult = [0, 1, 2].map((c) => bright * (0.85 + 0.15 * Math.min(1.4, Math.max(0.7, (room[c]! / roomL) / ((prod[c]! || 1) / prodL)))));
  return sharp(cut).linear([mult[0]!, mult[1]!, mult[2]!, 1], [0, 0, 0, 0]).png().toBuffer();
}

export async function composeRoom(roomJpeg: Buffer, items: PlacedItem[], size: { width: number; height: number }, obstacles: RoomObstacle[] = []) {
  const W = size.width, H = size.height;
  const room = await sharp(roomJpeg).resize(W, H, { fit: "cover" }).jpeg().toBuffer();
  const fy = await floorLine(room, W, H);
  const ppcWall = fy / 270; // px per cm at the back wall
  const ppcAt = (y: number) => ppcWall * (1 + 0.8 * Math.max(0, (y - fy) / Math.max(1, H - fy)));
  const depth = (t: number) => fy + t * (H - fy); // 0 = at the wall, 1 = bottom edge
  const floorTone = await meanColour(room, { x: W * 0.2, y: fy + (H - fy) * 0.3, w: W * 0.6, h: (H - fy) * 0.4 });
  const wallTone = await meanColour(room, { x: W * 0.25, y: fy * 0.35, w: W * 0.5, h: fy * 0.4 });
  const lightTone: [number, number, number] = [0, 1, 2].map((c) => (floorTone[c]! + wallTone[c]! * 2) / 3) as [number, number, number];

  const doors = obstacles.filter((o) => /door/i.test(o.label));
  const windows = obstacles.filter((o) => /window/i.test(o.label));
  // Existing furniture standing on the floor (its bottom edge is below the floor line).
  const furniture = obstacles.filter((o) => !/door|window/i.test(o.label) && o.y + o.h > fy);

  const used: Record<string, number> = {};
  const next = (role: string) => (used[role] = (used[role] ?? 0) + 1) - 1;
  const boxes: Box[] = [];
  const supports: Record<string, Box> = {};
  const report: { role: string; placed: boolean }[] = [];

  /** Real size in cm → pixels: height first (photos may show several pieces), then width, then typical size. */
  const sizeFor = async (it: PlacedItem, ppc: number, maxW: number, maxH: number) => {
    const [dh, dw] = DEFAULT_CM[it.role] ?? [60, 50];
    const fit = it.heightCm ? (it.heightCm * ppc) / it.cutH : it.widthCm ? (it.widthCm * ppc) / it.cutW : Math.min((dw * ppc) / it.cutW, (dh * ppc) / it.cutH);
    const setCap = it.widthCm ? (it.widthCm * 2.5 * ppc) / it.cutW : Infinity;
    const k = Math.min(fit, setCap, maxW / it.cutW, maxH / it.cutH);
    const w = Math.max(12, Math.round(it.cutW * k));
    const h = Math.max(12, Math.round(it.cutH * k));
    const coloured = await matchColour(it.cutout, lightTone);
    return { w, h, img: await sharp(coloured).resize(w, h, { fit: "fill" }).png().toBuffer() };
  };

  /** Floor footprint of an item standing at baseY: a thin band at its base (used for collisions). */
  const footprint = (x: number, w: number, baseY: number): Rect => {
    const band = Math.max(8, (H - fy) * 0.07);
    return { x, y: baseY - band, w, h: band * 2 };
  };
  const placedFootprints: Rect[] = [];
  const placedRects: Rect[] = [];

  /** Tries the preferred spots, then nearby ones, until an item fits on free floor. */
  const placeOnFloor = async (it: PlacedItem, prefs: [number, number][], maxW: number) => {
    const candidates: [number, number][] = [];
    for (const [fx, t] of prefs) for (const dx of [0, -0.07, 0.07, -0.14, 0.14, -0.22, 0.22]) for (const dt of [0, -0.08, 0.08, 0.16]) candidates.push([fx + dx, Math.min(0.92, Math.max(0.04, t + dt))]);
    let best: { x: number; baseY: number; s: Awaited<ReturnType<typeof sizeFor>>; pen: number } | null = null;
    for (const [fx, t] of candidates) {
      const baseY = depth(t);
      const s = await sizeFor(it, ppcAt(baseY), maxW, H * 0.85);
      const x = Math.round(W * fx - s.w / 2);
      // Distance from the nearest preferred spot (earlier preferences slightly favoured).
      let pen = Math.min(...prefs.map(([px, pt], k) => Math.abs(fx - px) * 2 + Math.abs(t - pt) + k * 0.05));
      if (x < 0 || x + s.w > W || baseY - s.h < 0) pen += 50;
      const fp = footprint(x, s.w, baseY);
      const rect = { x, y: baseY - s.h, w: s.w, h: s.h };
      for (const p of placedFootprints) if (overlap(fp, { ...p, x: p.x - W * 0.015, w: p.w + W * 0.03 }) > 0) pen += 60;
      for (const r of placedRects) if (overlap(rect, r) > 0.3 * Math.min(rect.w * rect.h, r.w * r.h)) pen += 12;
      for (const f of furniture) if (overlap(fp, f) > 0 || overlap(rect, f) > 0.25 * rect.w * rect.h) pen += 40;
      for (const d of doors) if (t < 0.7 && x < d.x + d.w && x + s.w > d.x) pen += 25; // keep doorways clear
      if (!best || pen < best.pen) best = { x, baseY, s, pen };
      if (pen < 0.05) break;
    }
    return best!;
  };

  // Each role: preferred [x fraction, depth t] spots (designer-style grouping).
  const FLOOR: Record<string, [number, number][]> = {
    coffee_table: [[0.5, 0.6]], dining_table: [[0.5, 0.55]], seating: [[0.28, 0.5], [0.72, 0.5]],
    side_table: [[0.3, 0.55], [0.7, 0.55], [0.5, 0.35]], floor_lamp: [[0.18, 0.4], [0.82, 0.4]],
    planter: [[0.1, 0.5], [0.9, 0.5], [0.15, 0.2], [0.85, 0.2]], fountain: [[0.78, 0.5]],
    console: [[0.5, 0.04]], counter: [[0.5, 0.06]], fireplace: [[0.5, 0.02]], decor: [[0.62, 0.7]],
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
        const s = await sizeFor(it, ppcWall, W * 0.35, fy * 0.6);
        const cy = role === "sink" || role === "bathroom" ? fy - 80 * ppcWall + s.h / 2 : fy * (role === "wall_light" ? 0.42 : 0.48);
        // Pick a free stretch of wall: not over a window/door or another wall item.
        const xs = role === "wall_light" ? [0.28, 0.72, 0.4, 0.6] : [0.5, 0.3, 0.7, 0.2, 0.8];
        let x = Math.round(W * xs[0]! - s.w / 2);
        for (const fx of xs) {
          const cand = { x: Math.round(W * fx - s.w / 2), y: Math.round(cy - s.h / 2), w: s.w, h: s.h };
          if ([...windows, ...doors].some((o) => overlap(cand, o) > 0) || placedRects.some((r) => overlap(cand, r) > 0)) continue;
          x = cand.x;
          break;
        }
        const box = { x, y: Math.round(cy - s.h / 2), w: s.w, h: s.h, role, img: s.img, shadow: false };
        boxes.push(box);
        placedRects.push(box);
      } else if ((role === "table_lamp" || role === "decor") && (supports.side_table || supports.coffee_table || supports.console)) {
        const base = role === "table_lamp" ? supports.side_table ?? supports.console ?? supports.coffee_table! : supports.coffee_table ?? supports.side_table!;
        const s = await sizeFor(it, ppcAt(base.y + base.h), W * 0.2, H * 0.4);
        // Stand on the visible table top (upper third of the table photo), off-centre to avoid props.
        const topY = base.y + Math.round(base.h * (base.role === "coffee_table" ? 0.32 : 0.14));
        // Drawn right after the table it stands on (z just above the table's base line).
        const offset = base.role === "coffee_table" ? base.w * 0.18 : 0;
        boxes.push({ x: Math.round(base.x + base.w / 2 - s.w / 2 - offset), y: topY - s.h, w: s.w, h: s.h, role, img: s.img, shadow: false, z: base.y + base.h + 0.5 });
      } else {
        const cof = supports.coffee_table ?? supports.dining_table;
        let prefs = FLOOR[role] ?? [[0.5 + (i % 2 ? 0.2 : -0.2), 0.5]];
        prefs = [...prefs.slice(i % prefs.length), ...prefs.slice(0, i % prefs.length)];
        // Side tables flank the coffee table when there is one.
        if (role === "side_table" && cof && i < 2) {
          const baseT = (cof.y + cof.h - fy) / (H - fy) - 0.04;
          const left: [number, number] = [(cof.x - W * 0.07) / W, baseT], right: [number, number] = [(cof.x + cof.w + W * 0.07) / W, baseT];
          prefs = [...(i === 0 ? [left, right] : [right, left]), ...prefs];
        }
        const maxW = role === "coffee_table" || role === "dining_table" ? W * 0.42 : W * 0.3;
        const p = await placeOnFloor(it, prefs, maxW);
        const box = { x: p.x, y: Math.round(p.baseY - p.s.h), w: p.s.w, h: p.s.h, role, img: p.s.img, shadow: true };
        boxes.push(box);
        placedFootprints.push(footprint(p.x, p.s.w, p.baseY));
        placedRects.push(box);
        if (!supports[role]) supports[role] = box;
      }
      report.push({ role, placed: true });
    }
  }

  // Draw back-to-front: wall/ceiling items, then floor items by their base line.
  // z: wall/ceiling items first (0), floor items by base line, items on tables right after their table.
  const zOf = (b: Box) => b.z ?? (b.shadow ? b.y + b.h : 0);
  boxes.sort((a, b) => zOf(a) - zOf(b));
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
  const productLayer = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(layers.filter((_, i) => !isShadow[i]))
    .png()
    .toBuffer();
  return { image: out, productLayer, floorY: fy, placed: boxes.length, report };
}

/** Supports (tables) are placed before the things that stand on them. */
function order(role: string) {
  if (["coffee_table", "dining_table", "console", "counter"].includes(role)) return 0;
  if (role === "side_table") return 1;
  return role === "table_lamp" || role === "decor" ? 3 : 2;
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

/** Visible size from a size label: width = longest of W / L / D (diameter), height = H. Unknown → null. */
export function visibleDims(label: string | null | undefined): { widthCm: number | null; heightCm: number | null } {
  const t = (label ?? "").replace(/,/g, ".");
  const nums = (re: RegExp) => [...t.matchAll(re)].map((m) => Number(m[1])).filter((n) => n > 0 && n < 1000);
  const across = nums(/\b(?:W|L|D|Dia|D1|D2|Width|Length|Diameter)\s*[:=]?\s*(\d+(?:\.\d+)?)/gi);
  const tall = nums(/\b(?:H|Height)\s*[:=]?\s*(\d+(?:\.\d+)?)/gi);
  return { widthCm: across.length ? Math.max(...across) : null, heightCm: tall.length ? Math.max(...tall) : null };
}

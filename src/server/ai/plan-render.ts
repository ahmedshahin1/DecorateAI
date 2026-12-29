/**
 * Renders a PlacementPlan (placement.ts) into the room photo, plus an optional debug overlay.
 *
 *  - Every planned instance is drawn (quantity-aware), farthest first, so nearer pieces overlap farther ones.
 *  - Pieces on a table are drawn right after the table they stand on.
 *  - Floor shadows are the product's real footprint projected onto the floor (perspective-correct
 *    quadrilateral, blurred) plus a darker contact line at the base.
 *  - Only a seat may be mirrored (turned to face the group); any other product keeps the side its photo shows.
 *  - Pendants get a cord up to the ceiling. Wall pieces get a soft drop shadow.
 *  - Product colours are nudged toward the room's light (compose.ts matchColour).
 * The debug overlay shows what the planner saw: floor mask, horizon / floor / ceiling lines, a 50 cm floor
 * grid, detected objects, each footprint and box with size, scale and confidence.
 */
import sharp from "sharp";
import { matchColour, meanColour } from "./compose";
import type { Instance, PlacementPlan } from "./placement";
import { floorToImage, pointAt, type RoomGeometry } from "./room-geometry";

export type Layer = { input: Buffer; left: number; top: number };

const esc = (t: string) => t.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/** Clips an RGBA image to the canvas (sharp requires overlays inside the image). */
async function clipped(img: Buffer, x: number, y: number, w: number, h: number, W: number, H: number): Promise<Layer | null> {
  const left = Math.max(0, Math.round(x)), top = Math.max(0, Math.round(y));
  const cropL = left - Math.round(x), cropT = top - Math.round(y);
  const cw = Math.min(w - cropL, W - left), ch = Math.min(h - cropT, H - top);
  if (cw < 3 || ch < 3) return null;
  const out = cropL || cropT || cw !== w || ch !== h ? await sharp(img).extract({ left: cropL, top: cropT, width: cw, height: ch }).png().toBuffer() : img;
  return { input: out, left, top };
}

/** Projected footprint polygon (image px) of a floor instance. */
export function footprintPolygon(g: RoomGeometry, inst: Instance): [number, number][] | null {
  const f = inst.footprint;
  if (!f) return null;
  return ([[f.x0, f.z0], [f.x1, f.z0], [f.x1, f.z1], [f.x0, f.z1]] as const).map(([X, Z]) => {
    const p = floorToImage(g, X, Math.max(5, Z));
    return [p.x, p.y] as [number, number];
  });
}

/**
 * Prepares a cut-out for placement. Pendants: the photo includes the cord/rod above the shade; the catalog
 * height is the shade's, so thin rows at the top are trimmed (the renderer draws its own cord to the ceiling).
 */
export async function prepareCutout(role: string, png: Buffer): Promise<{ png: Buffer; width: number; height: number; trimmedTop: number }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  if (role !== "pendant_light" && role !== "lighting") {
    const skirt = [trimFloorSkirt(data, W, H), trimStudioFloor(data, W, H)].some(Boolean);
    const fringe = defringe(data, W, H);
    if (!skirt && !fringe) return { png, width: W, height: H, trimmedTop: 0 };
    const out = await sharp(data, { raw: { width: W, height: H, channels: 4 } }).trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 1 }).png().toBuffer();
    const m = await sharp(out).metadata();
    return { png: out, width: m.width ?? W, height: m.height ?? H, trimmedTop: 0 };
  }
  const rowW = new Array<number>(H).fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3]! > 128) rowW[y]!++;
  const max = Math.max(...rowW);
  // The shade = the largest block of wide rows (≥35% of the widest row, small gaps allowed). Everything above
  // it (cord, rod, ceiling cup, brackets) is removed; anything below (bulb, tassel) is kept.
  const blocks: { start: number; end: number; area: number }[] = [];
  let start = -1, area = 0, gap = 0;
  for (let y = 0; y <= H; y++) {
    const wide = y < H && rowW[y]! >= max * 0.35;
    if (wide) {
      if (start < 0) start = y;
      area += rowW[y]!;
      gap = 0;
    } else if (start >= 0 && (++gap > Math.max(2, H * 0.02) || y === H)) {
      blocks.push({ start, end: y - gap, area });
      start = -1;
      area = 0;
      gap = 0;
    }
  }
  // A lamp of two stacked parts with a short waist between them is one shade; a ceiling cup sits a cord's length away.
  let k = blocks.reduce((b, x, i) => (x.area > (blocks[b]?.area ?? -1) ? i : b), 0);
  while (k > 0 && blocks[k]!.start - blocks[k - 1]!.end <= H * 0.08 && blocks[k - 1]!.end - blocks[k - 1]!.start >= H * 0.12) k--;
  const top = blocks[k]?.start ?? 0;
  if (top <= H * 0.08) return { png, width: W, height: H, trimmedTop: 0 };
  const out = await sharp(png).extract({ left: 0, top, width: W, height: H - top }).png().toBuffer();
  return { png: out, width: W, height: H - top, trimmedTop: top };
}

/**
 * Studio photos often keep a patch of the white studio floor/shadow next to the base after background removal; in a
 * room it shows as a white blob. In the bottom 14 % of the cut-out, near-white low-saturation pixels that lie outside
 * the product's own horizontal extent (measured just above, at 72–86 % of its height) are made transparent.
 * Mutates `data`; returns true when something was removed.
 */
export function trimFloorSkirt(data: Buffer, W: number, H: number): boolean {
  const opaque = (x: number, y: number) => data[(y * W + x) * 4 + 3]! > 128;
  let x0 = W, x1 = -1;
  for (let y = Math.floor(H * 0.72); y < Math.floor(H * 0.86); y++) for (let x = 0; x < W; x++) if (opaque(x, y)) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
  if (x1 < 0) return false;
  const pad = Math.max(2, (x1 - x0) * 0.06);
  let removed = 0;
  for (let y = Math.floor(H * 0.86); y < H; y++) for (let x = 0; x < W; x++) {
    if (x >= x0 - pad && x <= x1 + pad) continue;
    const i = (y * W + x) * 4;
    if (data[i + 3]! < 8) continue;
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx > 185 && mx - mn < 40) { data[i + 3] = 0; removed++; }
  }
  return removed > W * 0.5;
}

/**
 * A smooth, near-white patch at the very bottom of the cut-out that ends before the product's own surface begins is the
 * photo studio's floor (seen under rough stone pieces and as a separate slab under wall mirrors). When the patch runs on
 * into the body it is the product itself (white cone, white pot) and stays. Mutates `data`; true when something was removed.
 */
export function trimStudioFloor(data: Buffer, W: number, H: number): boolean {
  const zone = Math.floor(H * 0.6), at = (x: number, y: number) => (y * W + x) * 4;
  const light = (i: number) => Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
  const pale = (i: number) => { const mx = light(i); return data[i + 3]! > 24 && mx > 205 && mx - Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 24; };
  const clear = (x: number, y: number) => x < 0 || y < 0 || x >= W || y >= H || data[at(x, y) + 3]! <= 24;
  const step = Math.max(1, Math.round(H / 400)), soft = Math.max(1, 450 / H); // small photos have steeper shadows
  const flat = (x: number, y: number) => {
    const i = at(x, y);
    for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]] as const) if (!clear(x + dx, y + dy) && Math.abs(light(at(x + dx, y + dy)) - light(i)) > 9 * soft) return false;
    return true;
  };
  const seen = new Uint8Array(W * H), drop: number[] = [];
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! > 128) opaque++;
  for (let y0 = zone + 1; y0 < H; y0++) for (let x0 = 0; x0 < W; x0++) {
    if (seen[y0 * W + x0] || !clear(x0, y0 + 1) || !pale(at(x0, y0)) || !flat(x0, y0)) continue;
    const q = [y0 * W + x0], part: number[] = [];
    let intoBody = false;
    seen[q[0]!] = 1;
    while (q.length) {
      const p = q.pop()!, x = p % W, y = (p / W) | 0;
      part.push(p);
      if (y <= zone) { intoBody = true; continue; }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx, ny = y + dy, n = ny * W + nx;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen[n] || !pale(n * 4) || !flat(nx, ny)) continue;
        seen[n] = 1; q.push(n);
      }
    }
    // Floor lies wide and low; a white foot or leg does not.
    let l = W, r = 0, t = H, b = 0;
    for (const p of part) { const x = p % W, y = (p / W) | 0; if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y; }
    // Floor has nothing of the product below it; a white band of the body does.
    const low = new Int32Array(r - l + 1).fill(-1);
    for (const p of part) { const x = p % W, y = (p / W) | 0; if (y > low[x - l]!) low[x - l] = y; }
    let over = 0;
    for (let x = l; x <= r; x++) { let n = 0; for (let y = low[x - l]! + 1; low[x - l]! >= 0 && y < H; y++) if (!clear(x, y)) n++; if (n > H * 0.02) over++; }
    if (over > 0.15 * (r - l + 1)) continue;
    if (!intoBody && part.length > opaque * 0.001 && part.length < opaque * 0.14 && r - l > 1.5 * (b - t)) drop.push(...part);
  }
  if (drop.length < opaque * 0.004) return false;
  const gone = new Uint8Array(W * H);
  for (const p of drop) gone[p] = 1;
  // The product's soft shadow on that floor: grey, colourless, getting darker slowly. If it runs on into the body, only the pale part goes.
  const grey = (i: number) => { const mx = light(i); return data[i + 3]! > 24 && mx > 120 && mx - Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 26; };
  const q = [...drop], shade: number[] = [], tried = new Uint8Array(gone);
  let intoBody = false;
  while (q.length && !intoBody) {
    const p = q.pop()!, x = p % W, y = (p / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx, ny = y + dy, n = ny * W + nx;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || tried[n] || !grey(n * 4) || Math.abs(light(n * 4) - light(p * 4)) > 12 * soft) continue;
      tried[n] = 1; shade.push(n); q.push(n);
      if (ny <= zone || shade.length > opaque * 0.14) intoBody = true;
    }
  }
  if (!intoBody) for (const p of shade) gone[p] = 1;
  for (let p = 0; p < gone.length; p++) if (gone[p]) data[p * 4 + 3] = 0;
  // Crumbs of the patch that are left: small loose parts below the line.
  const mark = new Uint8Array(W * H);
  for (let y0 = zone; y0 < H; y0++) for (let x0 = 0; x0 < W; x0++) {
    if (mark[y0 * W + x0] || clear(x0, y0)) continue;
    const part: number[] = [], w = [y0 * W + x0];
    let body = false;
    mark[w[0]!] = 1;
    while (w.length) {
      const p = w.pop()!, x = p % W, y = (p / W) | 0;
      part.push(p);
      if (y <= zone) body = true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = x + dx, ny = y + dy; if (ny >= zone && !clear(nx, ny) && !mark[ny * W + nx]) { mark[ny * W + nx] = 1; w.push(ny * W + nx); } }
    }
    if (!body && part.length < opaque * 0.01) for (const p of part) data[p * 4 + 3] = 0;
  }
  return true;
}

/**
 * Removes the 1-px light halo that background removal leaves on studio photos (edge pixels mixed with the white
 * backdrop), which reads as a white outline in a room. Mutates `data`; returns true when something was removed.
 */
export function defringe(data: Buffer, W: number, H: number): boolean {
  const clear: number[] = [];
  const t = (x: number, y: number) => x < 0 || y < 0 || x >= W || y >= H || data[(y * W + x) * 4 + 3]! < 64;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (data[i + 3]! < 64 || !(t(x - 1, y) || t(x + 1, y) || t(x, y - 1) || t(x, y + 1))) continue;
    const mx = Math.max(data[i]!, data[i + 1]!, data[i + 2]!), mn = Math.min(data[i]!, data[i + 1]!, data[i + 2]!);
    if (mx > 200 && mx - mn < 30) clear.push(i);
  }
  for (const i of clear) data[i + 3] = 0;
  return clear.length > 0;
}

export async function renderPlan(
  roomJpeg: Buffer,
  g: RoomGeometry,
  plan: PlacementPlan,
  cutouts: Map<string, Buffer>, // item key → RGBA PNG
  opts: { debug?: boolean; only?: (inst: Instance) => boolean } = {},
): Promise<{ image: Buffer; productLayer: Buffer; debug: Buffer | null; drawn: number; instances: { key: string; index: number; layer: Layer }[] }> {
  const { W, H } = g;
  const room = await sharp(roomJpeg).rotate().resize(W, H, { fit: "cover" }).jpeg({ quality: 92 }).toBuffer();
  const floorTone = await meanColour(room, { x: W * 0.2, y: g.floorY + (H - g.floorY) * 0.3, w: W * 0.6, h: Math.max(4, (H - g.floorY) * 0.4) });
  const wallTone = await meanColour(room, { x: W * 0.25, y: g.floorY * 0.35, w: W * 0.5, h: Math.max(4, g.floorY * 0.4) });
  const light = [0, 1, 2].map((c) => (floorTone[c]! + wallTone[c]! * 2) / 3) as [number, number, number];

  type Draw = { key: string; inst: Instance; z: number; role: string };
  const draws: Draw[] = [];
  for (const it of plan.items) for (const inst of it.instances) {
    if (opts.only && !opts.only(inst)) continue;
    // Painter's order: far → near. Wall items first; pieces on a table just after that table.
    const z = inst.mount === "wall" ? 1e6 : inst.mount === "surface" ? inst.Z - 0.5 : inst.mount === "ceiling" ? inst.Z - 0.25 : inst.Z;
    draws.push({ key: it.key, inst, z, role: it.role });
  }
  draws.sort((a, b) => b.z - a.z);

  const coloured = new Map<string, Buffer>();
  const shadowSvg: string[] = [];
  const layers: Layer[] = [];
  const productLayers: Layer[] = [];
  const instanceLayers: { key: string; index: number; layer: Layer }[] = [];
  let drawn = 0;
  for (const d of draws) {
    const src = cutouts.get(d.key);
    if (!src) continue;
    if (!coloured.has(d.key)) coloured.set(d.key, await matchColour(src, light));
    const r = d.inst.rect;
    let img = await sharp(coloured.get(d.key)!).resize(Math.max(3, r.w), Math.max(3, r.h), { fit: "fill" }).png().toBuffer();
    if (d.inst.orientation === "mirrored") img = await sharp(img).flop().png().toBuffer();

    // Shadows go into one SVG layer per instance (drawn just before the product, so nearer pieces cover them).
    const shadow: string[] = [];
    if (d.inst.mount === "floor") {
      const poly = footprintPolygon(g, d.inst);
      if (poly) shadow.push(`<polygon points="${poly.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="black" fill-opacity="0.30"/>`);
      shadow.push(`<ellipse cx="${r.x + r.w / 2}" cy="${d.inst.baseY}" rx="${r.w * 0.46}" ry="${Math.max(3, r.w * 0.045)}" fill="black" fill-opacity="0.45"/>`);
    } else if (d.inst.mount === "surface") {
      shadow.push(`<ellipse cx="${r.x + r.w / 2}" cy="${d.inst.baseY}" rx="${r.w * 0.45}" ry="${Math.max(2, r.w * 0.07)}" fill="black" fill-opacity="0.35"/>`);
    } else if (d.inst.mount === "wall") {
      // The shadow has the outline of the piece (a rectangle showed as a grey board behind round mirrors).
      // Two steps: in one pipeline sharp scales the colours, not the extracted alpha, and the shadow came out solid black.
      const outline = await sharp(img).ensureAlpha().extractChannel(3).png().toBuffer();
      const alpha = await sharp(outline).linear(0.3, 0).extractChannel(0).toBuffer();
      const dark = await sharp({ create: { width: Math.max(3, r.w), height: Math.max(3, r.h), channels: 3, background: "#000" } }).joinChannel(alpha).png().toBuffer();
      const pad = Math.max(4, Math.round(r.w / 14));
      const soft = await sharp(dark).extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } }).blur(Math.max(1.5, r.w / 40)).png().toBuffer();
      const s = await clipped(soft, r.x - pad + 4, r.y - pad + 6, r.w + 2 * pad, r.h + 2 * pad, W, H);
      if (s) layers.push(s);
    } else if (d.inst.mount === "ceiling") {
      const top = pointAt(g, d.inst.X, d.inst.Z, g.ceilingHeightCm);
      const cx = r.x + r.w / 2;
      if (top.y < r.y) shadow.push(`<line x1="${cx}" y1="${Math.max(0, top.y)}" x2="${cx}" y2="${r.y + 2}" stroke="#2b2b2b" stroke-width="${Math.max(1.2, r.w / 60)}" stroke-opacity="0.85"/>`);
    }
    if (shadow.length) {
      const blur = d.inst.mount === "ceiling" ? 0 : Math.max(1.5, r.w / 45);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${shadow.join("")}</svg>`;
      let s = sharp(Buffer.from(svg));
      if (blur) s = s.blur(blur);
      layers.push({ input: await s.png().toBuffer(), left: 0, top: 0 });
      shadowSvg.push(...shadow);
    }
    const layer = await clipped(img, r.x, r.y, r.w, r.h, W, H);
    if (!layer) continue;
    layers.push(layer);
    productLayers.push(layer);
    instanceLayers.push({ key: d.key, index: d.inst.index, layer });
    drawn++;
  }
  const image = await sharp(room).composite(layers).jpeg({ quality: 92 }).toBuffer();
  const productLayer = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(productLayers).png().toBuffer();
  const debug = opts.debug ? await debugOverlay(image, g, plan) : null;
  return { image, productLayer, debug, drawn, instances: instanceLayers };
}

/** Debug view: what the planner measured and decided. */
export async function debugOverlay(image: Buffer, g: RoomGeometry, plan: PlacementPlan): Promise<Buffer> {
  const { W, H } = g;
  // Free floor (green tint).
  const tint = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) if (g.floorMask[i]) {
    tint[i * 4 + 1] = 200;
    tint[i * 4 + 3] = 70;
  }
  const s: string[] = [];
  const line = (y: number, color: string, label: string) => {
    s.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${color}" stroke-width="2" stroke-dasharray="8 6"/>`);
    s.push(`<text x="6" y="${y - 4}" fill="${color}" font-size="14" font-family="sans-serif" stroke="black" stroke-width="0.6">${esc(label)}</text>`);
  };
  // 50 cm floor grid in perspective.
  for (let Z = Math.ceil(g.nearZ / 50) * 50; Z <= g.wallZ; Z += 50) {
    const a = floorToImage(g, -800, Z), b = floorToImage(g, 800, Z);
    s.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="white" stroke-opacity="0.35" stroke-width="1"/>`);
  }
  for (let X = -800; X <= 800; X += 50) {
    const a = floorToImage(g, X, Math.max(1, g.nearZ * 0.8)), b = floorToImage(g, X, g.wallZ);
    s.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="white" stroke-opacity="0.35" stroke-width="1"/>`);
  }
  line(g.horizonY, "#ff4d4d", `horizon (camera ${Math.round(g.cameraHeightCm)} cm, ${g.cameraSource})`);
  line(g.floorY, "#ffd400", `floor line · wall ${Math.round(g.wallZ)} cm away · width ≈${g.backWallWidthCm} cm`);
  if (g.ceilingY !== null) line(g.ceilingY, "#4da6ff", "ceiling line");
  for (const o of [...g.obstacles, ...(g.openings ?? []).map((x) => ({ ...x, label: "door / opening" }))]) {
    s.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="none" stroke="#ff9900" stroke-width="2"/>`);
    s.push(`<text x="${o.x + 3}" y="${o.y + 14}" fill="#ff9900" font-size="13" font-family="sans-serif">${esc(o.label)}</text>`);
  }
  for (const it of plan.items) for (const inst of it.instances) {
    const r = inst.rect;
    const poly = footprintPolygon(g, inst);
    if (poly) s.push(`<polygon points="${poly.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="#00e5ff" fill-opacity="0.25" stroke="#00e5ff" stroke-width="1.5"/>`);
    s.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="${inst.penalty >= 40 ? "#ff3b30" : "#00e5ff"}" stroke-width="2"/>`);
    const dims = `${Math.round(it.dims.widthCm ?? 0)}×${Math.round(it.dims.heightCm ?? 0)}cm${it.dims.approximate ? "~" : ""}`;
    const label = `${it.name.slice(0, 22)} ${inst.index + 1}/${it.quantityRequested} · ${dims} · ${inst.pxPerCm.toFixed(2)}px/cm · ${it.confidence}`;
    s.push(`<rect x="${r.x}" y="${r.y + r.h + 2}" width="${Math.min(W - r.x, label.length * 6.4)}" height="16" fill="black" fill-opacity="0.6"/>`);
    s.push(`<text x="${r.x + 3}" y="${r.y + r.h + 14}" fill="white" font-size="11" font-family="sans-serif">${esc(label)}</text>`);
  }
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${s.join("")}</svg>`);
  return sharp(image)
    .composite([{ input: tint, raw: { width: W, height: H, channels: 4 }, left: 0, top: 0 }, { input: svg, left: 0, top: 0 }])
    .jpeg({ quality: 85 })
    .toBuffer();
}

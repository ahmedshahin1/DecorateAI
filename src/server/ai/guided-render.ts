/**
 * LAYOUT-GUIDED PHOTO RENDER (default AI photo since 2026-12-29)
 * =============================================================
 * Before: the model got the empty room, up to five product photos and a sentence saying where things go. It dropped,
 * repeated or swapped products in most pictures, and sizes were its own guess.
 *
 * Now the layout planner decides first. The room photo is sent with every product already drawn at its planned position
 * and catalog size (the "guide" — never shown as the result), plus the authentic product photos. The model only has to
 * turn the flat pieces into real objects: volume, perspective, light, shadows. Quantity, position and size therefore come
 * from the plan, and the number of products is not limited by the number of reference photos: products beyond the
 * service's limit are still in the guide with their real pixels.
 *
 * Every picture is checked against the plan (verify-render.ts). Repairs, in order, at most `maxGenerations` AI calls:
 *   0. a right piece in a slightly wrong colour gets the colour of its product photo (true-colours.ts, no AI call);
 *   1. unplanned objects are removed by restoring the client's own room pixels there (no AI call);
 *   2. missing, wrong or badly sized products are drawn into the picture again from the guide and only that part is
 *      re-rendered, zoomed in (localEdit); the rest of the picture keeps its pixels;
 *   3. a completely wrong picture is generated again with another seed.
 * The best picture is returned with its verdict; the caller decides what may be shown.
 */
import sharp from "sharp";
import type { ImageProvider } from "./types";
import type { Rect } from "./placement";
import { ownRoom } from "./own-room";
import { keepPieceTint } from "./piece-tint";
import { roomTones } from "./room-tones";
import { trueColours } from "./true-colours";
import { HANGING, toLab, verifyRender, type InstanceCheck, type RenderVerification, type VerifyInstance } from "./verify-render";

export type GuidedProduct = { key: string; name: string; role: string; quantity: number; /** product photo, JPEG */ reference: Buffer; /** false = only a staged photo exists: described, not drawn in the guide */ drawn: boolean; /** e.g. "110 cm wide, 42 cm tall" */ size?: string; /** the one colour of a plain product (colour-words.ts) */ colour?: string | null };
export type GuidedAttempt = { step: "generate" | "repair" | "edit" | "remove" | "restore_room" | "true_colours"; seed: number | null; ms: number; products: string[]; prompt?: string; verification: RenderVerification | null };
export type GuidedResult = { image: Buffer; verification: RenderVerification | null; attempts: GuidedAttempt[]; generations: number; provider: string; model: string };

const ROLE_WORD: Record<string, string> = { pendant_light: "pendant light", side_table: "side table", coffee_table: "coffee table", dining_table: "dining table", floor_lamp: "floor lamp", wall_light: "wall light", table_lamp: "table lamp", wall_art: "wall art" };
const word = (role: string) => ROLE_WORD[role] ?? role.replace(/_/g, " ");
const sideOf = (r: Rect, W: number) => { const c = (r.x + r.w / 2) / W; return c < 0.36 ? "on the left" : c > 0.64 ? "on the right" : "in the centre"; };

/** Which products get their own reference photo first when the service takes fewer photos than there are products (main pieces first). */
const PHOTO_ORDER = ["coffee_table", "dining_table", "seating", "console", "side_table", "floor_lamp", "planter", "pendant_light", "lighting", "wall_light", "mirror", "wall_art", "fountain", "fireplace", "table_lamp", "decor"];
export const photoPriority = (role: string) => { const i = PHOTO_ORDER.indexOf(role); return i < 0 ? PHOTO_ORDER.length : i; };

/** The instruction. `only` = repair: just these products are flat in the picture, everything else is finished. */
export function buildGuidedPrompt(o: { products: GuidedProduct[]; instances: VerifyInstance[]; width: number; references: string[]; repair?: boolean; /** image 1 holds two parts of the picture next to each other */ two?: "side by side" | "one above the other"; height?: number }): string {
  const line = (p: GuidedProduct) => {
    const own = o.instances.filter((i) => i.key === p.key);
    const where = [...new Set(own.map((i) => (o.two === "side by side" ? `in the ${i.rect.x + i.rect.w / 2 < o.width / 2 ? "left" : "right"} photograph` : o.two ? `in the ${i.rect.y + i.rect.h / 2 < (o.height ?? 0) / 2 ? "upper" : "lower"} photograph` : sideOf(i.rect, o.width))))].join(" and ");
    const ref = o.references.indexOf(p.key);
    return `${own.length} ${p.name} (${p.colour ? `${p.colour} ` : ""}${word(p.role)}${own.length > 1 ? "s" : ""}, ${where})${ref >= 0 ? ` = image ${ref + 2}` : ""}`;
  };
  const lines = o.products.filter((p) => p.drawn).map(line);
  const extra = o.products.filter((p) => !p.drawn).map((p) => `${line(p)}${p.size ? `, ${p.size}` : ""} — take only the ${word(p.role)} from that photo`);
  const also = extra.length ? `Also place, as real objects: ${extra.join("; ")}. ` : "";
  // The model draws small hanging lamps, wall lights and mirrors up to twice too big unless it is told how small they are (docs/BENCHMARKS.md).
  const small = o.products.filter((p) => p.drawn && (HANGING.test(p.role) || p.role === "wall_light" || p.role === "mirror")).map((p) => ({ p, share: Math.max(0, ...o.instances.filter((i) => i.key === p.key).map((i) => i.rect.w / o.width)) })).filter((x) => x.share > 0 && x.share < 0.12);
  const sizes = small.map(({ p, share }) => `The ${word(p.role)} is small: only ${Math.max(1, Math.round(share * 100))}% of the picture width. Keep it that small. `).join("");
  const n = o.products.reduce((s, p) => s + o.instances.filter((i) => i.key === p.key).length, 0);
  const copy = o.references.length ? "Copy each product's exact design, shape, material and colour from its reference image. " : "Keep each product's exact design, shape, material and colour. ";
  const volume = "Give them true volume, correct perspective, natural light from the room and soft contact shadows; remove white edges and cut-out borders. ";
  if (o.repair)
    return (o.two ? `Image 1 shows two photographs of parts of the same room ${o.two}, with a white line between them; keep both and the line. In them ` : "Image 1 is an interior photograph in which ") + `${n === 1 ? "one product was" : `${n} products were`} pasted as flat cut-outs: ${lines.join("; ")}. Turn only the pasted cut-outs into real solid objects in exactly the same place and at exactly the same size. ` +
      copy + sizes + volume + "Keep everything else in image 1 exactly as it is: all other furniture and lamps, walls, windows, doors, ceiling, floor and camera angle. Do not add or remove anything. All surfaces stay empty.";
  return `Image 1 is a photo of a room where flat product cut-outs were pasted to show the layout. Turn it into one realistic interior photograph. ` +
    `Each pasted cut-out becomes a real solid object in exactly the same place and at exactly the same size as in image 1: ${lines.join("; ")}. ` + also + copy +
    `There are exactly ${n} products in total, each one fully visible. ` + sizes + volume +
    "Keep the room itself unchanged: same walls, windows, doors, ceiling, floor and camera angle. Do not add any other furniture, rug, plant, artwork or object. All surfaces stay empty.";
}

/** Copies `rects` of `from` into `base` with soft edges. */
export async function blendRegions(base: Buffer, from: Buffer, rects: Rect[], W: number, H: number, feather = 8): Promise<Buffer> {
  if (!rects.length) return base;
  const boxes = rects.map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${feather}" fill="white"/>`).join("");
  const mask = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="black"/>${boxes}</svg>`)).blur(feather / 2 + 0.3).greyscale().raw().toBuffer();
  const rgb = await sharp(from).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const rgba = Buffer.alloc(W * H * 4);
  const ch = mask.length / (W * H);
  for (let i = 0; i < W * H; i++) { rgba[i * 4] = rgb[i * 3]!; rgba[i * 4 + 1] = rgb[i * 3 + 1]!; rgba[i * 4 + 2] = rgb[i * 3 + 2]!; rgba[i * 4 + 3] = mask[i * ch]!; }
  return sharp(base).composite([{ input: await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer() }]).jpeg({ quality: 94, chromaSubsampling: "4:4:4" }).toBuffer();
}

const grow = (r: Rect, f: number, W: number, H: number): Rect => {
  const dx = Math.max(10, r.w * f), dy = Math.max(10, r.h * f);
  const x = Math.max(0, Math.round(r.x - dx)), y = Math.max(0, Math.round(r.y - dy));
  return { x, y, w: Math.min(W, Math.round(r.x + r.w + dx)) - x, h: Math.min(H, Math.round(r.y + r.h + dy)) - y };
};
const clip = (r: Rect, W: number, H: number): Rect => { const x = Math.max(0, r.x), y = Math.max(0, r.y); return { x, y, w: Math.min(W, r.x + r.w) - x, h: Math.min(H, r.y + r.h) - y }; };
const hits = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Higher is better: right products first, then no unplanned objects; a lost room is worst. */
export const scoreOf = (v: RenderVerification | null) => (!v || !v.available ? 0 : v.correct - v.extras.length * 0.6 + v.instances.filter((i) => i.verdict === "uncertain" || i.verdict === "wrong_size").length * 0.5 - (v.room.kept ? 0 : 100));

/** "uncertain" too: drawn again larger it is usually clear, and only a better picture replaces the old one. */
export const NEEDS_REPAIR = new Set(["missing", "wrong_product", "wrong_size", "uncertain"]);
/** Worth another try: not a piece that could not be checked at all (hidden, tiny, or only a staged photo to compare with). */
export const needsRepair = (i: InstanceCheck, instances: Pick<VerifyInstance, "key" | "index" | "layer">[]) =>
  NEEDS_REPAIR.has(i.verdict) && (i.verdict !== "uncertain" || (i.likeProduct > 0 && !!instances.find((x) => x.key === i.key && x.index === i.index)?.layer));
/** Soft edge (px) when part of a picture is put back. */
const FEATHER = 22;
export type EditArea = { rect: Rect; grow: number; /** what stands there now: has to disappear completely */ old?: Rect | null; /** hanging lamp: include the cord up to the ceiling */ hanging?: boolean; /** wall light: a cord above it is a mistake of the model */ onWall?: boolean };
/** The parts of the picture that a list of changes touches. */
function editAreas(rects: EditArea[], W: number, H: number): Rect[] {
  return rects.map((r) => {
    let a = grow(r.rect, r.grow, W, H);
    if (r.old) { // plus the soft edge, or a ghost of the old object stays visible
      const m = FEATHER + 6, x = Math.max(0, Math.min(a.x, r.old.x - m)), y = Math.max(0, Math.min(a.y, r.old.y - m));
      a = { x, y, w: Math.min(W, Math.max(a.x + a.w, r.old.x + r.old.w + m)) - x, h: Math.min(H, Math.max(a.y + a.h, r.old.y + r.old.h + m)) - y };
    }
    return r.hanging ? { ...a, y: 0, h: a.y + a.h } : a;
  });
}
/** One zoomed part of the picture: `crop` in the picture, `at` on the sheet the model gets, `areas` = what is taken from it. */
export type Tile = { crop: Rect; at: Rect; areas: Rect[] };
/** Finished pieces as they are really drawn (they can be a little larger than planned), and where the pieces to clear are. */
export type Stays = { pieces: Rect[]; cleared: Rect[] };
export type LocalEdit = { /** what the model gets, W × H: a zoomed part of the picture with the planned products drawn in, or two parts next to each other */ input: Buffer; tiles: Tile[]; /** areas taken from the model's answer; everything else keeps its pixels */ areas: Rect[]; /** silhouettes of finished pieces inside the areas: their pixels stay too */ keep?: Buffer | null; /** the client's empty room: walls and floor inside the areas come from it */ room?: Buffer; /** silhouettes of the pieces that are drawn again */ solid?: Buffer | null; /** the plan, for the colours of those pieces */ plan?: Buffer; stays?: Stays; /** hanging lamps: a shadow in the air right below is a mistake of the model, and the thin cord above is always kept */ above?: Rect[]; hanging?: { lamp: Rect; air: Rect; cord: Rect; /** other pieces drawn again there */ pieces: Rect[] }[] };
/** Silhouettes of the pieces that are not `changed`, as seen in the picture (a changed piece standing in front covers them). `instances` go from far to near. */
async function keepMask(instances: VerifyInstance[], changed: Set<string>, W: number, H: number): Promise<Buffer | null> {
  const mask = Buffer.alloc(W * H);
  for (const i of instances) {
    if (!i.layer) continue;
    const { data, info } = await sharp(i.layer.input).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    const front = changed.has(`${i.key}#${i.index}`);
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      const px: number = x + i.layer.left, py: number = y + i.layer.top;
      if (px < 0 || py < 0 || px >= W || py >= H) continue;
      const a = data[(y * info.width + x) * info.channels]!, j = py * W + px;
      mask[j] = front ? Math.min(mask[j]!, 255 - a) : Math.max(mask[j]!, a);
    }
  }
  return mask.some((v) => v > 0) ? mask : null;
}
/** Silhouettes of the pieces that are drawn again. */
async function solidMask(instances: VerifyInstance[], W: number, H: number): Promise<Buffer | null> {
  return keepMask(instances, new Set(), W, H);
}
/** Puts the pixels of `base` back into `edited` where `keep` says so. */
async function putBack(edited: Buffer, base: Buffer, keep: Buffer | null | undefined, W: number, H: number): Promise<Buffer> {
  if (!keep) return edited;
  const rgb = await sharp(base).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer(), rgba = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) { rgba[i * 4] = rgb[i * 3]!; rgba[i * 4 + 1] = rgb[i * 3 + 1]!; rgba[i * 4 + 2] = rgb[i * 3 + 2]!; rgba[i * 4 + 3] = keep[i]!; }
  return sharp(edited).composite([{ input: await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 1 }).toBuffer() }]).png({ compressionLevel: 1 }).toBuffer();
}
/** The part of the picture around `areas`, in the shape of `at`, with surroundings, never closer than 3.5× (too little context). */
function cropAround(areas: Rect[], at: Rect, margin: number, W: number, H: number): Rect {
  const x0 = Math.min(...areas.map((a) => a.x)), y0 = Math.min(...areas.map((a) => a.y)), x1 = Math.max(...areas.map((a) => a.x + a.w)), y1 = Math.max(...areas.map((a) => a.y + a.h));
  const most = Math.min(W / at.w, H / at.h), f = Math.min(most, Math.max(0.285, ((x1 - x0) * margin) / at.w, ((y1 - y0) * margin) / at.h));
  const w = Math.min(W, Math.round(at.w * f)), h = Math.min(H, Math.round(at.h * f));
  const pos = (c: number, size: number, max: number) => Math.round(Math.min(Math.max(0, c - size / 2), max - size));
  return { x: pos((x0 + x1) / 2, w, W), y: pos((y0 + y1) / 2, h, H), w, h };
}
/** White line between two parts on one sheet. */
const SEAM = 8;
/**
 * One zoomed part, or two parts side by side when the changes are far apart: one crop around all of them would be the whole
 * room again, and small pieces would stay too small for the model. Same number of AI calls.
 */
export function tilesFor(areas: Rect[], W: number, H: number): Tile[] {
  const all = { x: 0, y: 0, w: W, h: H }, one: Tile = { crop: cropAround(areas, all, 1.6, W, H), at: all, areas };
  const zoom = (t: Tile) => t.at.w / t.crop.w;
  if (zoom(one) >= 1.6 || areas.length < 2) return [one];
  const wide = W >= H, half = wide ? { w: (W - SEAM) >> 1, h: H } : { w: W, h: (H - SEAM) >> 1 };
  const ats: Rect[] = [{ x: 0, y: 0, ...half }, wide ? { x: W - half.w, y: 0, ...half } : { x: 0, y: H - half.h, ...half }];
  let best: Tile[] = [one], bestZoom = zoom(one) * 1.2;
  for (const mid of [(r: Rect) => r.x + r.w / 2, (r: Rect) => r.y + r.h / 2]) {
    const sorted = [...areas].sort((a, b) => mid(a) - mid(b));
    for (let k = 1; k < sorted.length; k++) {
      const groups = [sorted.slice(0, k), sorted.slice(k)];
      if (groups[0]!.some((a) => groups[1]!.some((b) => hits(a, b)))) continue;
      const tiles = groups.map((g, n) => ({ crop: cropAround(g, ats[n]!, 1.35, W, H), at: ats[n]!, areas: g }));
      // A part that does not hold its areas completely (a full-height one in a flat shape) is no use.
      if (!tiles.every((t) => t.areas.every((a) => a.x >= t.crop.x && a.y >= t.crop.y && a.x + a.w <= t.crop.x + t.crop.w && a.y + a.h <= t.crop.y + t.crop.h))) continue;
      const z = Math.min(...tiles.map(zoom));
      if (z > bestZoom) { best = tiles; bestZoom = z; }
    }
  }
  return best;
}
/** For the instruction: how two parts lie on the sheet. */
export const sheetWord = (tiles: Tile[]) => (tiles.length < 2 ? undefined : tiles[0]!.at.y === tiles[1]!.at.y ? "side by side" as const : "one above the other" as const);
/** Where pieces are on the sheet the model gets. */
export function onSheet(tiles: Tile[], instances: VerifyInstance[]): VerifyInstance[] {
  return instances.map((i) => {
    const c = { x: i.rect.x + i.rect.w / 2, y: i.rect.y + i.rect.h / 2, w: 1, h: 1 }, t = tiles.find((q) => q.areas.some((a) => hits(a, c))) ?? tiles[0]!;
    const zx = t.at.w / t.crop.w, zy = t.at.h / t.crop.h;
    return { ...i, rect: { x: t.at.x + (i.rect.x - t.crop.x) * zx, y: t.at.y + (i.rect.y - t.crop.y) * zy, w: i.rect.w * zx, h: i.rect.h * zy } };
  });
}
/**
 * A local edit: zoom into the part of the picture around `rects`, draw the plan there, let the model finish only that part.
 * The rest of the picture is not sent through the model, so it cannot change. Zooming also keeps small lamps at their real
 * size: at full view the model draws them up to twice as large.
 */
export async function localEdit(image: Buffer, guide: Buffer, rects: EditArea[], W: number, H: number, keep: Buffer | null = null, room?: Buffer, solid: Buffer | null = null, pieces: Rect[] = []): Promise<LocalEdit> {
  const areas = editAreas(rects, W, H);
  const hanging = rects.filter((r) => r.hanging).map(({ rect: q }) => { const y = Math.round(q.y + q.h * 1.15), half = Math.max(8, Math.round(q.w * 0.15)); return { pieces: areas.filter((_, n) => !rects[n]!.hanging), lamp: q, air: { x: q.x - q.w, y, w: q.w * 3, h: q.h }, cord: { x: Math.round(q.x + q.w / 2) - half, y: 0, w: half * 2, h: Math.round(q.y + q.h * 0.2) } }; });
  // Right above a wall light: the model sometimes draws a cord there.
  const above = rects.flatMap((r, n) => (!r.onWall || r.rect.y <= areas[n]!.y ? [] : [{ x: r.rect.x, y: areas[n]!.y, w: r.rect.w, h: r.rect.y - areas[n]!.y }]));
  const stays = { pieces, cleared: rects.flatMap((r) => [r.rect, ...(r.old ? [r.old] : [])]) };
  const base = room ? await emptied(image, room, areas, W, H, keep, stays) : image;
  let flat = await matchLight(base, guide, areas, W, H);
  if (room) flat = await onlyChanges(flat, base, { solid, areas, hanging, above }, W, H);
  const drawn = await putBack(await blendRegions(base, flat, areas, W, H), image, keep, W, H);
  const tiles = tilesFor(areas, W, H);
  const parts = await Promise.all(tiles.map(async ({ crop: c, at }) => ({ left: at.x, top: at.y, input: await sharp(drawn).extract({ left: c.x, top: c.y, width: c.w, height: c.h }).resize(at.w, at.h, { fit: "fill", kernel: "lanczos3" }).png().toBuffer() })));
  const input = await sharp({ create: { width: W, height: H, channels: 3, background: "#fff" } }).composite(parts).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  return { input, tiles, areas, keep, room, solid, plan: guide, hanging, above, stays };
}
/**
 * The finished picture has its own light; the plan, the room photo or the model's answer is brought to it area by area. Light
 * changes across a wall, so the colour ratio is measured along all four sides of the area and blended towards the middle.
 */
async function matchLight(image: Buffer, from: Buffer, areas: Rect[], W: number, H: number): Promise<Buffer> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const [a, g] = await Promise.all([raw(image), raw(from)]);
  const out = Buffer.from(g), median = (l: number[]) => l.sort((p, q) => p - q)[l.length >> 1];
  const band = 10, step = 8, limit = (v: number, m: number) => Math.min(m, Math.max(1 / m, v));
  for (const r of areas) {
    const b = Math.min(band, r.w >> 1, r.h >> 1), common: number[] = [];
    // One value per 8 px along a side; objects that cross the border are taken out by medians and by the limits below. Leaves
    // behind a window are drawn anew, so their pixels say nothing about the light: only places where the ratio is even count.
    // (All three colours are judged together: a side measured for red only would tint the wall.)
    const all: number[][] = [[], [], []], even: number[][] = [[], [], []];
    const side = (len: number, at: (along: number, deep: number) => [number, number]) => Array.from({ length: Math.max(1, Math.ceil(len / step)) }, (_, k): number[] | null => {
      const l: number[][] = [[], [], []];
      for (let u = k * step; u < Math.min(len, (k + 1) * step); u += 2) for (let v = 0; v < b; v += 2) { const [x, y] = at(u, v), i = (y * W + x) * 3; l.forEach((q, c) => q.push((a[i + c]! + 8) / (g[i + c]! + 8))); }
      l.forEach((q, c) => all[c]!.push(...q));
      const mid = l.map((q) => median(q) ?? 1);
      if (l.some((q, c) => (median(q.map((v) => Math.abs(v - mid[c]!))) ?? 0) / mid[c]! > 0.04)) return null;
      l.forEach((q, c) => even[c]!.push(...q));
      return mid;
    });
    const sides = [side(r.w, (u, v) => [r.x + u, r.y + v]), side(r.w, (u, v) => [r.x + u, r.y + r.h - 1 - v]), side(r.h, (u, v) => [r.x + v, r.y + u]), side(r.h, (u, v) => [r.x + r.w - 1 - v, r.y + u])];
    const perChannel = [0, 1, 2].map((c) => {
      common[c] = Math.min(1.5, Math.max(0.6, median(even[c]!.length >= 60 ? even[c]! : all[c]!) ?? 1));
      return sides.map((l) => {
        const calm = l.map((_, k) => (median(l.slice(Math.max(0, k - 3), k + 4).flatMap((v) => (v ? [v[c]!] : []))) ?? common[c]!) / common[c]!);
        return calm.map((_, k) => { const w = calm.slice(Math.max(0, k - 2), k + 3); return w.reduce((m, v) => m + v, 0) / w.length; });
      });
    });
    // Along a wall the brightness may change by 12 %. The colour is matched once for the whole area: trees behind a
    // window must not tint a product. (The empty room has its own function: roomInLight.)
    const soft = perChannel[0]!.map((s0, n) => s0.map((_, k) => {
      const v = perChannel.map((ch) => ch[n]![k]!), light = (v[0]! + v[1]! + v[2]!) / 3;
      return v.map((_, c) => common[c]! * limit(light, 1.12));
    }));
    const value = (l: number[][], u: number, c: number) => { const p = Math.min(l.length - 1, Math.max(0, u / step - 0.5)), k = Math.floor(p), q = l[k]![c]!; return q + (l[Math.min(l.length - 1, k + 1)]![c]! - q) * (p - k); };
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const w = [y, r.h - 1 - y, x, r.w - 1 - x].map((d) => 1 / (d + 6) ** 2), sum = w[0]! + w[1]! + w[2]! + w[3]!;
      for (let c = 0; c < 3; c++) {
        const gain = (value(soft[0]!, x, c) * w[0]! + value(soft[1]!, x, c) * w[1]! + value(soft[2]!, y, c) * w[2]! + value(soft[3]!, y, c) * w[3]!) / sum;
        const i = ((y + r.y) * W + x + r.x) * 3 + c;
        out[i] = Math.min(255, Math.max(0, Math.round((g[i]! + 8) * gain - 8)));
      }
    }
  }
  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
}
/**
 * The client's room inside `big`, in the light of the finished picture. The light is measured in a band along the border of
 * `big`, place by place, and every pixel takes it from the nearest places of its own surface: a wall from the wall, not from the
 * sunny floor below it. Places where something stands or that were drawn anew (leaves behind a window) do not count.
 */
export async function roomInLight(image: Buffer, room: Buffer, big: Rect, W: number, H: number): Promise<Buffer> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer(), mid = (l: number[]) => l.sort((p, q) => p - q)[l.length >> 1] ?? 1;
  const [a, g] = await Promise.all([raw(image), raw(room)]), out = Buffer.from(g), CELL = 10;
  const lab = (i: number) => toLab(g[i * 3]!, g[i * 3 + 1]!, g[i * 3 + 2]!), far = (p: number[], q: number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
  type Place = { x: number; y: number; of: number[]; gain: number[] };
  const places: Place[] = [], any: number[][] = [[], [], []];
  for (let y0 = big.y; y0 + CELL <= big.y + big.h; y0 += CELL) for (let x0 = big.x; x0 + CELL <= big.x + big.w; x0 += CELL) {
    const edge = Math.min(x0 - big.x, y0 - big.y, big.x + big.w - x0 - CELL, big.y + big.h - y0 - CELL);
    if (edge >= CELL) continue; // the outermost row of places
    const l: number[][] = [[], [], []], of: number[][] = [[], [], []];
    for (let y = y0; y < y0 + CELL; y += 2) for (let x = x0; x < x0 + CELL; x += 2) { const i = y * W + x; l.forEach((q, c) => q.push((a[i * 3 + c]! + 8) / (g[i * 3 + c]! + 8))); lab(i).forEach((v, c) => of[c]!.push(v)); }
    const gain = l.map((q) => mid(q));
    gain.forEach((v, c) => any[c]!.push(v));
    if (l.every((q, c) => mid(q.map((v) => Math.abs(v - gain[c]!))) / gain[c]! <= 0.04)) places.push({ x: x0 + CELL / 2, y: y0 + CELL / 2, of: of.map((q) => mid(q)), gain });
  }
  // A place that differs from its neighbours on the same surface has something standing on it.
  const calm = places.filter((p) => {
    const near = places.filter((q) => q !== p && far(p.of, q.of) < 14).sort((q, t) => Math.hypot(q.x - p.x, q.y - p.y) - Math.hypot(t.x - p.x, t.y - p.y)).slice(0, 7);
    return near.length < 3 || p.gain.every((v, c) => Math.abs(v / mid(near.map((q) => q.gain[c]!)) - 1) < 0.05);
  });
  const all = calm.length >= 4 ? calm : [{ x: big.x, y: big.y, of: [50, 0, 0], gain: any.map((l) => mid(l)) }];
  for (let y = big.y; y < big.y + big.h; y++) for (let x = big.x; x < big.x + big.w; x++) {
    const i = y * W + x, p = lab(i), sum = [0, 0, 0];
    let w = 0;
    for (const q of all) { const same = far(p, q.of) / 11, k = 1 / (((x - q.x) ** 2 + (y - q.y) ** 2 + 150) * (1 + same ** 4)); w += k; for (let c = 0; c < 3; c++) sum[c]! += q.gain[c]! * k; }
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.min(255, Math.max(0, Math.round((g[i * 3 + c]! + 8) * Math.min(1.5, Math.max(0.6, sum[c]! / w)) - 8)));
  }
  return out;
}
/**
 * Makes the filling of a hole meet the picture around it: what is left of the difference between the two is measured where `known`
 * is true and spread smoothly over the hole (averages of 2, 4, 8 … pixels, the finest one that knows something counts).
 */
export function meetTheEdge(fill: Buffer, picture: Buffer, big: Rect, W: number, known: (i: number) => boolean): void {
  type Level = { w: number; h: number; v: Float32Array; n: Float32Array };
  const levels: Level[] = [{ w: big.w, h: big.h, v: new Float32Array(big.w * big.h * 3), n: new Float32Array(big.w * big.h) }], base = levels[0]!;
  for (let y = 0; y < big.h; y++) for (let x = 0; x < big.w; x++) {
    const i = (y + big.y) * W + x + big.x, k = y * big.w + x, left = [0, 1, 2].map((c) => picture[i * 3 + c]! - fill[i * 3 + c]!);
    if (!known(i) || left.some((v) => Math.abs(v) > 14)) continue; // more than 14 levels: another object, not light
    base.n[k] = 1; left.forEach((v, c) => { base.v[k * 3 + c] = v; });
  }
  while (levels.at(-1)!.w > 1 || levels.at(-1)!.h > 1) {
    const f = levels.at(-1)!, w = (f.w + 1) >> 1, h = (f.h + 1) >> 1, l: Level = { w, h, v: new Float32Array(w * h * 3), n: new Float32Array(w * h) };
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) { const a = y * f.w + x, b = (y >> 1) * w + (x >> 1), n = f.n[a]!; l.n[b]! += n; for (let c = 0; c < 3; c++) l.v[b * 3 + c]! += f.v[a * 3 + c]! * n; }
    for (let b = 0; b < w * h; b++) { const n = l.n[b]!; if (n > 0) for (let c = 0; c < 3; c++) l.v[b * 3 + c]! /= n; l.n[b] = Math.min(1, n); }
    levels.push(l);
  }
  if (!levels.at(-1)!.n[0]) return; // nothing known around it
  for (let k = levels.length - 2; k >= 0; k--) {
    const f = levels[k]!, g = levels[k + 1]!;
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const a = y * f.w + x, own = f.n[a]!;
      if (own >= 1) continue;
      const px = Math.min(g.w - 1, Math.max(0, (x - 0.5) / 2)), py = Math.min(g.h - 1, Math.max(0, (y - 0.5) / 2)), x0 = px | 0, y0 = py | 0, x1 = Math.min(g.w - 1, x0 + 1), y1 = Math.min(g.h - 1, y0 + 1), fx = px - x0, fy = py - y0;
      for (let c = 0; c < 3; c++) { const q = (u: number, v: number) => g.v[(v * g.w + u) * 3 + c]!; f.v[a * 3 + c] = own * f.v[a * 3 + c]! + (1 - own) * ((q(x0, y0) * (1 - fx) + q(x1, y0) * fx) * (1 - fy) + (q(x0, y1) * (1 - fx) + q(x1, y1) * fx) * fy); }
    }
  }
  for (let y = 0; y < big.h; y++) for (let x = 0; x < big.w; x++) { const i = (y + big.y) * W + x + big.x, k = y * big.w + x; if (!base.n[k]) for (let c = 0; c < 3; c++) fill[i * 3 + c] = Math.min(255, Math.max(0, Math.round(fill[i * 3 + c]! + base.v[k * 3 + c]!))); }
}
const smooth = (v: number, from: number, to: number) => { const t = Math.min(1, Math.max(0, (v - from) / (to - from))); return t * t * (3 - 2 * t); };
/** Soft colour distance between two pictures inside `areas` (ΔE × 5, blurred). */
async function distance(a: Buffer, b: Buffer, areas: Rect[], W: number, H: number, skip?: (i: number, darker: boolean) => boolean): Promise<(i: number) => number> {
  const diff = Buffer.alloc(W * H);
  for (const r of areas) for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
    const n = y * W + x, i = n * 3, p = toLab(a[i]!, a[i + 1]!, a[i + 2]!), q = toLab(b[i]!, b[i + 1]!, b[i + 2]!);
    if (!skip?.(n, p[0] < q[0])) diff[n] = Math.min(255, Math.round(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 5));
  }
  const { data, info } = await sharp(diff, { raw: { width: W, height: H, channels: 1 } }).blur(2).raw().toBuffer({ resolveWithObject: true });
  return (i) => data[i * info.channels]! / 5;
}
/**
 * The picture without the objects inside `areas`, their shadows and reflections: the client's room where something stands now,
 * the picture's own pixels everywhere else (so no edge can be seen). A shadow is followed out of the area while it is connected.
 * `keep` = silhouettes of pieces that stay; the floor right beside them keeps their own shadow. `stays` = the same pieces as
 * they were really drawn: nothing there is touched, except where the cleared piece itself stood.
 */
async function emptied(image: Buffer, room: Buffer, areas: Rect[], W: number, H: number, keep?: Buffer | null, stays?: Stays): Promise<Buffer> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const near = keep ? await sharp(keep, { raw: { width: W, height: H, channels: 1 } }).blur(6).raw().toBuffer({ resolveWithObject: true }) : null;
  const out = await raw(image);
  for (const r of areas) {
    const big = grow(r, 0.4, W, H), here = await sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
    const c = await roomInLight(here, room, big, W, H), d = await distance(out, c, [big], W, H);
    const inside = (x: number, y: number) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
    const at = (z: Rect, x: number, y: number) => x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h;
    // A piece that stays: clearly different from the room, not only another light on the floor beside it. Soft edge.
    const own = Buffer.alloc(W * H);
    for (const z of stays?.pieces ?? []) for (let y = z.y; y < z.y + z.h; y++) for (let x = z.x; x < z.x + z.w; x++) if (at(big, x, y) && d(y * W + x) > 12 && !stays!.cleared.some((q) => at(q, x, y))) own[y * W + x] = 255;
    const { data: ownSoft, info: ownInfo } = await sharp(own, { raw: { width: W, height: H, channels: 1 } }).blur(2.5).raw().toBuffer({ resolveWithObject: true });
    const finished = (x: number, y: number) => own[y * W + x]! > 0;
    // Shadows of two pieces can touch: each part belongs to the nearer piece, with a soft transition between them.
    const gap = (l: Rect[], x: number, y: number) => l.reduce((m, z) => Math.min(m, Math.hypot(Math.max(0, z.x - x, x - z.x - z.w), Math.max(0, z.y - y, y - z.y - z.h))), Infinity);
    const share = (x: number, y: number) => { if (!stays?.pieces.length) return 1; const c0 = gap(stays.cleared, x, y); return c0 === 0 ? 1 : smooth(gap(stays.pieces, x, y) - c0, -4, 14); };
    const other = (i: number, x: number, y: number) => finished(x, y) || (!inside(x, y) && !!near && near.data[i * near.info.channels]! > 8);
    // A shiny floor differs from the room photo everywhere: there only what differs clearly more is a shadow.
    const around: number[] = [];
    for (let y = big.y; y < big.y + big.h; y += 3) for (let x = big.x; x < big.x + big.w; x += 3) if (!inside(x, y) && y >= r.y + r.h / 2 && !finished(x, y)) around.push(d(y * W + x));
    const follow = Math.max(2.5, 1.8 * (around.sort((p, q) => p - q)[around.length >> 1] ?? 0));
    const mark = Buffer.alloc(W * H), queue: number[] = [];
    for (let y = r.y; y < r.y + r.h; y++) {
      let from = -1, to = -1;
      for (let x = r.x; x < r.x + r.w; x++) if (d(y * W + x) > 3 && !finished(x, y)) { if (from < 0) from = x; to = x; queue.push(y * W + x); }
      // Pale parts of an object can have the colour of the floor: everything between its left and right side goes.
      for (let x = from; from >= 0 && x <= to; x++) if (!finished(x, y)) mark[y * W + x] = 255;
    }
    while (queue.length) {
      const i = queue.pop()!, x = i % W, y = (i / W) | 0;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
        const n = ny * W + nx;
        if (nx < big.x || ny < big.y || nx >= big.x + big.w || ny >= big.y + big.h || mark[n] || d(n) <= follow || other(n, nx, ny)) continue;
        mark[n] = 255; queue.push(n);
      }
    }
    const { data: soft, info } = await sharp(mark, { raw: { width: W, height: H, channels: 1 } }).blur(9).raw().toBuffer({ resolveWithObject: true });
    // A cord is only a pixel or two wide and would vanish in the wide soft edge: thin things get a narrow one.
    const { data: thin, info: thinInfo } = await sharp(mark, { raw: { width: W, height: H, channels: 1 } }).blur(1.5).raw().toBuffer({ resolveWithObject: true });
    meetTheEdge(c, out, big, W, (i) => soft[i * info.channels]! < 6 && !own[i]);
    for (let y = big.y; y < big.y + big.h; y++) for (let x = big.x; x < big.x + big.w; x++) {
      const i = y * W + x;
      // Towards the border of the searched part it fades out; the picture's own border needs no fading.
      const side = Math.min(big.x > 0 ? x - big.x : 99, big.y > 0 ? y - big.y : 99, big.x + big.w < W ? big.x + big.w - 1 - x : 99, big.y + big.h < H ? big.y + big.h - 1 - y : 99);
      const mask = Math.max(smooth(soft[i * info.channels]! / 255, 0.05, 0.45), smooth(thin[i * thinInfo.channels]! / 255, 0.03, 0.2));
      if (mask <= 0) continue;
      const use = mask * (1 - smooth(ownSoft[i * ownInfo.channels]!, 25, 130)) * (inside(x, y) ? 1 : smooth(side, 0, 24)) * share(x, y);
      for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(c[i * 3 + k]! * use + out[i * 3 + k]! * (1 - use));
    }
  }
  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer(); // lossless: untouched pixels stay exact
}
/** Wall, ceiling and floor inside an area stay the client's own photo: the model's answer is used only where it differs from it (the piece, its shadow, its glow). */
async function onlyChanges(answer: Buffer, clean: Buffer, { solid, areas, hanging = [], above = [] }: Pick<LocalEdit, "solid" | "areas" | "hanging" | "above">, W: number, H: number): Promise<Buffer> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const [a, c] = await Promise.all([raw(answer), raw(clean)]);
  const inside = (z: Rect, x: number, y: number) => x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h;
  const line = (b: Buffer, x: number, y: number) => { const at = (u: number) => { const i = (y * W + Math.min(W - 1, Math.max(0, u))) * 3; return toLab(b[i]!, b[i + 1]!, b[i + 2]!); }, m = at(x), l = at(x - 5), r = at(x + 5); return Math.min(Math.hypot(m[0] - l[0], m[1] - l[1], m[2] - l[2]), Math.hypot(m[0] - r[0], m[1] - r[1], m[2] - r[2])); };
  const coloured = hanging.map(({ lamp: z }) => {
    const l: number[] = [];
    for (let y = z.y + (z.h >> 2); y < z.y + z.h * 0.75; y += 2) for (let x = z.x + (z.w >> 2); x < z.x + z.w * 0.75; x += 2) { const i = (y * W + x) * 3, q = toLab(a[i]!, a[i + 1]!, a[i + 2]!); l.push(Math.hypot(q[1], q[2])); }
    return (l.sort((p, q) => p - q)[l.length >> 1] ?? 0) > 15;
  });
  const calm = await distance(a, c, areas, W, H, (i, darker) => {
    const x = i % W, y = (i / W) | 0;
    if (above.some((z) => inside(z, x, y)) && line(a, x, y) - line(c, x, y) > 1.5) return true;
    if (!darker) return false;
    // Right at the lower edge of a coloured lamp: only what has the colour of the wall is a shadow, the rest is the lamp.
    const shade = () => { const n = i * 3, p = toLab(a[n]!, a[n + 1]!, a[n + 2]!), q = toLab(c[n]!, c[n + 1]!, c[n + 2]!); return Math.hypot(p[1] - q[1], p[2] - q[2]) < 9; };
    return hanging.some((l, k) => (inside(l.air, x, y) || (coloured[k] && y >= l.lamp.y + l.lamp.h * 0.9 && y < l.air.y && x >= l.air.x && x < l.air.x + l.air.w && shade())) && !l.pieces.some((z) => inside(z, x, y)));
  });
  // A cord is one or two pale pixels wide, too thin for the smoothed difference: it is found by its contrast to the left and right.
  const cords = Buffer.alloc(W * H);
  for (const { cord: z } of hanging) for (let y = z.y; y < z.y + z.h; y++) for (let x = Math.max(1, z.x); x < Math.min(W - 1, z.x + z.w); x++) {
    const v = Math.min(255, Math.max(0, Math.round(((line(a, x, y) - line(c, x, y) - 1) / 2) * 255)));
    for (const u of [x - 1, x, x + 1]) cords[y * W + u] = Math.max(cords[y * W + u]!, v);
  }
  const edge = solid ? await sharp(solid, { raw: { width: W, height: H, channels: 1 } }).blur(1.5).raw().toBuffer({ resolveWithObject: true }) : null;
  const piece = (i: number) => (edge ? edge.data[i * edge.info.channels]! : 0);
  // A shadow that reaches the border of the area, or the air below a hanging lamp, would end there in a straight line: it fades out before.
  const fade = (i: number) => {
    const x = i % W, y = (i / W) | 0, n = i * 3, p = toLab(a[n]!, a[n + 1]!, a[n + 2]!), q = toLab(c[n]!, c[n + 1]!, c[n + 2]!);
    if (p[0] >= q[0] || Math.hypot(p[1] - q[1], p[2] - q[2]) > 9) return 1;
    let best = 0;
    for (const r of areas) if (inside(r, x, y)) best = Math.max(best, Math.min(...[r.x > 0 ? x - r.x : W, r.x + r.w < W ? r.x + r.w - 1 - x : W, r.y > 0 ? y - r.y : H, r.y + r.h < H ? r.y + r.h - 1 - y : H]) / Math.max(8, Math.min(r.w, r.h) * 0.2));
    const low = Math.min(1, ...hanging.filter((l) => x >= l.air.x && x < l.air.x + l.air.w && y < l.air.y && !l.pieces.some((z) => inside(z, x, y))).map((l) => {
      const beside = Math.max(l.lamp.x - x, x - l.lamp.x - l.lamp.w) / l.lamp.w; // the lamp itself, up to a tenth wider than planned, is no shadow
      return 1 - smooth(y, l.lamp.y + l.lamp.h * 0.9, l.air.y) * smooth(beside, 0.12, 0.3);
    }));
    return smooth(best, 0.1, 1) * low;
  };
  const out = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const change = smooth(calm(i), 4, 11), own = Math.max(Math.min(1, piece(i) / 128), cords[i]! / 255), use = Math.max(change > own ? change * fade(i) : 0, own);
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(a[i * 3 + k]! * use + c[i * 3 + k]! * (1 - use));
  }
  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
}
/** Puts the model's answer for a local edit back into the picture. */
export async function applyLocalEdit(image: Buffer, answer: Buffer, e: LocalEdit, W: number, H: number): Promise<Buffer> {
  const sheet = await sharp(answer).resize(W, H, { fit: "fill" }).png().toBuffer();
  const parts = (await Promise.all(e.tiles.map(async (t) => {
    const part = await sharp(await sharp(sheet).extract({ left: t.at.x, top: t.at.y, width: t.at.w, height: t.at.h }).png().toBuffer()).resize(t.crop.w, t.crop.h, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
    return Promise.all(t.areas.map(async (a) => ({ left: a.x, top: a.y, input: await sharp(part).extract({ left: a.x - t.crop.x, top: a.y - t.crop.y, width: a.w, height: a.h }).png().toBuffer() })));
  }))).flat();
  const full = await sharp(image).resize(W, H, { fit: "fill" }).composite(parts).png({ compressionLevel: 1 }).toBuffer();
  const base = e.room ? await emptied(image, e.room, e.areas, W, H, e.keep, e.stays) : image;
  let matched = await matchLight(base, full, e.areas, W, H);
  if (e.solid && e.plan) matched = await keepPieceTint(matched, { answer: full, plan: e.plan, base, solid: e.solid, areas: e.areas }, W, H);
  if (e.room) matched = await onlyChanges(matched, base, e, W, H);
  return putBack(await blendRegions(base, matched, e.areas, W, H, FEATHER), image, e.keep, W, H);
}
/**
 * The wrong piece may cover a piece that stays (a lamp on a table): there the protected pixels show the wrong piece. Where they
 * differ clearly from the plan they are not protected, so the table is drawn anew in that spot.
 */
async function uncover(keep: Buffer | null, image: Buffer, guide: Buffer, olds: Rect[], W: number, H: number): Promise<Buffer | null> {
  if (!keep || !olds.length) return keep;
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer(), out = Buffer.from(keep);
  for (const o of olds) {
    const z = grow(o, 0.1, W, H), d = await distance(await raw(image), await raw(await matchLight(image, guide, [z], W, H)), [z], W, H);
    for (let y = z.y; y < z.y + z.h; y++) for (let x = z.x; x < z.x + z.w; x++) { const i = y * W + x; out[i] = Math.round(out[i]! * (1 - smooth(d(i), 9, 16))); }
  }
  return out;
}
/** The finished pieces as they were drawn, with a small margin. */
const drawnPieces = (v: RenderVerification, W: number, H: number): Rect[] => (v.instances ?? []).flatMap((i) => (i.drawn && (i.verdict === "uncertain" || !NEEDS_REPAIR.has(i.verdict)) ? [{ ...clip({ x: i.drawn.x - 4, y: i.drawn.y - 4, w: i.drawn.w + 8, h: i.drawn.h + 8 }, W, H) }] : []));
/** What has to go when a piece is drawn again: how it was drawn now, and an unplanned object right beside it (the same piece in the wrong place). */
export function standsThere(b: { verdict: string; drawn: Rect | null }, planned: Rect, extras: { rect: Rect }[], hanging: boolean, W: number, H: number): Rect | null {
  const place = grow(planned, 0.6, W, H);
  if (hanging) { place.h += place.y; place.y = 0; } // its cord counts
  const beside = extras.map((e) => e.rect).filter((r) => r.w <= W * 0.3 && hits(r, place));
  // A lamp's outline is measured from pixels: it is right even when the lamp hangs beside its place and counts as missing.
  const all = [...((hanging || b.verdict !== "missing") && b.drawn ? [b.drawn] : []), ...beside];
  if (!all.length) return null;
  const x = Math.min(...all.map((r) => r.x)), y = Math.min(...all.map((r) => r.y));
  // The part of the misplaced piece that covers the planned place is not reported as unplanned, so the planned height counts too.
  const bottom = Math.max(...all.map((r) => r.y + r.h), ...(beside.length ? [planned.y + planned.h] : []));
  return { x, y, w: Math.max(...all.map((r) => r.x + r.w)) - x, h: bottom - y };
}
/** The finished picture as a file. All steps before are lossless: a JPEG with halved colour resolution smears thin navy stripes into an orange wall. */
export const photo = (image: Buffer) => sharp(image).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
/** A whole new picture: the room gets its own colours back, then everything away from the products comes from the client's photo itself. */
export async function inOwnRoom(answer: Buffer, room: Buffer, instances: VerifyInstance[], W: number, H: number): Promise<Buffer> {
  return ownRoom((await roomTones(answer, room, instances.map((i) => i.rect), W, H)).image ?? answer, room, instances, W, H);
}
/** The correction for a checked picture: every missing, wrong or badly sized product, drawn again from the plan. */
export async function repairEdit(image: Buffer, guide: Buffer, instances: VerifyInstance[], v: RenderVerification, W: number, H: number, room?: Buffer): Promise<LocalEdit & { keys: string[]; instances: VerifyInstance[] }> {
  const bad = v.instances.filter((i) => needsRepair(i, instances)).map((b) => ({ b, inst: instances.find((i) => i.key === b.key && i.index === b.index)! }));
  const olds = bad.flatMap(({ b, inst }) => (b.verdict === "missing" ? [] : [b.drawn ?? inst.rect]));
  const keep = await uncover(await keepMask(instances, new Set(bad.map(({ b }) => `${b.key}#${b.index}`)), W, H), image, guide, olds, W, H);
  const e = await localEdit(image, guide, bad.map(({ b, inst }) => ({ rect: inst.rect, grow: 0.3, old: standsThere(b, inst.rect, v.extras, inst.role === "pendant_light", W, H), hanging: inst.role === "pendant_light", onWall: inst.role === "wall_light" })), W, H, keep, room, await solidMask(bad.map((x) => x.inst), W, H), drawnPieces(v, W, H));
  return { ...e, keys: [...new Set(bad.map((x) => x.b.key))], instances: bad.map((x) => x.inst) };
}

/** The area around an unwanted object without the pieces beside it; null when a piece covers more than a sliver of the object itself. */
export function besides(object: Rect, area: Rect, pieces: Rect[]): Rect | null {
  let r = area;
  for (const p of pieces) {
    if (!hits(r, p)) continue;
    const cuts = [{ ...r, w: p.x - r.x }, { ...r, x: p.x + p.w, w: r.x + r.w - p.x - p.w }, { ...r, h: p.y - r.y }, { ...r, y: p.y + p.h, h: r.y + r.h - p.y - p.h }].filter((c) => c.w > 0 && c.h > 0);
    r = cuts.sort((a, b) => b.w * b.h - a.w * a.h)[0] ?? { ...r, w: 0, h: 0 };
  }
  const w = Math.min(r.x + r.w, object.x + object.w) - Math.max(r.x, object.x), h = Math.min(r.y + r.h, object.y + object.h) - Math.max(r.y, object.y);
  return w > 0 && h > 0 && w * h >= object.w * object.h * 0.85 ? r : null;
}

/** Unplanned objects that do not touch a product: the client's own room is put back there, no AI needed. null = nothing to do. */
export async function withoutExtras(image: Buffer, room: Buffer, v: RenderVerification, instances: VerifyInstance[], W: number, H: number): Promise<Buffer | null> {
  const free = v.extras.map((e) => besides(e.rect, grow(e.rect, 0.12, W, H), instances.map((i) => i.rect))).filter((r): r is Rect => !!r);
  return free.length ? sharp(await emptied(image, room, free, W, H, await solidMask(instances, W, H), { pieces: drawnPieces(v, W, H), cleared: free })).png({ compressionLevel: 1 }).toBuffer() : null;
}

/**
 * A piece that is still missing after the last correction leaves nothing behind: what stands at its place is not the product (a pale
 * ghost of a lamp, a lonely cord), so the client's room is put back there. The item stays "Missing" in the list.
 */
export async function withoutRemains(image: Buffer, room: Buffer, v: RenderVerification, instances: VerifyInstance[], W: number, H: number): Promise<Buffer | null> {
  const lost = v.instances.filter((i) => i.verdict === "missing").flatMap((i) => instances.filter((q) => q.key === i.key && q.index === i.index));
  const places = lost.map((i) => { const p = grow(i.rect, 0.5, W, H); return i.role === "pendant_light" ? { ...p, y: 0, h: p.y + p.h } : p; });
  if (!places.length) return null;
  const stay = instances.filter((i) => !lost.includes(i));
  return sharp(await emptied(image, room, places, W, H, await solidMask(stay, W, H), { pieces: drawnPieces(v, W, H), cleared: lost.map((i) => i.rect) })).png({ compressionLevel: 1 }).toBuffer();
}

export async function guidedRender(
  editor: ImageProvider,
  o: { room: Buffer; guide: Buffer; instances: VerifyInstance[]; products: GuidedProduct[]; width: number; height: number; seed: number; maxGenerations: number; onProgress?: (message: string) => Promise<void> | void;
    /** An edit of a picture that was already checked: only the areas of the changed pieces are made again. */
    start?: { image: Buffer; /** "key#index" of pieces that are new or moved */ fresh: Set<string>; /** where removed pieces stood in that picture; `floor`: their reflection on a shiny floor goes too */ gone: { rect: Rect; floor: boolean }[] } },
): Promise<GuidedResult> {
  const { width: W, height: H } = o;
  const maxRefs = Math.max(0, editor.info.capabilities.multipleReferenceImages);
  const uri = (b: Buffer) => `data:image/jpeg;base64,${b.toString("base64")}`;
  const room = await sharp(o.room).resize(W, H, { fit: "fill" }).png({ compressionLevel: 1 }).toBuffer();
  const attempts: GuidedAttempt[] = [];
  let provider = editor.info.id, model = editor.info.model, generations = 0;
  let best: { image: Buffer; v: RenderVerification | null } | null = null;
  const consider = (image: Buffer, v: RenderVerification | null) => { if (!best || scoreOf(v) > scoreOf(best.v)) best = { image, v }; };
  const check = (image: Buffer) => verifyRender({ room, guide: o.guide, result: image, width: W, height: H, instances: o.instances }).then((v) => (v.available ? v : null));

  const restoreRoom = async (image: Buffer, v: RenderVerification): Promise<{ image: Buffer; v: RenderVerification | null }> => {
    const t = Date.now(), fixed = await withoutExtras(image, room, v, o.instances, W, H);
    if (!fixed) return { image, v };
    const nv = await check(fixed);
    attempts.push({ step: "restore_room", seed: null, ms: Date.now() - t, products: [], verification: nv });
    return scoreOf(nv) > scoreOf(v) ? { image: fixed, v: nv } : { image, v };
  };

  // An edit of an earlier picture. Only removals: the client's own room is put back, no AI needed.
  let change: Awaited<ReturnType<typeof repairEdit>> | null = null;
  if (o.start) {
    const base = await sharp(o.start.image).resize(W, H, { fit: "fill" }).png({ compressionLevel: 1 }).toBuffer();
    const { fresh, gone } = o.start, id = (i: VerifyInstance) => `${i.key}#${i.index}`;
    // New pieces, plus finished pieces that a removed one was partly hiding, are drawn from the plan.
    const redraw = o.instances.filter((i) => fresh.has(id(i)) || gone.some((g) => hits(g.rect, i.rect)));
    const changes: EditArea[] = [...gone.map(({ rect, floor }) => ({ rect: floor ? { ...rect, h: Math.min(H - rect.y, Math.round(rect.h * 1.6)) } : rect, grow: 0.3, old: rect })), ...redraw.map((i) => ({ rect: i.rect, grow: 0.3, hanging: i.role === "pendant_light", onWall: i.role === "wall_light" }))];
    const keep = await keepMask(o.instances, new Set(redraw.map(id)), W, H);
    if (redraw.length) change = { ...(await localEdit(base, o.guide, changes, W, H, keep, room, await solidMask(redraw, W, H))), keys: [...new Set(redraw.map((i) => i.key))], instances: redraw };
    else {
      const t = Date.now(), areas = editAreas(changes, W, H);
      const image = areas.length ? await putBack(await emptied(base, o.guide, areas, W, H, keep), base, keep, W, H) : base;
      const v = await check(image);
      attempts.push({ step: "remove", seed: null, ms: Date.now() - t, products: [], verification: v });
      consider(image, v);
      if (!v || v.passed) return { image: await photo(image), verification: v, attempts, generations, provider, model };
    }
    o.start.image = base;
  }

  while (generations < o.maxGenerations) {
    // What to do next: the first picture, or a repair of the best one. The room is the client's photo, so a repair can also start from a picture
    // in which most pieces are wrong; it keeps the right ones. A fresh try only when the room itself was changed.
    const cur = best as { image: Buffer; v: RenderVerification | null } | null;
    const badKeys = cur?.v ? [...new Set(cur.v.instances.filter((i) => needsRepair(i, o.instances)).map((i) => i.key))] : [];
    const repairable = !!cur?.v && o.products.filter((p) => badKeys.includes(p.key)).every((p) => p.drawn) && cur.v.room.kept && badKeys.length > 0;
    const edit = change ?? (repairable ? await repairEdit(cur.image, o.guide, o.instances, cur.v!, W, H, room) : null);
    const from = change ? o.start!.image : cur?.image;
    const step: GuidedAttempt["step"] = change ? "edit" : edit ? "repair" : "generate";
    change = null;
    const input = edit?.input ?? o.guide;
    const products = edit ? o.products.filter((p) => edit.keys.includes(p.key)) : o.products;
    const withRef = [...products].sort((a, b) => Number(a.drawn) - Number(b.drawn)).slice(0, maxRefs);
    const instances = edit ? onSheet(edit.tiles, edit.instances) : o.instances;
    const prompt = buildGuidedPrompt({ products, instances, width: W, references: withRef.map((p) => p.key), repair: !!edit, two: edit ? sheetWord(edit.tiles) : undefined, height: H });
    const seed = o.seed + generations * 101;
    await o.onProgress?.(step === "edit" ? `Changing only this part of the picture: ${products.map((p) => p.name).join(", ")}` : step === "repair" ? `Correcting ${products.map((p) => p.name).join(", ")}` : generations ? "Trying again for a better picture" : "Rendering a realistic photo with your real products (online AI)");
    const t = Date.now();
    let out: Awaited<ReturnType<ImageProvider["render"]>>;
    try {
      out = await editor.render({ mode: "design", prompt, roomImageDataUri: uri(input), referenceImages: withRef.map((p) => uri(p.reference)), width: W, height: H, seed });
    } catch (e) {
      if (best) break; // quota or service error during a correction: keep the best picture so far, with its verdict
      throw e;
    }
    generations++;
    provider = out.provider; model = out.model;
    const answer = await sharp(out.bytes).resize(W, H, { fit: "fill" }).png({ compressionLevel: 1 }).toBuffer();
    const ms = Date.now() - t;
    const image = edit && from ? await applyLocalEdit(from, answer, edit, W, H) : await inOwnRoom(answer, room, o.instances, W, H);
    await o.onProgress?.("Checking the picture against the plan");
    let v = await check(image);
    attempts.push({ step, seed, ms, products: products.map((p) => p.name), prompt, verification: v });
    let shown: Buffer = image;
    // Right shape, slightly wrong colour: brought to the product photo without an AI call.
    const tuned = v ? await trueColours(image, o.guide, o.instances, v, W, H) : null;
    if (v && tuned) {
      const t2 = Date.now(), nv = await check(tuned.image);
      attempts.push({ step: "true_colours", seed: null, ms: Date.now() - t2, products: tuned.changed, verification: nv });
      if (scoreOf(nv) >= scoreOf(v)) { shown = tuned.image; v = nv; }
    }
    if (v?.extras.length) ({ image: shown, v } = await restoreRoom(shown, v));
    consider(shown, v);
    if (!v || v.passed) break; // passed, or this computer cannot check (reported as unchecked)
    if (!v.instances.some((i) => needsRepair(i, o.instances)) && !v.extras.length && v.room.kept) break;
  }
  let b = best as unknown as { image: Buffer; v: RenderVerification | null };
  const t = Date.now(), clean = b.v ? await withoutRemains(b.image, room, b.v, o.instances, W, H) : null;
  if (b.v && clean) {
    const nv = await check(clean);
    attempts.push({ step: "restore_room", seed: null, ms: Date.now() - t, products: [], verification: nv });
    if (scoreOf(nv) >= scoreOf(b.v)) b = { image: clean, v: nv };
  }
  return { image: await photo(b.image), verification: b.v, attempts, generations, provider, model };
}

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
 *   1. unplanned objects are removed by restoring the client's own room pixels there (no AI call);
 *   2. missing, wrong or badly sized products are drawn into the picture again from the guide and only that part is
 *      re-rendered, zoomed in (localEdit); the rest of the picture keeps its pixels;
 *   3. a completely wrong picture is generated again with another seed.
 * The best picture is returned with its verdict; the caller decides what may be shown.
 */
import sharp from "sharp";
import type { ImageProvider } from "./types";
import type { Rect } from "./placement";
import { HANGING, verifyRender, type RenderVerification, type VerifyInstance } from "./verify-render";

export type GuidedProduct = { key: string; name: string; role: string; quantity: number; /** product photo, JPEG */ reference: Buffer; /** false = only a staged photo exists: described, not drawn in the guide */ drawn: boolean; /** e.g. "110 cm wide, 42 cm tall" */ size?: string };
export type GuidedAttempt = { step: "generate" | "repair" | "restore_room"; seed: number | null; ms: number; products: string[]; prompt?: string; verification: RenderVerification | null };
export type GuidedResult = { image: Buffer; verification: RenderVerification | null; attempts: GuidedAttempt[]; generations: number; provider: string; model: string };

const ROLE_WORD: Record<string, string> = { pendant_light: "pendant light", side_table: "side table", coffee_table: "coffee table", dining_table: "dining table", floor_lamp: "floor lamp", wall_light: "wall light", table_lamp: "table lamp", wall_art: "wall art" };
const word = (role: string) => ROLE_WORD[role] ?? role.replace(/_/g, " ");
const sideOf = (r: Rect, W: number) => { const c = (r.x + r.w / 2) / W; return c < 0.36 ? "on the left" : c > 0.64 ? "on the right" : "in the centre"; };

/** Which products get their own reference photo first when the service takes fewer photos than there are products (main pieces first). */
const PHOTO_ORDER = ["coffee_table", "dining_table", "seating", "console", "side_table", "floor_lamp", "planter", "pendant_light", "lighting", "wall_light", "mirror", "wall_art", "fountain", "fireplace", "table_lamp", "decor"];
export const photoPriority = (role: string) => { const i = PHOTO_ORDER.indexOf(role); return i < 0 ? PHOTO_ORDER.length : i; };

/** The instruction. `only` = repair: just these products are flat in the picture, everything else is finished. */
export function buildGuidedPrompt(o: { products: GuidedProduct[]; instances: VerifyInstance[]; width: number; references: string[]; repair?: boolean }): string {
  const line = (p: GuidedProduct) => {
    const own = o.instances.filter((i) => i.key === p.key);
    const where = [...new Set(own.map((i) => sideOf(i.rect, o.width)))].join(" and ");
    const ref = o.references.indexOf(p.key);
    return `${own.length} ${p.name} (${word(p.role)}${own.length > 1 ? "s" : ""}, ${where})${ref >= 0 ? ` = image ${ref + 2}` : ""}`;
  };
  const lines = o.products.filter((p) => p.drawn).map(line);
  const extra = o.products.filter((p) => !p.drawn).map((p) => `${line(p)}${p.size ? `, ${p.size}` : ""} — take only the ${word(p.role)} from that photo`);
  const also = extra.length ? `Also place, as real objects: ${extra.join("; ")}. ` : "";
  // The model draws small hanging lamps up to twice too big unless it is told how small they are (docs/BENCHMARKS.md).
  const small = o.products.filter((p) => p.drawn && HANGING.test(p.role)).map((p) => ({ p, share: Math.max(0, ...o.instances.filter((i) => i.key === p.key).map((i) => i.rect.w / o.width)) })).filter((x) => x.share > 0 && x.share < 0.12);
  const sizes = small.map(({ p, share }) => `The ${word(p.role)} is small: only ${Math.max(1, Math.round(share * 100))}% of the picture width. Keep it that small. `).join("");
  const n = o.products.reduce((s, p) => s + o.instances.filter((i) => i.key === p.key).length, 0);
  const copy = o.references.length ? "Copy each product's exact design, shape, material and colour from its reference image. " : "Keep each product's exact design, shape, material and colour. ";
  const volume = "Give them true volume, correct perspective, natural light from the room and soft contact shadows; remove white edges and cut-out borders. ";
  if (o.repair)
    return `Image 1 is an interior photograph in which ${n === 1 ? "one product was" : `${n} products were`} pasted as flat cut-outs: ${lines.join("; ")}. Turn only the pasted cut-outs into real solid objects in exactly the same place and at exactly the same size. ` +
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
  return sharp(base).composite([{ input: await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer() }]).jpeg({ quality: 94 }).toBuffer();
}

const grow = (r: Rect, f: number, W: number, H: number): Rect => {
  const dx = Math.max(10, r.w * f), dy = Math.max(10, r.h * f);
  const x = Math.max(0, Math.round(r.x - dx)), y = Math.max(0, Math.round(r.y - dy));
  return { x, y, w: Math.min(W, Math.round(r.x + r.w + dx)) - x, h: Math.min(H, Math.round(r.y + r.h + dy)) - y };
};
const hits = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Higher is better: right products first, then no unplanned objects; a lost room is worst. */
export const scoreOf = (v: RenderVerification | null) => (!v || !v.available ? 0 : v.correct - v.extras.length * 0.6 + v.instances.filter((i) => i.verdict === "uncertain" || i.verdict === "wrong_size").length * 0.5 - (v.room.kept ? 0 : 100));

export const NEEDS_REPAIR = new Set(["missing", "wrong_product", "wrong_size"]);
/** Soft edge (px) when part of a picture is put back. */
const FEATHER = 22;
export type LocalEdit = { /** what the model gets: a zoomed part of the picture with the planned products drawn in, W × H */ input: Buffer; crop: Rect; /** areas taken from the model's answer; everything else keeps its pixels */ areas: Rect[] };
/**
 * A local edit: zoom into the part of the picture around `rects`, draw the plan there, let the model finish only that part.
 * The rest of the picture is not sent through the model, so it cannot change. Zooming also keeps small lamps at their real
 * size: at full view the model draws them up to twice as large.
 */
export async function localEdit(image: Buffer, guide: Buffer, rects: { rect: Rect; grow: number; /** what stands there now: has to disappear completely */ old?: Rect | null; /** hanging lamp: include the cord up to the ceiling */ hanging?: boolean }[], W: number, H: number): Promise<LocalEdit> {
  const areas = rects.map((r) => {
    let a = grow(r.rect, r.grow, W, H);
    if (r.old) { // plus the soft edge, or a ghost of the old object stays visible
      const m = FEATHER + 6, x = Math.max(0, Math.min(a.x, r.old.x - m)), y = Math.max(0, Math.min(a.y, r.old.y - m));
      a = { x, y, w: Math.min(W, Math.max(a.x + a.w, r.old.x + r.old.w + m)) - x, h: Math.min(H, Math.max(a.y + a.h, r.old.y + r.old.h + m)) - y };
    }
    return r.hanging ? { ...a, y: 0, h: a.y + a.h } : a;
  });
  const drawn = await blendRegions(image, await matchLight(image, guide, areas, W, H), areas, W, H);
  const x0 = Math.min(...areas.map((a) => a.x)), y0 = Math.min(...areas.map((a) => a.y)), x1 = Math.max(...areas.map((a) => a.x + a.w)), y1 = Math.max(...areas.map((a) => a.y + a.h));
  // Same shape as the picture, with surroundings, never closer than 2.5× (too little context) and never the areas' edge at the border.
  const f = Math.min(1, Math.max(0.4, ((x1 - x0) * 1.6) / W, ((y1 - y0) * 1.6) / H));
  const w = Math.round(W * f), h = Math.round(H * f);
  const at = (c: number, size: number, max: number) => Math.round(Math.min(Math.max(0, c - size / 2), max - size));
  const crop = { x: at((x0 + x1) / 2, w, W), y: at((y0 + y1) / 2, h, H), w, h };
  const input = await sharp(drawn).extract({ left: crop.x, top: crop.y, width: w, height: h }).resize(W, H, { fit: "fill", kernel: "lanczos3" }).jpeg({ quality: 95 }).toBuffer();
  return { input, crop, areas };
}
/** The finished picture has its own light; the plan is brought to it area by area (colour ratio along the area's border). */
async function matchLight(image: Buffer, guide: Buffer, areas: Rect[], W: number, H: number): Promise<Buffer> {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const [a, g] = await Promise.all([raw(image), raw(guide)]);
  const out = Buffer.from(g);
  for (const r of areas) {
    const ratio: number[][] = [[], [], []];
    for (let y = r.y; y < r.y + r.h; y += 2) for (let x = r.x; x < r.x + r.w; x += 2) {
      if (x - r.x > 10 && r.x + r.w - x > 10 && y - r.y > 10 && r.y + r.h - y > 10) continue;
      const i = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) ratio[c]!.push((a[i + c]! + 8) / (g[i + c]! + 8));
    }
    const gain = ratio.map((l) => Math.min(1.5, Math.max(0.6, l.sort((p, q) => p - q)[l.length >> 1] ?? 1)));
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) { const i = (y * W + x) * 3; for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.round(g[i + c]! * gain[c]!)); }
  }
  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 97 }).toBuffer();
}
/** Puts the model's answer for a local edit back into the picture. */
export async function applyLocalEdit(image: Buffer, answer: Buffer, e: LocalEdit, W: number, H: number): Promise<Buffer> {
  const part = await sharp(answer).resize(e.crop.w, e.crop.h, { fit: "fill", kernel: "lanczos3" }).toBuffer();
  const full = await sharp(image).resize(W, H, { fit: "fill" }).composite([{ input: part, left: e.crop.x, top: e.crop.y }]).jpeg({ quality: 97 }).toBuffer();
  return blendRegions(image, await matchLight(image, full, e.areas, W, H), e.areas, W, H, FEATHER);
}
/** The correction for a checked picture: every missing, wrong or badly sized product, drawn again from the plan. */
export async function repairEdit(image: Buffer, guide: Buffer, instances: VerifyInstance[], v: RenderVerification, W: number, H: number): Promise<LocalEdit & { keys: string[]; instances: VerifyInstance[] }> {
  const bad = v.instances.filter((i) => NEEDS_REPAIR.has(i.verdict)).map((b) => ({ b, inst: instances.find((i) => i.key === b.key && i.index === b.index)! }));
  const e = await localEdit(image, guide, bad.map(({ b, inst }) => ({ rect: inst.rect, grow: 0.3, old: b.verdict === "missing" ? null : b.drawn, hanging: inst.role === "pendant_light" })), W, H);
  return { ...e, keys: [...new Set(bad.map((x) => x.b.key))], instances: bad.map((x) => x.inst) };
}

export async function guidedRender(
  editor: ImageProvider,
  o: { room: Buffer; guide: Buffer; instances: VerifyInstance[]; products: GuidedProduct[]; width: number; height: number; seed: number; maxGenerations: number; onProgress?: (message: string) => Promise<void> | void },
): Promise<GuidedResult> {
  const { width: W, height: H } = o;
  const maxRefs = Math.max(0, editor.info.capabilities.multipleReferenceImages);
  const uri = (b: Buffer) => `data:image/jpeg;base64,${b.toString("base64")}`;
  const room = await sharp(o.room).resize(W, H, { fit: "fill" }).jpeg({ quality: 94 }).toBuffer();
  const attempts: GuidedAttempt[] = [];
  let provider = editor.info.id, model = editor.info.model, generations = 0;
  let best: { image: Buffer; v: RenderVerification | null } | null = null;
  const consider = (image: Buffer, v: RenderVerification | null) => { if (!best || scoreOf(v) > scoreOf(best.v)) best = { image, v }; };
  const check = (image: Buffer) => verifyRender({ room, guide: o.guide, result: image, width: W, height: H, instances: o.instances }).then((v) => (v.available ? v : null));

  /** Unplanned objects that do not touch a product: put the client's own room back there. */
  const restoreRoom = async (image: Buffer, v: RenderVerification): Promise<{ image: Buffer; v: RenderVerification | null }> => {
    const free = v.extras.map((e) => grow(e.rect, 0.12, W, H)).filter((r) => !o.instances.some((i) => hits(r, i.rect)));
    if (!free.length) return { image, v };
    const t = Date.now();
    const fixed = await blendRegions(image, room, free, W, H, 14);
    const nv = await check(fixed);
    attempts.push({ step: "restore_room", seed: null, ms: Date.now() - t, products: [], verification: nv });
    return scoreOf(nv) > scoreOf(v) ? { image: fixed, v: nv } : { image, v };
  };

  while (generations < o.maxGenerations) {
    // What to do next: the first picture, a repair of the best one, or a fresh try when most of it is wrong.
    const cur = best as { image: Buffer; v: RenderVerification | null } | null;
    const badKeys = cur?.v ? [...new Set(cur.v.instances.filter((i) => NEEDS_REPAIR.has(i.verdict)).map((i) => i.key))] : [];
    const repairable = !!cur?.v && o.products.filter((p) => badKeys.includes(p.key)).every((p) => p.drawn) && cur.v.room.kept && badKeys.length > 0 && cur.v.correct >= Math.ceil(cur.v.requested / 2);
    const edit = repairable ? await repairEdit(cur.image, o.guide, o.instances, cur.v!, W, H) : null;
    const step: GuidedAttempt["step"] = edit ? "repair" : "generate";
    const input = edit?.input ?? o.guide;
    const products = edit ? o.products.filter((p) => edit.keys.includes(p.key)) : o.products;
    const withRef = [...products].sort((a, b) => Number(a.drawn) - Number(b.drawn)).slice(0, maxRefs);
    const instances = edit ? edit.instances.map((i) => ({ ...i, rect: { ...i.rect, x: ((i.rect.x - edit.crop.x) * W) / edit.crop.w, w: (i.rect.w * W) / edit.crop.w } })) : o.instances;
    const prompt = buildGuidedPrompt({ products, instances, width: W, references: withRef.map((p) => p.key), repair: !!edit });
    const seed = o.seed + generations * 101;
    await o.onProgress?.(step === "repair" ? `Correcting ${products.map((p) => p.name).join(", ")}` : generations ? "Trying again for a better picture" : "Rendering a realistic photo with your real products (online AI)");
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
    const answer = await sharp(out.bytes).resize(W, H, { fit: "fill" }).jpeg({ quality: 95 }).toBuffer();
    const image = edit && cur ? await applyLocalEdit(cur.image, answer, edit, W, H) : answer;
    const ms = Date.now() - t;
    await o.onProgress?.("Checking the picture against the plan");
    let v = await check(image);
    attempts.push({ step, seed, ms, products: products.map((p) => p.name), prompt, verification: v });
    let shown: Buffer = image;
    if (v?.extras.length) ({ image: shown, v } = await restoreRoom(image, v));
    consider(shown, v);
    if (!v || v.passed) break; // passed, or this computer cannot check (reported as unchecked)
    if (!v.instances.some((i) => NEEDS_REPAIR.has(i.verdict)) && !v.extras.length && v.room.kept) break; // only "uncertain" left: for a person
  }
  const b = best as unknown as { image: Buffer; v: RenderVerification | null };
  return { image: b.image, verification: b.v, attempts, generations, provider, model };
}

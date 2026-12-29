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
 *   2. missing or wrong products are drawn into the picture again from the guide and only those are re-rendered, so the
 *      products that were right stay as they are;
 *   3. a completely wrong picture is generated again with another seed.
 * The best picture is returned with its verdict; the caller decides what may be shown.
 */
import sharp from "sharp";
import type { ImageProvider } from "./types";
import type { Rect } from "./placement";
import { verifyRender, type RenderVerification, type VerifyInstance } from "./verify-render";

export type GuidedProduct = { key: string; name: string; role: string; quantity: number; /** product photo, JPEG */ reference: Buffer; /** false = only a staged photo exists: described, not drawn in the guide */ drawn: boolean; /** e.g. "110 cm wide, 42 cm tall" */ size?: string };
export type GuidedAttempt = { step: "generate" | "repair" | "restore_room"; seed: number | null; ms: number; products: string[]; prompt?: string; verification: RenderVerification | null };
export type GuidedResult = { image: Buffer; verification: RenderVerification | null; attempts: GuidedAttempt[]; generations: number; provider: string; model: string };

const ROLE_WORD: Record<string, string> = { pendant_light: "pendant light", side_table: "side table", coffee_table: "coffee table", dining_table: "dining table", floor_lamp: "floor lamp", wall_light: "wall light", table_lamp: "table lamp", wall_art: "wall art" };
const word = (role: string) => ROLE_WORD[role] ?? role.replace(/_/g, " ");
const sideOf = (r: Rect, W: number) => { const c = (r.x + r.w / 2) / W; return c < 0.36 ? "on the left" : c > 0.64 ? "on the right" : "in the centre"; };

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
  const n = o.products.reduce((s, p) => s + o.instances.filter((i) => i.key === p.key).length, 0);
  const copy = o.references.length ? "Copy each product's exact design, shape, material and colour from its reference image. " : "Keep each product's exact design, shape, material and colour. ";
  const volume = "Give them true volume, correct perspective, natural light from the room and soft contact shadows; remove white edges and cut-out borders. ";
  if (o.repair)
    return `Image 1 is an interior photograph in which ${n === 1 ? "one product was" : `${n} products were`} pasted as flat cut-outs: ${lines.join("; ")}. Turn only the pasted cut-outs into real solid objects in exactly the same place and at exactly the same size. ` +
      copy + volume + "Keep everything else in image 1 exactly as it is: all other furniture and lamps, walls, windows, doors, ceiling, floor and camera angle. Do not add or remove anything. All surfaces stay empty.";
  return `Image 1 is a photo of a room where flat product cut-outs were pasted to show the layout. Turn it into one realistic interior photograph. ` +
    `Each pasted cut-out becomes a real solid object in exactly the same place and at exactly the same size as in image 1: ${lines.join("; ")}. ` + also + copy +
    `There are exactly ${n} products in total, each one fully visible. ` + volume +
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
export const scoreOf = (v: RenderVerification | null) => (!v || !v.available ? 0 : v.correct - v.extras.length * 0.6 + v.instances.filter((i) => i.verdict === "uncertain").length * 0.5 - (v.room.kept ? 0 : 100));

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
    const badKeys = cur?.v ? [...new Set(cur.v.instances.filter((i) => i.verdict === "missing" || i.verdict === "wrong_product").map((i) => i.key))] : [];
    const repairable = !!cur?.v && o.products.filter((p) => badKeys.includes(p.key)).every((p) => p.drawn) && cur.v.room.kept && badKeys.length > 0 && cur.v.correct >= Math.ceil(cur.v.requested / 2);
    let input = o.guide, products = o.products, step: GuidedAttempt["step"] = "generate";
    if (repairable) {
      step = "repair";
      products = o.products.filter((p) => badKeys.includes(p.key));
      const bad = cur.v!.instances.filter((i) => i.verdict === "missing" || i.verdict === "wrong_product");
      const rects = bad.map((b) => grow(o.instances.find((i) => i.key === b.key && i.index === b.index)!.rect, 0.1, W, H));
      input = await blendRegions(cur.image, o.guide, rects, W, H);
    }
    const withRef = [...products].sort((a, b) => Number(a.drawn) - Number(b.drawn)).slice(0, maxRefs);
    const instances = step === "repair" ? o.instances.filter((i) => badKeys.includes(i.key)) : o.instances;
    const prompt = buildGuidedPrompt({ products, instances, width: W, references: withRef.map((p) => p.key), repair: step === "repair" });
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
    const image = await sharp(out.bytes).resize(W, H, { fit: "fill" }).jpeg({ quality: 94 }).toBuffer();
    const ms = Date.now() - t;
    await o.onProgress?.("Checking the picture against the plan");
    let v = await check(image);
    attempts.push({ step, seed, ms, products: products.map((p) => p.name), prompt, verification: v });
    let shown: Buffer = image;
    if (v?.extras.length) ({ image: shown, v } = await restoreRoom(image, v));
    consider(shown, v);
    if (!v || v.passed) break; // passed, or this computer cannot check (reported as unchecked)
    if (!v.instances.some((i) => i.verdict === "missing" || i.verdict === "wrong_product") && !v.extras.length && v.room.kept) break; // only "uncertain" left: for a person
  }
  const b = best as unknown as { image: Buffer; v: RenderVerification | null };
  return { image: b.image, verification: b.v, attempts, generations, provider, model };
}

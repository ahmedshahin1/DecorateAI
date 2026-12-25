/**
 * Reference photo render — the founder-approved approach (PoC D1, 2026-12-21).
 *
 * The client's room photo and the merchant's AUTHENTIC product photos go to a multi-reference image model
 * (FLUX.2-klein-4B). The model redraws every product as a real 3-D object in the room's perspective, light and shadows
 * while keeping its design. The placement plan (real catalog size, quantity, position) is written into the prompt, so
 * different design versions get different arrangements of the same products.
 *
 * Guards (measured on the PoC outputs, not tuned to pass):
 * - at most KLEIN_MAX_REFS distinct products per call; more products are added in further passes on the result;
 * - the room must survive: mean grey difference of the upper part of the photo (walls, window, ceiling) vs the
 *   original ≤ ROOM_CHANGE_MAX. PoC: good outputs 7–12, a broken output (room lost) 57.
 */
import sharp from "sharp";
import { safeFetch } from "@/lib/safe-fetch";
import type { Dims } from "@/server/catalog/product-dims";
import type { ImageProvider } from "./types";

export const ROOM_CHANGE_MAX = 30;

export type RefProduct = {
  key: string;
  name: string;
  role: string;
  quantity: number;
  dims: Dims;
  look: string; // catalog colours/materials, may be ""
  where: string; // e.g. "on the left towards the back"
  photoUrl: string;
};

const ROLE_WORD: Record<string, string> = { pendant_light: "pendant light", side_table: "side table", coffee_table: "coffee table", floor_lamp: "floor lamp", wall_light: "wall light", table_lamp: "table lamp" };
const sizeText = (d: Dims) =>
  [d.widthCm ? `${Math.round(d.widthCm)} cm wide` : "", d.heightCm ? `${Math.round(d.heightCm)} cm tall` : ""].filter(Boolean).join(", ");
const count = (n: number) => (n === 1 ? "ONE" : `exactly ${n}`);

/**
 * Prompt layout by role, like the approved PoC prompt (coffee table centred, side table beside it, tall pieces in
 * opposite corners, pendant above the table). The pixel placement plan is not used for this: in tests it packed four
 * products into the left 40 % of the photo and the model then dropped products. `variant` (the design version) mirrors
 * and rotates the corners so each version gets a different arrangement of the same products.
 */
export function promptLayout(products: { key: string; role: string; mount: string }[], variant: number): Map<string, string> {
  const flip = variant % 2 === 1;
  const L = flip ? "right" : "left";
  const R = flip ? "left" : "right";
  const hasCoffee = products.some((p) => p.role === "coffee_table" || p.role === "dining_table");
  const anchor = hasCoffee ? (products.find((p) => p.role === "dining_table") ? "dining table" : "coffee table") : null;
  const corners = [`in the back-${L} corner`, `in the back-${R} corner`, `in the front-${R} of the room`, `in the front-${L} of the room`];
  const rot = Math.floor(variant / 2) % corners.length;
  const freeCorners = [...corners.slice(rot), ...corners.slice(0, rot)];
  const wallSpots = [`against the back wall on the ${L}`, `against the back wall on the ${R}`, "against the back wall in the centre"];
  const sideSpots = [`beside the ${anchor ?? "centre of the room"} on its ${L}`, `beside the ${anchor ?? "centre of the room"} on its ${R}`];
  const out = new Map<string, string>();
  const take = (arr: string[], fallback: () => string) => arr.shift() ?? fallback();
  for (const p of products) {
    let w: string;
    if (p.role === "coffee_table" || p.role === "dining_table") w = "in the centre of the floor";
    else if (p.role === "side_table") w = take(sideSpots, () => take(freeCorners, () => "near the centre"));
    else if (p.role === "pendant_light" || p.role === "lighting" || p.mount === "ceiling") w = `hanging from the ceiling${anchor ? ` above the ${anchor}` : " in the centre"}`;
    else if (p.mount === "wall") w = `on the back wall on the ${L}`;
    else if (p.mount === "surface") w = anchor ? `on top of the ${anchor}` : "on a table top";
    else if (p.role === "console" || p.role === "seating" || p.role === "fireplace" || p.role === "counter") w = take(wallSpots, () => take(freeCorners, () => "near a wall"));
    else w = take(freeCorners, () => take(wallSpots, () => "in a free spot on the floor"));
    out.set(p.key, w);
  }
  return out;
}

/** The instruction for one pass. Product photos are images 2, 3, … in the order given. */
export function buildReferencePrompt(products: RefProduct[], opts: { roomType: string; keepExisting: boolean }): string {
  const parts = products.map((p, i) => {
    const word = ROLE_WORD[p.role] ?? p.role.replace(/_/g, " ");
    const size = sizeText(p.dims);
    const extra = p.role === "planter" ? ", empty, no plant" : "";
    return `${count(p.quantity)} ${p.name} (${word}) from image ${i + 2}${size || p.look || extra ? ` (${[size, p.look].filter(Boolean).join("; ")}${extra})` : ""}, placed ${p.where} — take only the ${word} from image ${i + 2}, nothing else from that photo`;
  });
  const pendants = products.some((p) => p.role === "pendant_light") ? " A pendant light hangs from the ceiling on a thin cord." : "";
  return (
    `Image 1 is a photo of a ${opts.roomType.replace(/_/g, " ")}. Furnish this exact room with ONLY the following ${products.length === 1 ? "product" : `${products.length} products`}, ` +
    `copying each product's exact design, shape, proportions, colour and material from its reference photo: ${parts.join("; ")}.${pendants} ` +
    `Exactly the stated number of each product. Every product stands apart and is fully visible: none hides behind another. Realistic scale, perspective, contact shadows and natural light from the room's windows. ` +
    `Keep the room exactly as in image 1: same walls, doors, windows, ceiling, lights, floor and camera angle.` +
    (opts.keepExisting ? " Keep every object already in image 1 exactly as it is and where it is." : "") +
    ` Do not add any other furniture, sofa, chair, rug, plant, cushion, artwork or decoration. ` +
    `All table tops stay completely empty: no vase, book, cup, tray or any object on them.`
  );
}

/** Mean grey difference (0–255) of the upper 30 % of the photo — walls, window, ceiling — at 64 × 48. */
export async function upperRoomChange(original: Buffer, result: Buffer): Promise<number> {
  const g = (b: Buffer) => sharp(b).resize(64, 48, { fit: "fill" }).greyscale().blur(1).raw().toBuffer();
  const [a, b] = await Promise.all([g(original), g(result)]);
  const rows = 14;
  let s = 0;
  for (let i = 0; i < 64 * rows; i++) s += Math.abs(a[i]! - b[i]!);
  return s / (64 * rows);
}

async function productPhoto(url: string): Promise<string> {
  const r = await safeFetch(url, { allowedHosts: [new URL(url).hostname], timeoutMs: 45_000 });
  if (!r.ok) throw new Error(`product photo HTTP ${r.status}`);
  const jpg = await sharp(Buffer.from(await r.arrayBuffer())).rotate().resize(768, 768, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer();
  return `data:image/jpeg;base64,${jpg.toString("base64")}`;
}

export type ReferenceRenderResult = { image: Buffer; passes: { keys: string[]; ms: number; room_change: number; prompt: string }[]; provider: string; model: string };

/** Runs the passes. Throws on any failure (service error or room not preserved): the caller decides what to show. */
export async function referenceRender(
  editor: ImageProvider,
  room: Buffer,
  products: RefProduct[],
  opts: { roomType: string; width: number; height: number; seed: number; maxRefs: number },
): Promise<ReferenceRenderResult> {
  const original = await sharp(room).resize(opts.width, opts.height, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
  let current = original;
  const passes: ReferenceRenderResult["passes"] = [];
  let provider = editor.info.id;
  let model = editor.info.model;
  for (let i = 0; i < products.length; i += opts.maxRefs) {
    const batch = products.slice(i, i + opts.maxRefs);
    const t0 = Date.now();
    const refs = await Promise.all(batch.map((p) => productPhoto(p.photoUrl)));
    const prompt = buildReferencePrompt(batch, { roomType: opts.roomType, keepExisting: i > 0 });
    const out = await editor.render({ mode: "design", prompt, roomImageDataUri: `data:image/jpeg;base64,${current.toString("base64")}`, referenceImages: refs, width: opts.width, height: opts.height, seed: opts.seed + i });
    const resized = await sharp(out.bytes).resize(opts.width, opts.height, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
    const change = await upperRoomChange(original, resized);
    passes.push({ keys: batch.map((b) => b.key), ms: Date.now() - t0, room_change: Math.round(change * 10) / 10, prompt });
    if (change > ROOM_CHANGE_MAX) throw new RoomNotPreservedError(change);
    current = resized;
    provider = out.provider;
    model = out.model;
  }
  return { image: current, passes, provider, model };
}

export class RoomNotPreservedError extends Error {
  constructor(public change: number) {
    super(`the AI changed the room too much (difference ${Math.round(change)} > ${ROOM_CHANGE_MAX})`);
  }
}

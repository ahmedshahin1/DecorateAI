/**
 * Refined scene renderer (stages C + D of the real-product pipeline). Replaces "paste photos on the room" as the
 * final output when the local engine is running:
 *
 *   C1  catalog pieces that stand BEHIND illustrative furniture are drawn first (so the sofa can hide them);
 *   C2  complete-interior mode only: illustrative furniture (sofa, rug) is generated INTO proxy geometry —
 *       a box/quad in real centimetres projected with the room camera, drawn into the depth map that conditions
 *       the generator (ControlNet depth). Never a catalog product, never priced;
 *   C3  the remaining catalog pieces are drawn at their perspective size (preliminary render);
 *   D   generative refinement: the local SD-1.5 engine regenerates ONLY the band around every product, its
 *       contact/shadow zone and the seams of illustrative furniture (masked, depth + edge ControlNets), so
 *       objects get real contact shadows, light and edges while walls/windows/doors stay pixel-exact;
 *   D2  product identity: inside each product the original photo pixels are kept and relit with the refined
 *       image's low-frequency shading (shading transfer) — texture, colour and silhouette stay the merchant's;
 *   V   validation: identity per instance, room preservation, halo artifacts, contact shadow, and a local vision
 *       check (Grounding DINO) that every placed piece is still visible and nothing was added.
 *
 * Without the engine the caller keeps the preliminary render and labels it "basic preview".
 */
import sharp from "sharp";
import { detect } from "./detect";
import { engineInpaint, workingSize } from "./local-engine";
import { footprintPolygon, renderPlan, type Layer } from "./plan-render";
import type { Footprint, Instance, PlacementPlan } from "./placement";
import { depthMap, floorToImage, imageToFloor, pointAt, type RoomGeometry } from "./room-geometry";

export type InteriorMode = "catalog_only" | "complete_interior";

export type IllustrativeItem = {
  kind: "sofa" | "rug";
  label: string;
  X: number;
  Z: number;
  w: number;
  d: number;
  h: number;
  footprint: Footprint;
};

/** Illustrative (non-catalog) furniture that completes the interior. Pure geometry — no pixels. */
export function planIllustrative(g: RoomGeometry, plan: PlacementPlan, roomType: string, catalogRoles: string[]): IllustrativeItem[] {
  const anchorItem = plan.items.find((i) => ["coffee_table", "dining_table"].includes(i.role) && i.instances.some((x) => x.zone === "centre"));
  if (!anchorItem) return [];
  const a = anchorItem.instances.find((x) => x.zone === "centre")!;
  const aW = anchorItem.dims.widthCm ?? 100, aD = anchorItem.dims.depthCm ?? aW;
  const out: IllustrativeItem[] = [];
  const living = ["living_room", "hotel", "commercial", "other", "office"].includes(roomType) && anchorItem.role === "coffee_table";
  // A sofa only when the catalog selection has no sofa (Shaheen Farouk Designs sells chairs and benches, no sofas).
  if (living && !catalogRoles.includes("sofa")) {
    const w = Math.min(240, Math.max(190, aW * 1.9)), d = 92, h = 82;
    // Ideally ~55 cm of legroom behind the table; in a shallow room the sofa backs onto the wall instead,
    // as long as 30 cm of legroom remain.
    const Z = Math.min(a.Z + aD / 2 + 55 + d / 2, g.wallZ - d / 2 - 6);
    if (Z - d / 2 - (a.Z + aD / 2) >= 30) out.push({ kind: "sofa", label: "Illustrative sofa (not a catalog product)", X: a.X, Z, w, d, h, footprint: { x0: a.X - w / 2, x1: a.X + w / 2, z0: Z - d / 2, z1: Z + d / 2 } });
  }
  if (living || anchorItem.role === "dining_table") {
    const sofa = out.find((x) => x.kind === "sofa");
    const w = Math.min(320, Math.max(200, aW + (anchorItem.role === "dining_table" ? 150 : 170)));
    const z0 = a.Z - aD / 2 - 55, z1 = sofa ? sofa.Z - sofa.d * 0.15 : a.Z + aD / 2 + (anchorItem.role === "dining_table" ? 75 : 45);
    out.push({ kind: "rug", label: "Illustrative rug (not a catalog product)", X: a.X, Z: (z0 + z1) / 2, w, d: z1 - z0, h: 1, footprint: { x0: a.X - w / 2, x1: a.X + w / 2, z0, z1 } });
  }
  return out;
}

type Raw = { data: Buffer; W: number; H: number; c: number };
const toRaw = async (img: Buffer, W: number, H: number, channels: 1 | 3 = 3): Promise<Raw> => {
  let s = sharp(img).resize(W, H, { fit: "fill" }).removeAlpha();
  if (channels === 1) s = s.greyscale();
  return { data: await s.raw().toBuffer(), W, H, c: channels };
};
const fromRaw = (r: Raw) => sharp(r.data, { raw: { width: r.W, height: r.H, channels: r.c as 1 | 3 } });
const polySvg = (W: number, H: number, polys: [number, number][][], fill = "white", extra = "") =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="black"/>${polys.map((p) => `<polygon points="${p.map((q) => q.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="${fill}"/>`).join("")}${extra}</svg>`);
/** Single-channel mask from an SVG, optionally grown (dilate ≈ px) and feathered. */
async function maskFrom(svg: Buffer, W: number, H: number, grow = 0, feather = 0): Promise<Buffer> {
  let m = await sharp(svg).resize(W, H).greyscale().raw().toBuffer();
  if (grow > 0) m = await sharp(m, { raw: { width: W, height: H, channels: 1 } }).blur(grow).threshold(12).greyscale().raw().toBuffer();
  if (feather > 0) m = await sharp(m, { raw: { width: W, height: H, channels: 1 } }).blur(feather).greyscale().raw().toBuffer();
  return m;
}
const maxMask = (a: Buffer, b: Buffer) => {
  const o = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) o[i] = Math.max(a[i]!, b[i]!);
  return o;
};
const growMask = async (m: Buffer, W: number, H: number, r: number, thr = 12) =>
  sharp(m, { raw: { width: W, height: H, channels: 1 } }).blur(r).threshold(thr).greyscale().raw().toBuffer();
const shrinkMask = async (m: Buffer, W: number, H: number, r: number) => sharp(m, { raw: { width: W, height: H, channels: 1 } }).blur(r).threshold(243).greyscale().raw().toBuffer();
const blurMask = async (m: Buffer, W: number, H: number, r: number) => sharp(m, { raw: { width: W, height: H, channels: 1 } }).blur(r).greyscale().raw().toBuffer();

/** Alpha of a set of product layers as one W×H mask. */
async function alphaOf(layers: Layer[], W: number, H: number): Promise<Buffer> {
  if (!layers.length) return Buffer.alloc(W * H);
  const png = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(layers).png().toBuffer();
  return sharp(png).extractChannel(3).raw().toBuffer();
}

/** Corners of a box (cm) projected into the image; convex hull = its silhouette. */
function boxHull(g: RoomGeometry, it: { X: number; Z: number; w: number; d: number }, z0: number, z1: number): [number, number][] {
  const pts: [number, number][] = [];
  for (const X of [it.X - it.w / 2, it.X + it.w / 2]) for (const Z of [it.Z - it.d / 2, it.Z + it.d / 2]) for (const h of [z0, z1]) {
    const p = pointAt(g, X, Z, h);
    pts.push([p.x, p.y]);
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
const floorQuad = (g: RoomGeometry, f: Footprint): [number, number][] =>
  ([[f.x0, f.z0], [f.x1, f.z0], [f.x1, f.z1], [f.x0, f.z1]] as const).map(([X, Z]) => {
    const p = floorToImage(g, X, Z);
    return [p.x, p.y] as [number, number];
  });

/**
 * Depth image (near = white) of the room + proxy geometry. The depth model's relative inverse depth is
 * calibrated against the floor plane (d ≈ a/Z + b on floor pixels) so the proxies sit in the same scale.
 */
async function sceneDepth(img: Buffer, g: RoomGeometry, proxies: { poly: [number, number][]; Z: number }[]): Promise<Buffer> {
  const { W, H } = g;
  const d = await depthMap(img, W, H);
  if (!d) return sharp({ create: { width: W, height: H, channels: 3, background: { r: 128, g: 128, b: 128 } } }).png().toBuffer();
  // Least squares d = a·(1/Z) + b on floor pixels.
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let y = Math.ceil(g.floorY + 4); y < H; y += 6) for (let x = 0; x < W; x += 12) {
    if (!g.floorMask[y * W + x]) continue;
    const Z = imageToFloor(g, x, y).Z;
    if (!(Z > 0)) continue;
    const u = 1 / Z, v = d[y * W + x]!;
    n++; sx += u; sy += v; sxx += u * u; sxy += u * v;
  }
  const a = n > 20 ? (n * sxy - sx * sy) / Math.max(1e-12, n * sxx - sx * sx) : 0;
  const b = n > 20 ? (sy - a * sx) / n : 0;
  const gray = Buffer.alloc(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = Math.max(0, Math.min(255, Math.round(d[i]! * 255)));
  let out = sharp(gray, { raw: { width: W, height: H, channels: 1 } });
  if (proxies.length && a > 0) {
    // Far → near so nearer faces win.
    const faces = [...proxies].sort((p, q) => q.Z - p.Z).map((p) => {
      const v = Math.max(0, Math.min(255, Math.round((a / p.Z + b) * 255)));
      return `<polygon points="${p.poly.map((q) => q.map((x) => x.toFixed(1)).join(",")).join(" ")}" fill="rgb(${v},${v},${v})"/>`;
    });
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${faces.join("")}</svg>`);
    out = sharp(await out.png().toBuffer()).composite([{ input: svg, left: 0, top: 0 }]);
  }
  return out.toColourspace("srgb").png().toBuffer();
}

/** Proxy faces of a sofa: seat block, back rest, arms (each a box hull at its own depth). */
function sofaProxies(g: RoomGeometry, s: IllustrativeItem) {
  const back = 22, arm = 18;
  const parts = [
    { X: s.X, Z: s.Z + s.d / 2 - back / 2, w: s.w, d: back, h0: 0, h1: s.h }, // back rest
    { X: s.X - s.w / 2 + arm / 2, Z: s.Z, w: arm, d: s.d, h0: 0, h1: 62 }, // arms
    { X: s.X + s.w / 2 - arm / 2, Z: s.Z, w: arm, d: s.d, h0: 0, h1: 62 },
    { X: s.X, Z: s.Z - back / 2, w: s.w - 2 * arm, d: s.d - back, h0: 0, h1: 44 }, // seat
  ];
  return parts.map((p) => ({ poly: boxHull(g, p, p.h0, p.h1), Z: p.Z - p.d / 2 }));
}

export type SceneValidation = {
  identity: { key: string; index: number; structure: number; colourShift: number; ok: boolean; corrected: boolean }[];
  visible: { key: string; name: string; placed: number; detected: number }[];
  extraObjects: number;
  roomChangedPct: number; // % of architecture pixels changed outside the edit masks
  halo: number; // share of near-white pixels in a ring around products (artifact indicator)
  grounded: { key: string; index: number; ok: boolean }[];
  warnings: string[];
};

export type SceneResult = {
  image: Buffer;
  preliminary: Buffer;
  stages: Record<string, Buffer>; // intermediate outputs (masks, depth, passes)
  illustrative: IllustrativeItem[];
  validation: SceneValidation;
  seconds: Record<string, number>;
  model: string;
};

const ROLE_WORD: Record<string, string> = {
  seating: "chair", coffee_table: "table", side_table: "table", dining_table: "table", console: "table", counter: "counter",
  floor_lamp: "lamp", table_lamp: "lamp", pendant_light: "lamp", lighting: "lamp", wall_light: "lamp", planter: "plant pot", fountain: "fountain",
  wall_art: "wall art", mirror: "mirror", decor: "vase", sink: "sink", fireplace: "fireplace",
};

export async function renderScene(o: {
  room: Buffer;
  g: RoomGeometry;
  plan: PlacementPlan;
  cutouts: Map<string, Buffer>;
  mode: InteriorMode;
  illustrative: IllustrativeItem[];
  style: string;
  seed?: number;
  onProgress?: (pct: number, msg: string) => Promise<void> | void;
}): Promise<SceneResult> {
  const { g, plan } = o;
  const { W, H } = g;
  const ws = workingSize(W, H);
  const seconds: Record<string, number> = {};
  const stages: Record<string, Buffer> = {};
  const room = await sharp(o.room).rotate().resize(W, H, { fit: "cover" }).jpeg({ quality: 94 }).toBuffer();
  const sofa = o.illustrative.find((x) => x.kind === "sofa") ?? null;
  const rug = o.illustrative.find((x) => x.kind === "rug") ?? null;
  // Pieces hidden behind the sofa are drawn before it is generated (true occlusion).
  const behindSofa = (inst: Instance) => !!sofa && (inst.mount === "wall" || (inst.mount !== "ceiling" && inst.Z > sofa.Z - sofa.d / 2 + 5));

  // ---- C1: far catalog pieces ----
  let base: Buffer<ArrayBufferLike> = room;
  const far = sofa ? await renderPlan(room, g, plan, o.cutouts, { only: behindSofa }) : null;
  if (far) base = far.image;

  // ---- C2: illustrative furniture (complete-interior mode) ----
  let illMask: Buffer<ArrayBufferLike> | null = null;
  let model = "";
  if (o.illustrative.length) {
    await o.onProgress?.(91, "Designing the full interior (illustrative sofa / rug)");
    const polys: [number, number][][] = [];
    const proxies: { poly: [number, number][]; Z: number }[] = [];
    if (rug) polys.push(floorQuad(g, rug.footprint));
    if (sofa) {
      const parts = sofaProxies(g, sofa);
      proxies.push(...parts);
      polys.push(boxHull(g, sofa, 0, sofa.h));
    }
    const hard = await maskFrom(polySvg(W, H, polys), W, H, 3);
    illMask = await blurMask(hard, W, H, 2.5);
    const depth = await sceneDepth(base, g, proxies);
    stages["illustrative-depth"] = depth;
    stages["illustrative-mask"] = await fromRaw({ data: hard, W, H, c: 1 }).png().toBuffer();
    const what = [sofa ? "a modern upholstered fabric sofa in warm beige with soft cushions, facing the camera" : "", rug ? "a large textured woven area rug on the floor" : ""].filter(Boolean).join(", ");
    const t = Date.now();
    const res = await engineInpaint({
      image: await sharp(base).resize(ws.width, ws.height).png().toBuffer(),
      mask: await fromRaw({ data: hard, W, H, c: 1 }).resize(ws.width, ws.height).png().toBuffer(),
      depth: await sharp(depth).resize(ws.width, ws.height).png().toBuffer(),
      prompt: `photo of a ${o.style} living room interior, ${what}, realistic materials, soft natural daylight, realistic soft shadows, high quality architectural photography`,
      negativePrompt: "table, chair, lamp, plant, vase, extra furniture, people, text, watermark, blurry, distorted, cartoon, deformed",
      width: ws.width, height: ws.height, strength: 1, depthScale: 1.0, edgeScale: 0.35, edgesOutsideMaskOnly: true, steps: 8, guidance: 1.8, seed: o.seed ?? 7,
    });
    seconds.illustrative = res.seconds;
    model = res.model;
    stages["illustrative-pass"] = res.image;
    const gen = await toRaw(res.image, W, H);
    const cur = await toRaw(base, W, H);
    for (let i = 0; i < W * H; i++) {
      const m = illMask[i]! / 255;
      if (m <= 0) continue;
      for (let c = 0; c < 3; c++) cur.data[i * 3 + c] = Math.round(cur.data[i * 3 + c]! * (1 - m) + gen.data[i * 3 + c]! * m);
    }
    base = await fromRaw(cur).jpeg({ quality: 94 }).toBuffer();
  }

  // ---- C3: remaining catalog pieces → preliminary render ----
  const near = await renderPlan(base, g, plan, o.cutouts, { only: (i) => !behindSofa(i) });
  const preliminary = near.image;
  const allLayers = [...(far?.instances ?? []), ...near.instances];
  const alpha = await alphaOf(allLayers.map((x) => x.layer), W, H);

  // ---- D: masked generative refinement around products ----
  await o.onProgress?.(94, "Refining light, contact shadows and edges (local AI)");
  const contact: [number, number][][] = [];
  for (const it of plan.items) for (const inst of it.instances) {
    if (inst.mount === "floor") {
      const p = footprintPolygon(g, inst);
      if (p) contact.push(p);
    } else if (inst.mount === "surface") {
      const r = inst.rect;
      contact.push([[r.x, inst.baseY - 4], [r.x + r.w, inst.baseY - 4], [r.x + r.w, inst.baseY + 6], [r.x, inst.baseY + 6]]);
    }
  }
  // The generator redraws a ring around each product and its contact zone; the product itself stays in the
  // image as known content (outside the mask), so the new edges and shadows are consistent with the real piece.
  const solid = await shrinkMask(alpha, W, H, 1.2);
  const band = await growMask(alpha, W, H, 7);
  const contactMask = await maskFrom(polySvg(W, H, contact), W, H, 5);
  let edit: Buffer<ArrayBufferLike> = maxMask(band, contactMask);
  for (let i = 0; i < W * H; i++) if (solid[i]! > 0) edit[i] = 0;
  if (illMask) {
    // Seams of the illustrative furniture get refined together with the products.
    const ring = await growMask(illMask, W, H, 4);
    const inner = await shrinkMask(illMask, W, H, 4);
    const seam = Buffer.alloc(W * H);
    for (let i = 0; i < W * H; i++) seam[i] = ring[i]! > 0 && inner[i]! === 0 ? 255 : 0;
    edit = maxMask(edit, seam);
  }
  const editSoft = await blurMask(edit, W, H, 3);
  stages["refine-mask"] = await fromRaw({ data: edit, W, H, c: 1 }).png().toBuffer();
  const depth2 = await sceneDepth(preliminary, g, []);
  stages["scene-depth"] = depth2;
  const t2 = Date.now();
  const refined = await engineInpaint({
    image: await sharp(preliminary).resize(ws.width, ws.height).png().toBuffer(),
    mask: await fromRaw({ data: edit, W, H, c: 1 }).resize(ws.width, ws.height).png().toBuffer(),
    depth: await sharp(depth2).resize(ws.width, ws.height).png().toBuffer(),
    prompt: `photo of a ${o.style} interior, furniture standing naturally on the floor with realistic soft contact shadows and ambient occlusion, consistent natural daylight, realistic materials, high quality architectural photography`,
    negativePrompt: "floating objects, white outline, halo, sticker, cutout edges, extra furniture, people, text, watermark, blurry, distorted",
    width: ws.width, height: ws.height, strength: 0.5, depthScale: 0.6, edgeScale: 0.9, edgesOutsideMaskOnly: false, steps: 8, guidance: 1.5, seed: (o.seed ?? 7) + 1,
  });
  seconds.refine = refined.seconds;
  model ||= refined.model;
  stages["refine-pass"] = refined.image;
  void t2;

  // ---- D2: compose — room exact, bands/contacts refined, product interiors relit (shading transfer) ----
  const C = await toRaw(preliminary, W, H);
  const R = await toRaw(await sharp(refined.image).resize(W, H, { kernel: "lanczos3" }).png().toBuffer(), W, H);
  const lum = (r: Raw) => {
    const o2 = Buffer.alloc(r.W * r.H);
    for (let i = 0; i < r.W * r.H; i++) o2[i] = Math.round(0.299 * r.data[i * 3]! + 0.587 * r.data[i * 3 + 1]! + 0.114 * r.data[i * 3 + 2]!);
    return o2;
  };
  // Shading transfer uses only the low-frequency light of the refined scene (σ 16 px), never its texture.
  const LC = await blurMask(lum(C), W, H, 16);
  const LR = await blurMask(lum(R), W, H, 16);
  const interior = alpha; // the merchant's pixels, relit
  const F = Buffer.alloc(W * H * 3);
  const shade = (i: number) => Math.min(1.45, Math.max(0.65, (LR[i]! + 2) / (LC[i]! + 2)));
  const compose = (keepPure: Set<number> | null) => {
    for (let i = 0; i < W * H; i++) {
      const m = editSoft[i]! / 255, p = interior[i]! / 255;
      const k = shade(i);
      for (let c = 0; c < 3; c++) {
        const cv = C.data[i * 3 + c]!, rv = R.data[i * 3 + c]!;
        const relit = Math.min(255, cv * k);
        const inside = keepPure?.has(i) ? relit : 0.92 * relit + 0.08 * rv;
        const v = p * inside + (1 - p) * rv;
        F[i * 3 + c] = Math.round(m * v + (1 - m) * cv);
      }
    }
  };
  compose(null);

  // ---- V: validation (+ one bounded, deterministic correction) ----
  await o.onProgress?.(97, "Checking the result (identity, count, artifacts)");
  const identity: SceneValidation["identity"] = [];
  const pure = new Set<number>();
  for (const x of allLayers) {
    const a = await alphaOf([x.layer], W, H);
    const s = similarity(C.data, F, a, W, H);
    const ok = s.structure >= 0.8 && s.colourShift < 22;
    if (!ok) for (let i = 0; i < W * H; i++) if (a[i]! > 128) pure.add(i);
    identity.push({ key: x.key, index: x.index, structure: s.structure, colourShift: s.colourShift, ok, corrected: !ok });
  }
  if (pure.size) compose(pure);
  const image = await fromRaw({ data: F, W, H, c: 3 }).jpeg({ quality: 93 }).toBuffer();

  // Room preservation outside everything we were allowed to change.
  const Rm = await toRaw(room, W, H);
  const allowed = maxMask(maxMask(await growMask(edit, W, H, 4), await growMask(alpha, W, H, 3)), illMask ? await growMask(illMask, W, H, 3) : Buffer.alloc(W * H));
  let changed = 0, total = 0;
  for (let i = 0; i < W * H; i++) {
    if (allowed[i]! > 0) continue;
    total++;
    if (Math.abs(F[i * 3]! - Rm.data[i * 3]!) + Math.abs(F[i * 3 + 1]! - Rm.data[i * 3 + 1]!) + Math.abs(F[i * 3 + 2]! - Rm.data[i * 3 + 2]!) > 24) changed++;
  }
  // Halo: near-white pixels in a 3-px ring outside the products (in the final vs in the empty room).
  const ring = await growMask(alpha, W, H, 2);
  let white = 0, whiteRoom = 0, ringN = 0;
  for (let i = 0; i < W * H; i++) if (ring[i]! > 0 && alpha[i]! < 30) {
    ringN++;
    if (Math.min(F[i * 3]!, F[i * 3 + 1]!, F[i * 3 + 2]!) > 238) white++;
    if (Math.min(Rm.data[i * 3]!, Rm.data[i * 3 + 1]!, Rm.data[i * 3 + 2]!) > 238) whiteRoom++;
  }
  const halo = ringN ? Math.max(0, (white - whiteRoom) / ringN) : 0;
  // Contact: the floor right under each floor piece must be darker than the floor beside it.
  const grounded: SceneValidation["grounded"] = [];
  const L = (x: number, y: number) => {
    const i = (Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x)))) * 3;
    return 0.299 * F[i]! + 0.587 * F[i + 1]! + 0.114 * F[i + 2]!;
  };
  for (const it of plan.items) for (const inst of it.instances) if (inst.mount === "floor") {
    const r = inst.rect, y = inst.baseY + 2;
    let under = 0, side = 0, n = 0;
    for (let t = 0.3; t <= 0.7; t += 0.1) {
      under += L(r.x + r.w * t, y);
      side += (L(r.x - r.w * 0.35, y) + L(r.x + r.w * 1.35, y)) / 2;
      n++;
    }
    grounded.push({ key: it.key, index: inst.index, ok: under / n < (side / n) * 0.97 });
  }
  // Local vision check: every placed piece still detectable where it was placed; nothing extra added.
  const visible: SceneValidation["visible"] = [];
  let extraObjects = 0;
  try {
    const words = [...new Set(plan.items.map((i) => ROLE_WORD[i.role] ?? "object"))];
    const dets = await detect(image, words.map((w) => `a ${w}`), 0.22);
    const used = new Set<number>();
    for (const it of plan.items) {
      let found = 0;
      for (const inst of it.instances) {
        const r = inst.rect, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
        const k = dets.findIndex((d, j) => !used.has(j) && d.label.includes(ROLE_WORD[it.role] ?? "object") && cx > d.box.xmin && cx < d.box.xmax && cy > d.box.ymin && cy < d.box.ymax);
        if (k >= 0) {
          used.add(k);
          found++;
        }
      }
      visible.push({ key: it.key, name: it.name, placed: it.instances.length, detected: found });
    }
    // Detections far from every product and every illustrative item = something the generator invented.
    const inIll = (x: number, y: number) => !!illMask && illMask[Math.min(H - 1, Math.round(y)) * W + Math.min(W - 1, Math.round(x))]! > 0;
    for (const [j, d] of dets.entries()) {
      if (used.has(j)) continue;
      const cx = (d.box.xmin + d.box.xmax) / 2, cy = (d.box.ymin + d.box.ymax) / 2;
      if (alpha[Math.min(H - 1, Math.round(cy)) * W + Math.min(W - 1, Math.round(cx))]! > 0 || inIll(cx, cy)) continue;
      if (edit[Math.min(H - 1, Math.round(cy)) * W + Math.min(W - 1, Math.round(cx))]! > 0) extraObjects++;
    }
  } catch {
    /* the detector is optional for validation */
  }
  const warnings: string[] = [];
  const corrected = identity.filter((x) => x.corrected).length;
  if (corrected) warnings.push(`${corrected} piece(s) changed too much in the AI refinement — their original photo pixels were kept (relit only).`);
  for (const v of visible) if (v.detected < v.placed) warnings.push(`${v.name}: ${v.placed} placed, ${v.detected} clearly recognisable in the final image (small or partly hidden pieces are hard to detect).`);
  if (extraObjects) warnings.push(`The refinement may have added ${extraObjects} object(s) that are not in the design.`);
  if (halo > 0.08) warnings.push(`Light edges remain around some products (${Math.round(halo * 100)}% of the outline).`);
  const roomChangedPct = total ? (changed / total) * 100 : 0;
  return { image, preliminary, stages, illustrative: o.illustrative, validation: { identity, visible, extraObjects, roomChangedPct: Number(roomChangedPct.toFixed(2)), halo: Number(halo.toFixed(3)), grounded, warnings }, seconds, model };
}

/** Structure (gradient correlation) and mean colour shift between two images inside a mask. */
export function similarity(A: Buffer, B: Buffer, mask: Buffer, W: number, H: number): { structure: number; colourShift: number } {
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, dc = 0;
  const g = (X: Buffer, i: number) => 0.299 * X[i * 3]! + 0.587 * X[i * 3 + 1]! + 0.114 * X[i * 3 + 2]!;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (mask[i]! < 200) continue;
    const ga = Math.abs(g(A, i + 1) - g(A, i - 1)) + Math.abs(g(A, i + W) - g(A, i - W));
    const gb = Math.abs(g(B, i + 1) - g(B, i - 1)) + Math.abs(g(B, i + W) - g(B, i - W));
    n++; sa += ga; sb += gb; saa += ga * ga; sbb += gb * gb; sab += ga * gb;
    dc += (Math.abs(A[i * 3]! - B[i * 3]!) + Math.abs(A[i * 3 + 1]! - B[i * 3 + 1]!) + Math.abs(A[i * 3 + 2]! - B[i * 3 + 2]!)) / 3;
  }
  if (n < 30) return { structure: 1, colourShift: 0 };
  const cov = sab / n - (sa / n) * (sb / n);
  const va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
  return { structure: Number((cov / Math.sqrt(Math.max(1e-9, va * vb))).toFixed(3)), colourShift: Number((dc / n).toFixed(1)) };
}

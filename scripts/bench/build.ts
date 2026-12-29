/**
 * Benchmark cases for the AI photo: fixed rooms × fixed SFD product sets → the exact inputs the app would send
 * (room, placement plan in cm, guide picture, product references, prompt). Measures under the conditions of a normal
 * user: no optional local vision models (LOCAL_AI_MODELS_DIR points to an empty folder).
 *
 *   pnpm db:start            (once, in another window)
 *   pnpm exec tsx scripts/bench/build.ts --out storage/bench/run1 [--rooms A,C] [--sets P1,P5] [--rooms-dir folder] [--pairs G:J1,H:J2]
 */
process.env.LOCAL_AI_MODELS_DIR ??= "/nonexistent-bench-models";
import "@/config/load-env";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { q, q1 } from "@/server/db";
import { dimsFor } from "@/server/ai/product-assets";
import { getProductRef, refOnWhite } from "@/server/ai/product-refs";
import { analyzeRoom } from "@/server/ai/room-geometry";
import { planPlacement, type PlanInput } from "@/server/ai/placement";
import { debugOverlay, prepareCutout, renderPlan } from "@/server/ai/plan-render";
import { colourWord } from "@/server/ai/colour-words";
import { buildGuidedPrompt, photoPriority } from "@/server/ai/guided-render";
import { buildReferencePrompt, promptLayout } from "@/server/ai/reference-render";
import { assetVariant, productSemantics } from "@/server/catalog/product-semantics";

const arg = (k: string, d = "") => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
/** name | variant label fragment | quantity */
export const SETS: Record<string, [string, string, number][]> = {
  P1: [["Nero Side Table", "", 1]],
  P3: [["Caldera Coffee Table", "", 1], ["Nero Side Table", "", 1], ["Torché Lamp", "", 1]],
  P5: [["Caldera Coffee Table", "", 1], ["Nero Side Table", "", 1], ["Torché Lamp", "", 1], ["Seashell Pendant", "", 1], ["Conno Planter Pot", "", 1]],
  /** a room that is already furnished */
  F3: [["Nero Side Table", "", 1], ["Conno Planter Pot", "", 1], ["Seashell Pendant", "", 1]],
  /** products added to the reference pack by hand-picked photos (2026-12-29) */
  N1: [["Positano Coffe Table", "", 1], ["Kora Side Table", "", 1], ["Montara Floor Lamp", "", 1], ["Halo Pendant Light", "", 1], ["Capri Botanical Pot", "", 1], ["Perluna Wall Light", "", 1]],
  N2: [["Atlas Coffee Table", "", 1], ["Tabia Side Table", "", 1], ["Soluna Lamp", "", 1], ["Luna Pendant", "", 1], ["Axel Planter Pot", "", 2], ["Tuscan Wall Mirror", "", 1], ["Cube Chair", "", 1]],
  N3: [["Positano Coffe Table", "", 1], ["Strata Side Table", "", 1], ["Textura Lamp", "", 1], ["Brisa Wall Light", "", 2], ["Fresco Planter Pot", "", 1], ["Arc fountain", "", 1]],
  /** hold-out: offered products no rule or limit was ever tried on; per category the first ones with a catalog width in the order of sha256("holdout-1" + name) */
  H1: [["Greco Side Table", "", 1], ["Nova Modern Lamp", "", 1], ["Arvo Pendant", "", 1], ["Sultan Planter Pot", "", 1], ["Shella Wall Light", "", 1], ["Swirla fountain", "", 1]],
  H2: [["Kheos Side Table", "", 1], ["Torvia Table Lamp", "", 1], ["Metro Minimal Pendant", "", 1], ["Formix Planter Pot", "", 2], ["Sandora Wall Light", "", 1], ["Petra Artisan Basin", "", 1]],
  /** second hold-out (salt "holdout-2", see draw.ts): 30 products that were in no test before, one set per new room; written down before the first picture was made */
  J1: [["Axis Side Table", "", 1], ["Stoneza Lamp", "", 1], ["Tawlaa Pendant", "", 1], ["Toora Planter Pot", "", 1], ["Cactra Wall Light", "", 1]],
  J2: [["Helia Side Table", "", 1], ["Rustica Lamp", "", 1], ["Umbra Pendant", "", 1], ["Verona Olive Planter", "", 2], ["Terracotta Whisper", "Tableau", 1]],
  J3: [["Canara fountain", "", 1], ["Nordic Grain Pendant (1 Piece)", "", 1], ["Noura Planter Pot", "", 1], ["Coralia Wall Light", "", 1], ["Bar Stool (1 Piece)", "", 1]],
  J4: [["Calma fountain", "", 1], ["Anthill Pendant", "", 1], ["Riviera Lemon Pot", "", 1], ["Terrazo Wall Light", "", 1], ["Cavo bathroom set", "Mirror Only", 1]],
  J5: [["Cascaro Sink", "", 1], ["Terrava Sink", "Mirror Only", 1], ["Hedra Pendant", "", 1], ["Lirra Planter Pot", "", 1], ["Arvela Wall Light", "", 1]],
  J6: [["Wildflower Sink", "", 1], ["Basino bathroom set", "Mirror Only", 1], ["Trio Pendant", "", 1], ["Torche’ Planter Pot", "", 1], ["Stellara Wall Light", "", 1]],
  P5Q: [["Caldera Coffee Table", "", 1], ["Nero Side Table", "", 2], ["Orvix Planter Pot", "", 2], ["Weavora Pendant light", "", 1]],
  P8: [["Caldera Coffee Table", "", 1], ["Nero Side Table", "", 1], ["Tiba Side Table", "", 1], ["Torché Lamp", "", 1], ["Seashell Pendant", "", 1], ["Conno Planter Pot", "", 1], ["Hummingbird Planter Pot", "", 1], ["Arvella Mirror", "", 1]],
};
const out = resolve(arg("out", "storage/bench/run1"));
const roomsDir = arg("rooms-dir", "storage/bench/rooms");
const rooms = readdirSync(roomsDir).filter((f) => /\.jpg$/.test(f)).filter((f) => !arg("rooms") || arg("rooms").split(",").some((r) => f.startsWith(r)));
const sets = Object.keys(SETS).filter((s) => !arg("sets") || arg("sets").split(",").includes(s));
mkdirSync(out, { recursive: true });
for (const rf of rooms) {
  const raw = await sharp(readFileSync(join(roomsDir, rf))).rotate().jpeg({ quality: 95 }).toBuffer();
  const m = await sharp(raw).metadata();
  const s = 1024 / Math.max(m.width!, m.height!);
  const r16 = (x: number) => Math.max(512, Math.round((x * s) / 16) * 16);
  const size = { width: r16(m.width!), height: r16(m.height!) };
  const g = await analyzeRoom(raw, size, { detectObjects: false });
  console.log(`${rf}: ${size.width}x${size.height} floorY ${Math.round(g.floorY)} horizon ${Math.round(g.horizonY)} cam ${Math.round(g.cameraHeightCm)}cm (${g.cameraSource}) wallZ ${Math.round(g.wallZ)} nearZ ${Math.round(g.nearZ)} width ${Math.round(g.backWallWidthCm)} conf ${g.confidence} ${g.method}`);
  for (const sn of sets) {
    if (arg("pairs") && !arg("pairs").split(",").includes(`${rf[0]}:${sn}`)) continue;
    const id = `${rf[0]}-${sn}`;
    const dir = join(out, id);
    mkdirSync(dir, { recursive: true });
    const inputs: PlanInput[] = [];
    const cuts = new Map<string, Buffer>(), colours = new Map<string, string | null>();
    const products: Record<string, unknown>[] = [];
    for (const [name, frag, quantity] of SETS[sn]!) {
      const p = await q1<{ id: string; design_role: string; width_cm: number; height_cm: number; depth_cm: number; colors: string[]; materials: string[] }>("select id, design_role, width_cm::float, height_cm::float, depth_cm::float, colors, materials from products where name_en=$1 limit 1", [name]);
      if (!p) throw new Error(`${name} not in the catalog`);
      const v = await q1<{ label: string | null }>("select label from product_variants where product_id=$1 and ($2='' or label ilike '%'||$2||'%') order by position nulls last limit 1", [p.id, frag]).catch(() => q1<{ label: string | null }>("select label from product_variants where product_id=$1 limit 1", [p.id]));
      const sem = productSemantics({ name, categoryRole: p.design_role, variantLabel: v?.label });
      const urls = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [p.id])).map((r) => r.url);
      const av = assetVariant(sem, name);
      const ref = await getProductRef({ productId: p.id, name, role: sem.role, variantKey: av.variantKey, variantLabel: v?.label, urls, isSet: av.isSet });
      if (!ref) throw new Error(`${name}: no clean reference`);
      const prep = await prepareCutout(sem.role, ref.png);
      const dims = dimsFor(sem.role, v?.label ?? null, p);
      const key = name.toLowerCase().replace(/[^a-z]+/g, "-");
      cuts.set(key, prep.png);
      colours.set(key, await colourWord(prep.png));
      inputs.push({ key, productId: p.id, name, role: sem.role, quantity, dims, asset: { aspect: prep.height / prep.width, widthPx: prep.width, heightPx: prep.height, classification: "isolated", status: "ready", confidence: 0.9 } });
      writeFileSync(join(dir, `ref-${key}.jpg`), await refOnWhite(ref, 640));
      writeFileSync(join(dir, `cut-${key}.png`), prep.png);
      products.push({ key, name, role: sem.role, mount: sem.mount, variant: v?.label, quantity, dims, colors: p.colors, materials: p.materials, photo: urls[0] });
    }
    const plan = planPlacement(g, inputs);
    const guide = await renderPlan(raw, g, plan, cuts, {});
    writeFileSync(join(dir, "room.jpg"), await sharp(raw).resize(size.width, size.height, { fit: "fill" }).jpeg({ quality: 95 }).toBuffer());
    writeFileSync(join(dir, "guide.jpg"), guide.image);
    writeFileSync(join(dir, "debug.jpg"), await debugOverlay(guide.image, g, plan));
    // The previous method (until 2026-12-29), for comparison: empty room + at most five product photos + a sentence.
    const five = plan.items.filter((i) => i.quantityPlaced).slice(0, 5);
    const where = promptLayout(five.map((i) => ({ key: i.key, role: i.role, mount: i.instances[0]!.mount })), 0);
    const m0 = { refs: five.map((i) => i.key), prompt: buildReferencePrompt(five.map((i) => { const p = products.find((x) => x.key === i.key) as { colors: string[] | null; materials: string[] | null }; return { key: i.key, name: i.name, role: i.role, quantity: i.quantityPlaced, dims: inputs.find((x) => x.key === i.key)!.dims, look: [...(p.colors ?? []), ...(p.materials ?? [])].slice(0, 3).join(", "), where: where.get(i.key)!, photoUrl: "" }; }), { roomType: "living_room", keepExisting: false }) };
    // The method of the app now: its own prompt, with the layout guide and every product photo.
    const shown = plan.items.filter((i) => i.quantityPlaced).sort((x, y) => photoPriority(x.role) - photoPriority(y.role));
    const g1 = { refs: shown.map((i) => i.key), prompt: buildGuidedPrompt({ width: size.width, references: shown.map((i) => i.key), products: shown.map((i) => ({ key: i.key, name: i.name, role: i.role, quantity: i.quantityPlaced, reference: Buffer.alloc(0), drawn: true, colour: colours.get(i.key) })), instances: shown.flatMap((i) => i.instances.map((x) => ({ key: i.key, index: x.index, name: i.name, role: i.role, rect: x.rect, layer: null }))) }) };
    writeFileSync(join(dir, "case.json"), JSON.stringify({ id, room: rf, set: sn, size, m0, g1, products, plan: plan.items.map((i) => ({ key: i.key, role: i.role, requested: i.quantityRequested, placed: i.quantityPlaced, instances: i.instances.map((x) => ({ rect: x.rect, mount: x.mount, zone: x.zone, X: x.X, Z: x.Z, penalty: x.penalty, orientation: x.orientation })) })) }, null, 1));
    console.log(`  ${id}: ${plan.items.map((i) => `${i.name} ${i.quantityPlaced}/${i.quantityRequested}${i.instances.some((x) => x.penalty >= 40) ? "!" : ""}`).join(", ")}`);
  }
}
process.exit(0);

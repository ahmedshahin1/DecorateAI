/**
 * Evaluates the product-placement pipeline on REAL Shaheen Farouk Designs products (from the local catalog).
 *
 *   pnpm eval:placement --room path/to/room.jpg [--out dir] [--scenario living|dining|all]
 *                       [--refine] [--mode catalog_only|complete_interior]
 *
 * --refine also runs the refined scene renderer (local engine, pnpm ai:local) and writes the BEFORE (old
 * composite) and AFTER (refined) images plus every intermediate: product photos/masks, room depth + floor
 * segmentation, proxy depth, masks, generative passes, validation.
 *
 * For each scenario: preprocesses product photos (product_assets), analyses the room, plans the layout,
 * validates it and renders the composite + debug overlay. Writes render-*.jpg, debug-*.jpg and report.json
 * to --out (default .data/eval-placement) and prints a per-product table (requested vs placed, size used,
 * size source, asset classification, confidence).
 */
import "@/config/load-env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { q, q1 } from "@/server/db";
import { dimsFor, getProductAsset } from "@/server/ai/product-assets";
import { analyzeRoom } from "@/server/ai/room-geometry";
import { planPlacement, validatePlan, type PlanInput } from "@/server/ai/placement";
import { prepareCutout, renderPlan } from "@/server/ai/plan-render";
import { depthMap } from "@/server/ai/room-geometry";
import { planIllustrative, renderScene, type InteriorMode } from "@/server/ai/scene-render";
import { engineStatus } from "@/server/ai/local-engine";
import { assetVariant, fitsRoom, productSemantics } from "@/server/catalog/product-semantics";

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const roomPath = arg("room");
if (!roomPath) {
  console.error("usage: pnpm eval:placement --room room.jpg [--out dir] [--scenario living|dining|all]");
  process.exit(2);
}
const outDir = resolve(arg("out", ".data/eval-placement")!);
mkdirSync(outDir, { recursive: true });

// name (exact, real catalog product), variant label fragment (null = product dims), quantity
const SCENARIOS: Record<string, [string, string | null, number][]> = {
  living: [
    ["Tawla Coffee Table", null, 1],
    ["Seashell Pendant", null, 1], // single photo whose cut-out is broken → must be excluded, not placed
    ["Luna Dome Black Pendant (1 Piece)", null, 1],
    ["Oliva Limestone Set", "1 Wall Sconce", 2],
    ["Columnar Tables", "D 30cm H 55cm", 2],
    ["Torché Lamp", "H 110cm", 1],
    ["Geometra Planter Pots", "W 50cm L 50cm H 75cm", 2],
    ["Side chair", "D 50cm H 50cm", 2],
    ["Zantara Wall Art", null, 2],
    ["Textura Lamp", null, 1],
  ],
  dining: [
    ["Terra Dinning Table", null, 1],
    ["Side chair", "D 50cm H 50cm", 4],
    ["Nordic Grain Pendant (1 Piece)", null, 3],
    ["Dune Table Set", "W 80cm H 30cm", 1],
    ["Terra Side Table", "D 50cm H 70cm", 1],
  ],
};

const which = arg("scenario", "all")!;
const refine = process.argv.includes("--refine");
const mode = (arg("mode", "complete_interior") as InteriorMode);
const ROOM_TYPE: Record<string, string> = { living: "living_room", dining: "dining_room" };
const room = readFileSync(roomPath);
const meta = await sharp(room).metadata();
const scale = Math.min(1, 1024 / Math.max(meta.width!, meta.height!));
const size = { width: Math.round((meta.width! * scale) / 8) * 8, height: Math.round((meta.height! * scale) / 8) * 8 };
const t0 = Date.now();
const geometry = await analyzeRoom(room, size);
console.log(`room: floor line ${geometry.floorY}px, horizon ${Math.round(geometry.horizonY)}px, camera ${Math.round(geometry.cameraHeightCm)} cm (${geometry.cameraSource}), wall ${Math.round(geometry.wallZ)} cm away, width ≈${geometry.backWallWidthCm} cm, confidence ${geometry.confidence} (${Date.now() - t0} ms)`);
console.log(`       ${geometry.method}; objects: ${geometry.obstacles.map((o) => o.label).join(", ") || "none"}`);

const report: Record<string, unknown> = { room: roomPath, geometry: { ...geometry, floorMask: undefined, floorRows: undefined } };
if (refine) {
  // Room understanding outputs: depth (near = white) and floor segmentation.
  const d = await depthMap(await sharp(room).resize(size.width, size.height).jpeg().toBuffer(), geometry.W, geometry.H);
  if (d) writeFileSync(join(outDir, "room-depth.png"), await sharp(Buffer.from(Array.from(d, (v) => Math.round(v * 255))), { raw: { width: geometry.W, height: geometry.H, channels: 1 } }).png().toBuffer());
  writeFileSync(join(outDir, "room-floor-mask.png"), await sharp(Buffer.from(Array.from(geometry.floorMask, (v) => (v ? 255 : 0))), { raw: { width: geometry.W, height: geometry.H, channels: 1 } }).png().toBuffer());
}
for (const [name, lines] of Object.entries(SCENARIOS).filter(([n]) => which === "all" || which === n)) {
  console.log(`\n=== scenario: ${name} ===`);
  const inputs: PlanInput[] = [];
  const cutouts = new Map<string, Buffer>();
  for (const [productName, variantFrag, quantity] of lines) {
    const p = await q1<{ id: string; design_role: string | null; width_cm: number | null; height_cm: number | null; depth_cm: number | null }>(
      "select id, design_role, width_cm::float, height_cm::float, depth_cm::float from products where name_en=$1 and is_demo=false limit 1",
      [productName],
    );
    if (!p) {
      console.log(`  ! ${productName}: not in the local catalog — skipped`);
      continue;
    }
    // Same source as a real design item: the chosen variant's size label (first variant when none is named).
    const variant = await q1<{ label: string }>("select label from product_variants where product_id=$1 and label ilike $2 order by position limit 1", [p.id, `%${variantFrag ?? ""}%`]);
    // Product understanding first: function, mount and room fit from category + name + variant.
    const sem = productSemantics({ name: productName, categoryRole: p.design_role, variantLabel: variant?.label ?? null });
    for (const c of sem.conflicts) console.log(`  ~ ${productName}: ${c}`);
    const fit = fitsRoom(sem, ROOM_TYPE[name]);
    if (!fit.ok) {
      console.log(`  ! ${productName}: ${fit.reason} — not placed`);
      continue;
    }
    const role = sem.role;
    const dims = dimsFor(role, variant?.label ?? null, p);
    const urls = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [p.id])).map((r) => r.url);
    const t = Date.now();
    const res = await getProductAsset({ productId: p.id, role, name: productName, urls, dims, ...assetVariant(sem, productName), log: (m) => console.log("   ", m) });
    if (!res.best || !res.png) {
      console.log(`  ! ${productName}: no usable product photo — not placed (${res.all.map((a) => `${a.classification}/${a.status}/${a.qualityStatus ?? "unchecked"}`).join(", ")})`);
      continue;
    }
    const key = `${name}:${productName}`;
    const prep = await prepareCutout(role, res.png);
    if (refine) writeFileSync(join(outDir, `asset-${productName.replace(/[^a-z0-9]+/gi, "_")}.png`), prep.png);
    cutouts.set(key, prep.png);
    inputs.push({
      key,
      productId: p.id,
      name: productName,
      role,
      quantity,
      dims,
      asset: { aspect: prep.height / prep.width, widthPx: prep.width, heightPx: prep.height, classification: res.best.classification, status: res.best.status, confidence: res.best.confidence },
    });
    console.log(`  ${productName}: ${res.best.classification}/${res.best.status} conf ${res.best.confidence} (${Date.now() - t} ms)`);
  }
  let plan = planPlacement(geometry, inputs);
  // BEFORE: the previous pipeline (plain composite of the same products).
  const before = await renderPlan(room, geometry, plan, cutouts);
  writeFileSync(join(outDir, `before-${name}.jpg`), before.image);
  const illustrative = mode === "complete_interior" ? planIllustrative(geometry, plan, ROOM_TYPE[name]!, []) : [];
  if (illustrative.some((x) => x.kind === "sofa")) plan = planPlacement(geometry, inputs, { reserved: illustrative.filter((x) => x.kind === "sofa").map((x) => x.footprint) });
  const validation = validatePlan(geometry, plan, inputs);
  const out = await renderPlan(room, geometry, plan, cutouts, { debug: true });
  writeFileSync(join(outDir, `render-${name}.jpg`), out.image);
  if (out.debug) writeFileSync(join(outDir, `debug-${name}.jpg`), out.debug);
  let scene: Awaited<ReturnType<typeof renderScene>> | null = null;
  if (refine) {
    const st = await engineStatus();
    if (!st.ok) console.log(`  ! refined render skipped: ${st.reason}`);
    else {
      const t = Date.now();
      scene = await renderScene({ room, g: geometry, plan, cutouts, mode, illustrative, style: "modern minimalist", seed: 11, onProgress: (_p, m) => console.log(`   … ${m}`) });
      writeFileSync(join(outDir, `after-${name}.jpg`), scene.image);
      writeFileSync(join(outDir, `preliminary-${name}.jpg`), scene.preliminary);
      for (const [k, v] of Object.entries(scene.stages)) writeFileSync(join(outDir, `stage-${name}-${k}.png`), v);
      console.log(`  refined render: ${((Date.now() - t) / 1000).toFixed(0)} s total (engine ${JSON.stringify(scene.seconds)}, ${st.device})`);
      console.log(`  scene validation: ${JSON.stringify({ ...scene.validation, identity: scene.validation.identity.map((x) => `${x.key.split(":")[1]}#${x.index + 1} s=${x.structure} c=${x.colourShift}${x.corrected ? " corrected" : ""}`) })}`);
      for (const x of illustrative) console.log(`  illustrative: ${x.label} ${x.w}×${x.d} cm at X ${Math.round(x.X)} Z ${Math.round(x.Z)}`);
    }
  }
  console.log("\n  product                         qty  size used (W×D×H cm)   source    fit     asset               conf");
  for (const it of plan.items) {
    const inp = inputs.find((i) => i.key === it.key)!;
    const d = it.dims;
    console.log(
      `  ${it.name.padEnd(30).slice(0, 30)}  ${`${it.quantityPlaced}/${it.quantityRequested}`.padEnd(4)} ${`${d.widthCm ?? "?"}×${d.depthCm ?? "?"}×${d.heightCm ?? "?"}${d.approximate ? "~" : ""}`.padEnd(22)} ${d.source.padEnd(9)} ${it.fit.padEnd(7)} ${`${inp.asset?.classification}/${inp.asset?.status}`.padEnd(19)} ${it.confidence}`,
    );
    for (const inst of it.instances) console.log(`      #${inst.index + 1} ${inst.zone.padEnd(18)} X ${Math.round(inst.X)} Z ${Math.round(inst.Z)} cm · ${inst.rect.w}×${inst.rect.h}px · ${inst.pxPerCm.toFixed(2)} px/cm · ${inst.orientation}${inst.penalty >= 40 ? ` · penalty ${inst.penalty}` : ""}`);
  }
  console.log(`\n  validation: score ${validation.score}, ${validation.checks.filter((c) => c.ok).length}/${validation.checks.length} checks ok`);
  for (const w of validation.warnings) console.log(`   - ${w}`);
  report[name] = { plan: { ...plan, items: plan.items.map((i) => ({ ...i })) }, validation, drawn: out.drawn, illustrative, scene: scene ? { validation: scene.validation, seconds: scene.seconds, model: scene.model } : null };
}
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`\nwritten to ${outDir}`);
process.exit(0);

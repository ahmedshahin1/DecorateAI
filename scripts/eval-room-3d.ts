/**
 * 3-D room proof: real SFD catalog products as reconstructed meshes in a real room photo, two layouts.
 *
 *   pnpm eval:room-3d --room room.jpg [--out dir] [--lines "Name|variant fragment|qty A|qty B;…"]
 *
 * Writes: before-2d.jpg (previous flat composite of the same plan), after-3d-A.jpg / after-3d-B.jpg (two versions:
 * different quantities, positions and rotations), rotation-strip.jpg (one instance turned 0/90/180/270° in the room —
 * different sides of the same mesh), scene-A.json / scene-B.json (every instance: product, variant, mesh, position,
 * rotation, size, bounding box, support surface, confidence, visible pixels) and report.json.
 * Only products from the merchant's catalog are instantiated. Needs the local engine (pnpm ai:local).
 */
import "@/config/load-env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { q, q1 } from "@/server/db";
import { getFile } from "@/lib/storage";
import { dimsFor, getProductAsset } from "@/server/ai/product-assets";
import { engine3dStatus, getProductMesh, RENDERABLE } from "@/server/ai/mesh-assets";
import { analyzeRoom } from "@/server/ai/room-geometry";
import { planPlacement, type PlanInput } from "@/server/ai/placement";
import { prepareCutout, renderPlan } from "@/server/ai/plan-render";
import { closeRenderer } from "@/server/render3d/engine";
import { buildScene, estimateLight, renderRoom3d, type SceneMesh } from "@/server/render3d/room-scene";
import { assetVariant, productSemantics } from "@/server/catalog/product-semantics";

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const roomPath = arg("room");
if (!roomPath) {
  console.error("usage: pnpm eval:room-3d --room room.jpg [--out dir]");
  process.exit(2);
}
const st = await engine3dStatus();
if (!st.ok) {
  console.error(`3-D reconstruction unavailable: ${st.reason}`);
  process.exit(2);
}
const outDir = resolve(arg("out", ".data/eval-room-3d")!);
mkdirSync(outDir, { recursive: true });

// [catalog name, variant label fragment, quantity in A, quantity in B]
const LINES: [string, string, number, number][] = arg("lines")
  ? arg("lines")!.split(";").filter(Boolean).map((l) => {
      const [n, v, a, b] = l.split("|");
      return [n!.trim(), (v ?? "").trim(), Number(a ?? 1), Number(b ?? a ?? 1)] as [string, string, number, number];
    })
  : [
      ["Columnar Tables", "D 30cm H 55cm", 2, 3],
      ["Torché Lamp", "H 110cm", 1, 2],
      ["Geometra Planter Pots", "W 50cm L 50cm H 75cm", 2, 1],
    ];

const room = readFileSync(roomPath);
const meta = await sharp(room).metadata();
const scale = Math.min(1, 1024 / Math.max(meta.width!, meta.height!));
const size = { width: Math.round((meta.width! * scale) / 8) * 8, height: Math.round((meta.height! * scale) / 8) * 8 };
const g = await analyzeRoom(room, size);
console.log(`room: horizon ${Math.round(g.horizonY)} px, focal ${Math.round(g.focalPx)} px, camera ${Math.round(g.cameraHeightCm)} cm (${g.cameraSource}), wall ${Math.round(g.wallZ)} cm, confidence ${g.confidence}`);

type Prod = { key: string; productId: string; variantId: string | null; name: string; role: string; dims: PlanInput["dims"]; cut: Buffer; aspect: { w: number; h: number }; mesh: SceneMesh; classification: string; qa: string };
const prods: Prod[] = [];
const excluded: { product: string; reason: string }[] = [];
const t0 = Date.now();
for (const [name, frag] of LINES) {
  const p = await q1<{ id: string; design_role: string | null; width_cm: number | null; height_cm: number | null; depth_cm: number | null; materials: string[] }>(
    "select id, design_role, width_cm::float, height_cm::float, depth_cm::float, materials from products where name_en=$1 limit 1", [name]);
  if (!p) throw new Error(`${name} not in the catalog`);
  const v = await q1<{ id: string; label: string }>("select id, label from product_variants where product_id=$1 and label ilike $2 order by position limit 1", [p.id, `%${frag}%`]);
  const sem = productSemantics({ name, categoryRole: p.design_role, variantLabel: v?.label ?? null });
  const dims = dimsFor(sem.role, v?.label ?? null, p);
  const urls = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [p.id])).map((r) => r.url);
  const av = assetVariant(sem, name);
  const ref = await getProductAsset({ productId: p.id, role: sem.role, name, urls, dims, ...av });
  if (!ref.best || !ref.png) {
    console.log(`! ${name}: no validated product photo — not placed`);
    excluded.push({ product: name, reason: "no validated product photo" });
    continue;
  }
  const isolatedPng = ref.best.cutoutPath ? await getFile(ref.best.cutoutPath) : null;
  const siblingLabels = (await q<{ label: string }>("select label from product_variants where product_id=$1", [p.id])).map((r) => r.label);
  const { mesh, glb } = await getProductMesh({
    productId: p.id, variantKey: av.variantKey, variantLabel: v?.label ?? null, siblingLabels, urls, name, role: sem.role, dims, refPng: ref.png, isolatedPng,
    sourceUrl: ref.best.sourceUrl, materials: p.materials, log: (m) => console.log("   ", m),
  });
  if (!mesh || !glb || !RENDERABLE.has(mesh.status)) {
    console.log(`! ${name}: no validated 3-D mesh (${mesh?.status ?? "failed"}) — not placed`);
    excluded.push({ product: name, reason: `${mesh?.status ?? "failed"}: ${mesh?.quality?.reasons.join("; ") ?? ""}` });
    continue;
  }
  const prep = await prepareCutout(sem.role, ref.png);
  const s = mesh.stats!.size_cm;
  prods.push({
    key: name, productId: p.id, variantId: v?.id ?? null, name, role: sem.role, dims, cut: prep.png, aspect: { w: prep.width, h: prep.height }, classification: ref.best.classification, qa: ref.best.qualityStatus ?? "",
    mesh: { glb, meshRef: mesh.meshPath!, sizeCm: { w: s.w, h: s.h, d: s.d }, confidence: mesh.confidence, variantId: v?.id ?? null, roughness: mesh.stats!.material.roughness, metalness: mesh.stats!.material.metalness },
  });
  console.log(`  ${name} [${v?.label}]: mesh ${mesh.status} ${mesh.stats!.vertices} v / ${mesh.stats!.faces} f, ${s.w}×${s.d}×${s.h} cm, ${mesh.method.split(" (")[0]}`);
}
const prepSeconds = Math.round((Date.now() - t0) / 1000);
const meshes = new Map(prods.map((p) => [p.key, p.mesh]));
const light = await estimateLight(await sharp(room).resize(g.W, g.H, { fit: "cover" }).jpeg().toBuffer());
console.log(`light: ${light.estimatedFrom}`);

const planFor = (col: 2 | 3) =>
  planPlacement(g, prods.map((p) => ({
    key: p.key, productId: p.productId, name: p.name, role: p.role, quantity: LINES.find((l) => l[0] === p.name)![col], dims: p.dims,
    asset: { aspect: p.aspect.h / p.aspect.w, widthPx: p.aspect.w, heightPx: p.aspect.h, classification: p.classification as never, status: "ready", confidence: 0.9 },
  })));
const report: Record<string, unknown> = { lines: LINES, excluded, room: roomPath, geometry: { ...g, floorMask: undefined, floorRows: undefined }, light, prepSeconds };

// BEFORE: the previous flat composite of plan A.
const planA = planFor(2);
const cutouts = new Map(prods.map((p) => [p.key, p.cut]));
writeFileSync(join(outDir, "before-2d.jpg"), (await renderPlan(room, g, planA, cutouts)).image);

for (const [label, plan, seed, override] of [
  ["A", planA, 1, {}],
  ["B", planFor(3), 2, { "Geometra Planter Pots#0": 90 }],
] as const) {
  const t = Date.now();
  const inst = buildScene(g, plan, meshes, { seed, variationDeg: 12, rotationOverride: override });
  const r = await renderRoom3d(room, g, inst, meshes, { light });
  writeFileSync(join(outDir, `after-3d-${label}.jpg`), r.image);
  writeFileSync(join(outDir, `scene-${label}.json`), JSON.stringify({ instances: r.instances, collisions: r.collisions, light: r.light }, null, 1));
  const counts = Object.fromEntries(prods.map((p) => [p.name, { requested: LINES.find((l) => l[0] === p.name)![label === "A" ? 2 : 3], instantiated: r.instances.filter((i) => i.itemKey === p.key).length, visible: r.instances.filter((i) => i.itemKey === p.key && (i.visiblePx ?? 0) > 50).length }]));
  report[label] = { seconds: Math.round((Date.now() - t) / 1000), renderMs: r.ms, counts, collisions: r.collisions, unauthorized: r.instances.filter((i) => !prods.some((p) => p.productId === i.productId)).length, planWarnings: plan.warnings };
  console.log(`version ${label}: ${r.instances.length} instances in ${Math.round(r.ms / 1000)} s render — ${JSON.stringify(counts)}; collisions ${r.collisions.length}`);
}

// Rotation proof: one instance turned in place, cropped around it.
const target = buildScene(g, planA, meshes, { seed: 1 }).find((i) => i.role === "planter") ?? buildScene(g, planA, meshes, { seed: 1 })[0]!;
const tiles: Buffer[] = [];
for (const yaw of [0, 90, 180, 270]) {
  const inst = buildScene(g, planA, meshes, { seed: 1, rotationOverride: { [target.instanceId]: yaw } });
  const r = await renderRoom3d(room, g, inst, meshes, { light });
  const s = r.instances.find((i) => i.instanceId === target.instanceId)!.screen!;
  const pad = 30, x = Math.max(0, s.x - pad), y = Math.max(0, s.y - pad);
  const w = Math.min(g.W - x, s.w + 2 * pad), h = Math.min(g.H - y, s.h + 2 * pad);
  tiles.push(await sharp(r.image).extract({ left: x, top: y, width: w, height: h }).resize({ height: 360 }).jpeg().toBuffer());
}
const widths = await Promise.all(tiles.map(async (b) => (await sharp(b).metadata()).width!));
await sharp({ create: { width: widths.reduce((a, b) => a + b + 8, 0), height: 360, channels: 3, background: "#ffffff" } })
  .composite(tiles.map((b, i) => ({ input: b, left: widths.slice(0, i).reduce((a, w) => a + w + 8, 0), top: 0 })))
  .jpeg({ quality: 90 }).toFile(join(outDir, "rotation-strip.jpg"));
report.rotation = { instance: target.instanceId, yaws: [0, 90, 180, 270] };
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 1));
await closeRenderer();
process.exit(0);

/**
 * Reconstruction regression: runs the app's own 3-D preparation (`prepareProductMesh`, the same code as the
 * preparation queue) on a fixed, representative set of SFD products and reports pass/fail per stage and per cause.
 *
 *   tsx scripts/eval-reconstruction.ts --select            # (re)build tests/regression/reconstruction-set.json
 *   tsx scripts/eval-reconstruction.ts --label baseline    # run the set (always rebuilds: force)
 *   tsx scripts/eval-reconstruction.ts --label after --only "Name A" --only "Name B"
 *
 * Selection is NOT hand-picked: within each catalog category the products are ordered by md5(id) and the first N
 * taken (quota per category ≈ the catalog's mix, with every category represented). Results: storage/eval/<label>.json.
 */
import "@/config/load-env";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { env } from "@/config/env";
import { q } from "@/server/db";
import { engine3dStatus } from "@/server/ai/mesh-assets";
import { prepareProductMesh, type PrepResult } from "@/server/services/asset-prep";
import { closeRenderer } from "@/server/render3d/engine";

const args = process.argv.slice(2);
const arg = (k: string) => args[args.indexOf(`--${k}`) + 1];
const all = (k: string) => args.flatMap((a, i) => (a === `--${k}` ? [args[i + 1]!] : []));
const SET = resolve("tests/regression/reconstruction-set.json");

// Quota per category (catalog: 195 planters, 39 coffee tables, 30 pendants, 28 side tables, 25 fountains, 18 sinks,
// 12 wall lights, …). Every placeable category is represented; floor, wall and ceiling mounting all appear.
const QUOTA: Record<string, number> = {
  planter: 8, coffee_table: 4, pendant_light: 4, side_table: 3, fountain: 2, sink: 3, wall_light: 2, table_lamp: 1, floor_lamp: 1,
  seating: 1, decor: 1, wall_art: 2, mirror: 1, dining_table: 1, counter: 1, console: 1,
};

type Item = { id: string; name: string; role: string };
if (args.includes("--select")) {
  const set: Item[] = [];
  for (const [role, n] of Object.entries(QUOTA)) {
    const rows = await q<{ id: string; name_en: string }>(
      `select p.id, p.name_en from products p where p.design_role=$1 and exists (select 1 from csv_price_ranges c where c.product_id=p.id)
        and exists (select 1 from product_images i where i.product_id=p.id) order by md5(p.id::text) limit $2`,
      [role, n],
    );
    set.push(...rows.map((r) => ({ id: r.id, name: r.name_en, role })));
  }
  mkdirSync(resolve("tests/regression"), { recursive: true });
  writeFileSync(SET, JSON.stringify(set, null, 2) + "\n");
  console.log(`selected ${set.length} products → ${SET}`);
  process.exit(0);
}

const st = await engine3dStatus();
if (!st.ok) {
  console.error(`3-D reconstruction unavailable: ${st.reason}`);
  process.exit(2);
}
if (!existsSync(SET)) throw new Error("no regression set — run with --select first");
let set = JSON.parse(readFileSync(SET, "utf8")) as Item[];
const only = all("only");
if (only.length) set = set.filter((s) => only.includes(s.name));
const label = arg("label") ?? "run";

/** One reason → one cause group (the groups of the quality brief). */
export function causeOf(reason: string): string {
  const r = reason.toLowerCase();
  if (/no validated product photo|no photos|not a placeable/.test(r)) return "no usable photo (detection / segmentation / photo quality)";
  if (/several|multiple|other product|neighbour|set of/.test(r)) return "multiple objects in the photo";
  if (/cut-out is missing|cut-out has a gap|gap \(/.test(r)) return "incomplete segmentation";
  if (/hidden in this photo|occlu/.test(r)) return "occluded product";
  if (/open shell|not reconstructed/.test(r)) return "missing surfaces";
  if (/wall piece .* deep|orientation|upside|tilt/.test(r)) return "orientation / mounting";
  if (/colour differs|texture/.test(r)) return "material / texture";
  if (/(width|height|depth) [\d.]+ cm vs catalog/.test(r)) return "dimensions off the catalog";
  if (/silhouette matches|implausible/.test(r)) return "shape does not match the photo";
  if (/engine http|timeout|econn|failed to|error/.test(r)) return "engine error";
  return "other";
}

type Row = Item & { status: string; strategy: string | null; shapeClass: string | null; seconds: number; reference: string | null; reasons: string[]; causes: string[]; attempts: number; iou: number | null; rssMb?: number; timings?: PrepResult["timings"] };
const file = resolve(env().STORAGE_DIR, "eval", `${label}.json`);
// --resume: keep the rows already measured in this label's file and run only the rest (a long run can be restarted).
const prior: Row[] = process.argv.includes("--resume") && existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { results: Row[] }).results : [];
const out: Row[] = [...prior];
const t0 = Date.now();
for (const [i, it] of set.entries()) {
  if (prior.some((p) => p.id === it.id)) continue;
  let r: PrepResult;
  try {
    r = await prepareProductMesh({ productId: it.id, force: true, log: () => {} });
  } catch (e) {
    r = { productId: it.id, product: it.name, variantId: null, variant: null, role: it.role, status: "failed", reason: (e as Error).message, seconds: 0, cached: false };
  }
  const attempts = r.mesh?.attempts ?? [];
  const reasons = r.status === "ready" || r.status === "approximate" ? [] : [...new Set((r.reason ?? "").split("; ").filter(Boolean))];
  const row = {
    ...it, status: r.status, strategy: r.mesh?.strategy ?? null, shapeClass: r.mesh?.shapeClass ?? null, seconds: Number(r.seconds.toFixed(1)),
    reference: r.reference ? `${r.reference.classification}/${r.reference.quality ?? "-"}` : null, reasons, causes: [...new Set(reasons.map(causeOf))],
    attempts: attempts.length, iou: r.mesh?.quality?.silhouetteIoU ?? null, rssMb: Math.round(process.memoryUsage().rss / 1048576), timings: r.timings,
  };
  out.push(row);
  console.log(`[${i + 1}/${set.length}] ${it.role.padEnd(13)} ${it.name.padEnd(34)} ${row.status.padEnd(12)} ${row.strategy ?? "-"} ${row.seconds}s ${row.causes.join(" | ")}`);
  mkdirSync(resolve(env().STORAGE_DIR, "eval"), { recursive: true });
  writeFileSync(file, JSON.stringify({ label, at: new Date().toISOString(), seconds: (Date.now() - t0) / 1000, results: out }, null, 2));
}
await closeRenderer();

const ok = out.filter((o) => o.status === "ready" || o.status === "approximate");
const byCause: Record<string, number> = {};
for (const o of out) for (const c of o.causes) byCause[c] = (byCause[c] ?? 0) + 1;
const stage = {
  products: out.length,
  validated_reference_photo: out.filter((o) => o.reference).length,
  reconstruction_ran: out.filter((o) => o.attempts > 0).length,
  validated_ready: out.filter((o) => o.status === "ready").length,
  validated_approximate: out.filter((o) => o.status === "approximate").length,
  needs_review: out.filter((o) => o.status === "needs_review").length,
  failed_or_no_photo: out.filter((o) => !["ready", "approximate", "needs_review"].includes(o.status)).length,
};
console.log(`\n${label}: ${ok.length}/${out.length} validated (${Math.round((100 * ok.length) / Math.max(1, out.length))}%) in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
console.log(JSON.stringify({ stage, byCause }, null, 2));
process.exit(0);

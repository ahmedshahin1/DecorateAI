/**
 * Room scenarios through the app's own render path (`renderVersion` → real products → 3-D render), cold then cached.
 *
 *   pnpm exec tsx scripts/eval-rooms.ts --out <dir> [--only living,bathroom,office] [--runs 2]
 *
 * For each scenario: a project + room are created, the room photo is uploaded through the same upload code as the
 * app, a design version is created with real SFD catalog products (CSV prices), then rendered `--runs` times
 * (run 1 = cold for anything not prepared yet, run 2 = cached). Writes render-<room>-<run>.jpg and report.json:
 * selected / rendered / excluded products with the exact reasons, quantities, total price, timings, and a count of
 * unauthorized products (anything rendered that is not in the selection — must be 0).
 */
import "@/config/load-env";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { q1 } from "@/server/db";
import { getFile } from "@/lib/storage";
import { processRoomUpload } from "@/server/services/uploads";
import { createVersion, type ItemRow } from "@/server/services/designs";
import { renderVersion } from "@/server/ai/orchestration/pipeline";
import type { JobRow } from "@/server/jobs/queue";
import { closeRenderer } from "@/server/render3d/engine";

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const outDir = resolve(arg("out", ".data/eval-rooms")!);
mkdirSync(outDir, { recursive: true });
const runs = Number(arg("runs", "2"));
const roomsDir = resolve(arg("rooms", "storage/eval/rooms")!);

// [catalog name, variant label fragment, quantity]
type Line = [string, string, number];
const SCENARIOS: { key: string; roomType: string; photo: string; lines: Line[] }[] = [
  {
    key: "living", roomType: "living_room", photo: "living.jpg",
    lines: [["Octopia Table", "D 110", 1], ["Nero Side Table", "W 38", 2], ["Capri Botanical Pot", "D 40", 2], ["Flama Lamp", "H 132", 1], ["Stoneza Lamp", "H 60", 1], ["Terracotta Whisper", "Tableau", 1], ["Sorna Pendant", "D 50", 1]],
  },
  {
    key: "bathroom", roomType: "bathroom", photo: "bathroom.jpg",
    lines: [["Cascaro Sink", "", 1], ["Tuscan Wall Mirror", "W 40", 1], ["Brisa Wall Light", "W 20", 2], ["Hummingbird Planter Pot", "W 35", 1], ["Hexagon Terrazo Ashtray", "H 7", 1]],
  },
  {
    key: "office", roomType: "office", photo: "office.jpg",
    lines: [["Tuscan Console", "Console", 1], ["Gravura Wall Light", "D 30", 2], ["Grit Planter Pot", "H 62", 1], ["Oliva Limestone Set", "Tableau", 1], ["Strata Side Table", "D 30", 1], ["The Lithos Bench", "L 130", 1]],
  },
];
const only = arg("only")?.split(",");

async function itemFor([name, frag, qty]: Line): Promise<ItemRow> {
  const p = await q1<{ id: string; name_en: string; design_role: string; image_url: string | null; official_url: string | null }>(
    `select p.id, p.name_en, p.design_role, (select url from product_images i where i.product_id=p.id order by position limit 1) as image_url, p.official_url from products p
      where p.name_en=$1 and exists (select 1 from csv_price_ranges c where c.product_id=p.id)
        -- two catalog rows can share a name (Sorna Pendant: D sizes / H sizes): the one with the requested size
        and exists (select 1 from product_variants v join product_prices pp on pp.variant_id=v.id and pp.source='merchant_price_list_csv'
                     where v.product_id=p.id and v.label ilike $2)
      order by p.created_at limit 1`, [name, `%${frag}%`]);
  if (!p) throw new Error(`not in the CSV catalog: ${name}`);
  const v = await q1<{ id: string; label: string; price_minor: number; currency: string; image_url: string | null; purchase_url: string | null }>(
    `select v.id, v.label, pp.price_minor::int, pp.currency, v.image_url, v.purchase_url from product_variants v
       join product_prices pp on pp.variant_id=v.id and pp.source='merchant_price_list_csv' and pp.currency='EGP'
      where v.product_id=$1 and v.label ilike $2 order by v.position limit 1`, [p.id, `%${frag}%`]);
  if (!v) throw new Error(`no CSV-priced variant "${frag}" for ${name}`);
  return {
    product_id: p.id, variant_id: v.id, quantity: qty, unit_price_minor: v.price_minor, currency: v.currency, name_snapshot: p.name_en,
    variant_label_snapshot: v.label, image_url_snapshot: v.image_url ?? p.image_url, product_url_snapshot: v.purchase_url ?? p.official_url,
    design_role: p.design_role, placement: null, rationale: null,
  };
}

const owner = (await q1<{ owner_user_id: string }>("select owner_user_id from projects order by created_at limit 1"))!.owner_user_id;
const report: Record<string, unknown>[] = [];
for (const sc of SCENARIOS.filter((s) => !only || only.includes(s.key))) {
  const items = [];
  for (const l of sc.lines) items.push(await itemFor(l));
  const proj = (await q1<{ id: string }>("insert into projects(owner_user_id, name, market_code, currency) values ($1,$2,'EG','EGP') returning id", [owner, `Eval ${sc.key}`]))!;
  const room = (await q1<{ id: string }>("insert into rooms(project_id, name, room_type) values ($1,$2,$3) returning id", [proj.id, sc.key, sc.roomType]))!;
  const bytes = readFileSync(join(roomsDir, sc.photo));
  const img = (await processRoomUpload(room.id, new File([bytes], sc.photo, { type: "image/jpeg" })))!;
  const total = items.reduce((s, i) => s + (i.unit_price_minor ?? 0) * i.quantity, 0);
  const runRows = [];
  for (let r = 1; r <= runs; r++) {
    const v = await createVersion({
      roomId: room.id, parentId: null, userId: owner, currency: "EGP", budgetMinor: null, items, prompt: `eval ${sc.key}`, brief: { room_type: sc.roomType, styles: ["modern"] }, plan: {},
      warnings: [], changeSummary: `eval ${sc.key} run ${r}`, sourceImageId: img.id, imagePath: null, imageMeta: null, imageStatus: "none",
    });
    const job = { id: randomUUID(), room_id: room.id, design_version_id: v.id, owner_user_id: owner, kind: "render", status: "PROCESSING", payload: {}, attempts: 0, max_attempts: 1, progress: 0, progress_message: null, error: null } as unknown as JobRow;
    const t = Date.now();
    let err: string | null = null;
    const res = await renderVersion(job, v.id, "products", "3d").catch((e) => ((err = (e as Error).message), null));
    const seconds = (Date.now() - t) / 1000;
    const row = (await q1<{ image_status: string; image_path: string | null; image_meta: Record<string, unknown> | null; warnings: string[] }>(
      "select image_status, image_path, image_meta, warnings from design_versions where id=$1", [v.id]))!;
    const meta = row.image_meta ?? {};
    let file: string | null = null;
    if (row.image_path) {
      file = `render-${sc.key}-${r}.jpg`;
      writeFileSync(join(outDir, file), await getFile(row.image_path));
    }
    runRows.push({ run: r, seconds, status: row.image_status, file, error: err, result: res, warnings: row.warnings, meta });
    console.log(`${sc.key} run ${r}: ${row.image_status} ${seconds.toFixed(1)} s ${err ?? ""}`);
  }
  report.push({ scenario: sc.key, roomType: sc.roomType, photo: sc.photo, selected: items.map((i) => ({ name: i.name_snapshot, variant: i.variant_label_snapshot, qty: i.quantity, unit_price_minor: i.unit_price_minor, currency: i.currency, product_id: i.product_id })), totalMinor: total, runs: runRows });
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
}
copyFileSync(join(outDir, "report.json"), join(outDir, `report-${Date.now()}.json`));
await closeRenderer().catch(() => {});
process.exit(0);

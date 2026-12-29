/**
 * Runs the app's own verifier on benchmark pictures.
 *   tsx scripts/bench/verify.ts --dir storage/bench/v2 [--match G1] [--plan A-P3] (check pictures of a case against another case's plan)
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { verifyRender, type VerifyInstance } from "@/server/ai/verify-render";
const arg = (k: string, d = "") => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const dir = arg("dir"), match = arg("match"), planOf = arg("plan"), only = arg("case");
export async function loadInstances(d: string) {
  const c = JSON.parse(readFileSync(join(d, "case.json"), "utf8"));
  const list: (VerifyInstance & { z: number })[] = [];
  for (const it of c.plan) {
    const p = c.products.find((x: { key: string }) => x.key === it.key);
    for (const [index, i] of it.instances.entries()) {
      const r = i.rect;
      let img = await sharp(join(d, `cut-${it.key}.png`)).resize(r.w, r.h, { fit: "fill" }).png().toBuffer();
      if (i.orientation === "mirrored") img = await sharp(img).flop().png().toBuffer();
      const left = Math.max(0, r.x), top = Math.max(0, r.y), w = Math.min(c.size.width, r.x + r.w) - left, h = Math.min(c.size.height, r.y + r.h) - top;
      if (left - r.x || top - r.y || w !== r.w || h !== r.h) img = await sharp(img).extract({ left: left - r.x, top: top - r.y, width: w, height: h }).png().toBuffer();
      list.push({ key: it.key, index, name: p.name, role: it.role, rect: r, layer: { input: img, left, top }, z: i.mount === "wall" ? 1e6 : i.Z });
    }
  }
  return { c, instances: list.sort((a, b) => b.z - a.z) };
}
const rows: unknown[] = [];
const notes: string[] = [];
for (const id of readdirSync(dir).sort()) {
  if (only && !only.split(",").includes(id)) continue;
  const d = join(dir, id);
  if (!existsSync(join(d, "case.json"))) continue;
  const pd = planOf ? join(dir, `${id[0]}-${planOf}`) : d;
  const { c, instances } = await loadInstances(pd);
  for (const f of readdirSync(d).filter((x) => x.startsWith("out-") && x.includes(match) && x.endsWith(".jpg"))) {
    const r = await verifyRender({ room: readFileSync(join(d, "room.jpg")), guide: readFileSync(join(pd, "guide.jpg")), result: await sharp(join(d, f)).resize(c.size.width, c.size.height, { fit: "fill" }).jpeg({ quality: 95 }).toBuffer(), width: c.size.width, height: c.size.height, instances, debug: (d) => { for (const e of d.lighting as { rect: unknown; area: number; look: unknown }[]) notes.push(`   (light) ${JSON.stringify(e.rect)} ${e.area} ${JSON.stringify(e.look)}`); } });
    for (const x of notes.splice(0)) console.log(x);
    console.log(`${id}/${f}${planOf ? ` vs plan ${planOf}` : ""}: ${r.passed ? "PASS" : "FAIL"} ${r.correct}/${r.requested} room ${r.room.similarity} extras ${r.extras.length} ${r.ms}ms`);
    for (const i of r.instances) console.log(`   ${i.name} #${i.index + 1}: ${i.verdict} product ${i.likeProduct} room ${i.likeRoom} colour ${i.colourShift}`);
    for (const e of r.extras) console.log(`   extra ${JSON.stringify(e.rect)} ${e.area} patches look ${JSON.stringify(e.look)}`);
    rows.push({ case: id, file: f, ...r });
  }
}
if (arg("out")) writeFileSync(arg("out"), JSON.stringify(rows, null, 1));

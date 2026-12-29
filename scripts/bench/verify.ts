/**
 * Runs the app's own verifier on benchmark pictures.
 *   tsx scripts/bench/verify.ts --dir storage/bench/v2 [--match G1] [--plan A-P3] (check pictures of a case against another case's plan)
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { verifyRender } from "@/server/ai/verify-render";
import { loadInstances } from "./case";
const arg = (k: string, d = "") => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const dir = arg("dir"), match = arg("match"), planOf = arg("plan"), only = arg("case");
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
    for (const i of r.instances) console.log(`   ${i.name} #${i.index + 1}: ${i.verdict} product ${i.likeProduct} room ${i.likeRoom} colour ${i.colourShift} size ${i.size}`);
    for (const e of r.extras) console.log(`   extra ${JSON.stringify(e.rect)} ${e.area} patches look ${JSON.stringify(e.look)}`);
    rows.push({ case: id, file: f, ...r });
  }
}
if (arg("out")) writeFileSync(arg("out"), JSON.stringify(rows, null, 1));

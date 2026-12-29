/** Brings the colours of finished benchmark pictures to the product photos, like the app does: tsx scripts/bench/colours.ts --dir … --file out-G1-s1.jpg --out out-G1-s1-c.jpg [--case a,b] */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { trueColours } from "@/server/ai/true-colours";
import { verifyRender } from "@/server/ai/verify-render";
import { loadInstances } from "./case";
const arg = (k: string, d = "") => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const dir = arg("dir"), only = arg("case"), rows: unknown[] = [];
for (const id of readdirSync(dir).sort()) {
  const d = join(dir, id), f = join(d, arg("file"));
  if ((only && !only.split(",").includes(id)) || !existsSync(join(d, "case.json")) || !existsSync(f)) continue;
  const { c, instances } = await loadInstances(d), W = c.size.width, H = c.size.height, room = readFileSync(join(d, "room.jpg")), guide = readFileSync(join(d, "guide.jpg"));
  const check = (result: Buffer) => verifyRender({ room, guide, result, width: W, height: H, instances });
  const image = await sharp(f).resize(W, H, { fit: "fill" }).jpeg({ quality: 95 }).toBuffer(), v = await check(image);
  const t = await trueColours(image, guide, instances, v, W, H), nv = t ? await check(t.image) : v;
  writeFileSync(join(d, arg("out")), t?.image ?? image);
  rows.push({ case: id, file: arg("out"), ...nv });
  console.log(`${id}: ${v.correct}/${v.requested}${v.passed ? " PASS" : ""} -> ${nv.correct}/${nv.requested}${nv.passed ? " PASS" : ""} ${t ? t.changed.join(", ") : "-"}`);
  nv.instances.forEach((i, k) => { const o = v.instances[k]!; if (o.verdict !== i.verdict || (o.colourShift !== i.colourShift && Math.abs(o.colourShift - i.colourShift) > 4)) console.log(`   ${i.name}: ${o.verdict} ${o.colourShift} -> ${i.verdict} ${i.colourShift} ${i.note}`); });
}
if (arg("json")) writeFileSync(arg("json"), JSON.stringify(rows));

/**
 * Builds the correction input for a benchmark picture exactly like the app does (guided-render.ts), as a job for klein_cpu.py.
 *   tsx scripts/bench/repair.ts --dir storage/bench/v2 --case A-P5 --file out-G1-s1.jpg --jobs jobs.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { applyLocalEdit, buildGuidedPrompt, inOwnRoom, photo, needsRepair, onSheet, repairEdit, sheetWord, withoutExtras, withoutRemains, scoreOf, type LocalEdit, type Tile } from "@/server/ai/guided-render";
import { colourWord } from "@/server/ai/colour-words";
import { trueColours } from "@/server/ai/true-colours";
import { verifyRender } from "@/server/ai/verify-render";
import { loadInstances } from "./case";
const arg = (k: string, d = "") => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const d = resolve(arg("dir"), arg("case")), file = arg("file"), jobsFile = arg("jobs");
const { c, instances } = await loadInstances(d);
const W = c.size.width, H = c.size.height, guide = readFileSync(join(d, "guide.jpg")), original = await sharp(join(d, file)).resize(W, H, { fit: "fill" }).png({ compressionLevel: 1 }).toBuffer();
const room = await sharp(join(d, "room.jpg")).resize(W, H, { fit: "fill" }).png({ compressionLevel: 1 }).toBuffer();
const check = (result: Buffer) => verifyRender({ room, guide, result, width: W, height: H, instances });
/** Like the app after every AI picture: true colours first, then objects nobody asked for are replaced by the client's room. */
const clean = async (img: Buffer) => {
  let best = { image: img, v: await check(img), cleaned: false };
  const better = async (b: Buffer | null | undefined, cleaned: boolean, equal: boolean) => { if (!b) return; const nv = await check(b); if (scoreOf(nv) > scoreOf(best.v) || (equal && scoreOf(nv) === scoreOf(best.v))) best = { image: b, v: nv, cleaned: best.cleaned || cleaned }; };
  await better((await trueColours(img, guide, instances, best.v, W, H))?.image, false, true);
  if (best.v.extras.length) await better(await withoutExtras(best.image, room, best.v, instances, W, H), true, false);
  return best;
};
const { image, v, cleaned: removed } = await clean(await inOwnRoom(original, room, instances, W, H));
const answer = join(d, file.replace("out-", "repair-answer-")), saved = join(d, file.replace("out-", "repair-").replace(".jpg", ".json"));
// Second call: the pieces the model was asked to draw again, not a new decision. A changed engine or check can judge the first picture
// differently, and then the old piece was put back over the new one (scene L: two lamps in one).
if (existsSync(answer) && existsSync(saved)) {
  const old = JSON.parse(readFileSync(saved, "utf8")) as { areas: { x: number; y: number; w: number; h: number }[]; pieces?: string[] };
  // Files from before the names were saved: the piece that lies whole inside an area and fills it best.
  const drawn = new Set(old.pieces ?? old.areas.map((a) => instances.map(({ key, index, rect: r }) => ({ id: `${key}#${index}`, share: r.x >= a.x && r.y >= a.y && r.x + r.w <= a.x + a.w && r.y + r.h <= a.y + a.h ? r.w * r.h : 0 })).sort((p, q) => q.share - p.share)[0]!.id));
  v.instances = v.instances.map((i) => { const again = drawn.has(`${i.key}#${i.index}`); return again === needsRepair(i, instances) ? i : { ...i, verdict: again ? "wrong_product" : "ok" }; });
  console.log("drawn again:", [...drawn].join(", "));
}
const bad = v.instances.some((i) => needsRepair(i, instances));
if (removed) console.log("removed an object nobody asked for, without AI");
if (!bad) { writeFileSync(join(d, file.replace(".jpg", "-r.jpg")), await photo(image)); console.log("nothing to repair"); process.exit(0); }
const e = await repairEdit(image, guide, instances, v, W, H, room);
if (existsSync(answer)) {
  // second call, after the model ran: put the answer back into the picture
  const old = JSON.parse(readFileSync(saved, "utf8")) as Pick<LocalEdit, "tiles" | "areas"> & { crop?: Tile["crop"] };
  const saw = { areas: old.areas, tiles: old.tiles ?? [{ crop: old.crop!, at: { x: 0, y: 0, w: W, h: H }, areas: old.areas }] };
  if (JSON.stringify(saw.areas) !== JSON.stringify(e.areas)) console.log("note: the area is not the one the model saw; the saved one is used");
  const done = await clean(await applyLocalEdit(image, readFileSync(answer), { ...e, ...saw }, W, H));
  const tidy = await withoutRemains(done.image, room, done.v, instances, W, H);
  if (tidy && scoreOf(await check(tidy)) >= scoreOf(done.v)) { done.image = tidy; console.log("nothing left of a missing piece"); }
  writeFileSync(join(d, file.replace(".jpg", "-r.jpg")), await photo(done.image));
  console.log("applied");
  process.exit(0);
}
const input = join(d, file.replace("out-", "repair-in-"));
writeFileSync(input, e.input);
writeFileSync(saved, JSON.stringify({ tiles: e.tiles, areas: e.areas, pieces: e.instances.map((i) => `${i.key}#${i.index}`) }));
const products = await Promise.all(e.keys.map(async (key) => { const p = c.products.find((x: { key: string }) => x.key === key); return { key, name: p.name, role: p.role, quantity: p.quantity, reference: Buffer.alloc(0), drawn: true, colour: await colourWord(readFileSync(join(d, `cut-${key}.png`))) }; }));
const local = onSheet(e.tiles, e.instances);
const prompt = buildGuidedPrompt({ products, instances: local, width: W, references: e.keys.slice(0, 5), repair: true, two: sheetWord(e.tiles), height: H });
const jobs = existsSync(jobsFile) ? JSON.parse(readFileSync(jobsFile, "utf8")) : [];
jobs.push({ id: `${arg("case")}-${file}-repair`, images: [input, ...e.keys.slice(0, 5).map((k) => join(d, `ref-${k}-384.jpg`))], prompt, width: W, height: H, seed: 102, out: answer });
writeFileSync(jobsFile, JSON.stringify(jobs, null, 1));
console.log(e.keys, prompt);

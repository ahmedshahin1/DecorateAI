/**
 * Builds the correction input for a benchmark picture exactly like the app does (guided-render.ts), as a job for klein_cpu.py.
 *   tsx scripts/bench/repair.ts --dir storage/bench/v2 --case A-P5 --file out-G1-s1.jpg --jobs jobs.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { applyLocalEdit, buildGuidedPrompt, NEEDS_REPAIR, repairEdit, type LocalEdit } from "@/server/ai/guided-render";
import { colourWord } from "@/server/ai/colour-words";
import { verifyRender } from "@/server/ai/verify-render";
import { loadInstances } from "./case";
const arg = (k: string, d = "") => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const d = resolve(arg("dir"), arg("case")), file = arg("file"), jobsFile = arg("jobs");
const { c, instances } = await loadInstances(d);
const W = c.size.width, H = c.size.height, guide = readFileSync(join(d, "guide.jpg")), image = await sharp(join(d, file)).resize(W, H, { fit: "fill" }).jpeg({ quality: 95 }).toBuffer();
const restore = (j: { crop: LocalEdit["crop"]; areas: LocalEdit["areas"]; keep: string | null }): LocalEdit => ({ input: Buffer.alloc(0), crop: j.crop, areas: j.areas, keep: j.keep ? Buffer.from(j.keep, "base64") : null });
const answer = join(d, file.replace("out-", "repair-answer-")), saved = join(d, file.replace("out-", "repair-").replace(".jpg", ".json"));
if (existsSync(answer)) {
  // second call, after the model ran: put the answer back into the picture
  writeFileSync(join(d, file.replace(".jpg", "-r.jpg")), await applyLocalEdit(image, readFileSync(answer), restore(JSON.parse(readFileSync(saved, "utf8"))), W, H));
  console.log("applied");
  process.exit(0);
}
const v = await verifyRender({ room: readFileSync(join(d, "room.jpg")), guide, result: image, width: W, height: H, instances });
if (!v.instances.some((i) => NEEDS_REPAIR.has(i.verdict))) { console.log("nothing to repair"); process.exit(0); }
const e = await repairEdit(image, guide, instances, v, W, H);
const input = join(d, file.replace("out-", "repair-in-"));
writeFileSync(input, e.input);
writeFileSync(saved, JSON.stringify({ crop: e.crop, areas: e.areas, keep: e.keep?.toString("base64") ?? null }));
const products = await Promise.all(e.keys.map(async (key) => { const p = c.products.find((x: { key: string }) => x.key === key); return { key, name: p.name, role: p.role, quantity: p.quantity, reference: Buffer.alloc(0), drawn: true, colour: await colourWord(readFileSync(join(d, `cut-${key}.png`))) }; }));
const local = e.instances.map((i) => ({ ...i, rect: { ...i.rect, x: ((i.rect.x - e.crop.x) * W) / e.crop.w, w: (i.rect.w * W) / e.crop.w } }));
const prompt = buildGuidedPrompt({ products, instances: local, width: W, references: e.keys.slice(0, 5), repair: true });
const jobs = existsSync(jobsFile) ? JSON.parse(readFileSync(jobsFile, "utf8")) : [];
jobs.push({ id: `${arg("case")}-${file}-repair`, images: [input, ...e.keys.slice(0, 5).map((k) => join(d, `ref-${k}-384.jpg`))], prompt, width: W, height: H, seed: 102, out: answer });
writeFileSync(jobsFile, JSON.stringify(jobs, null, 1));
console.log(e.keys, prompt);

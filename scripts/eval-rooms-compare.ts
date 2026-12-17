/**
 * Compares two eval-rooms runs (same room photos and selections): per room, selected / rendered / excluded products
 * with the exact reasons, units placed vs requested, total price, cold and cached time, and unauthorized products
 * (anything placed that was not selected — must be 0). Writes <b>/compare.md and a side-by-side image per room.
 *
 *   pnpm exec tsx scripts/eval-rooms-compare.ts storage/eval/rooms-before storage/eval/rooms-after
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

type Item = { name: string; product_id: string; quantity_placed: number; quantity_requested: number };
type Run = { run: number; seconds: number; status: string; file: string | null; error: string | null; warnings: string[]; meta: { placement?: { items: Item[] } } };
type Scenario = { scenario: string; selected: { name: string; variant: string; qty: number; product_id: string }[]; totalMinor: number; runs: Run[] };

const [a, b] = process.argv.slice(2);
if (!a || !b) throw new Error("usage: eval-rooms-compare.ts <before dir> <after dir>");
const load = (d: string) => JSON.parse(readFileSync(join(d, "report.json"), "utf8")) as Scenario[];
const A = load(a), B = load(b);

function summary(s: Scenario) {
  const last = s.runs.at(-1)!;
  const items = last.meta.placement?.items ?? [];
  const selectedIds = new Set(s.selected.map((x) => x.product_id));
  const placed = items.filter((i) => i.quantity_placed > 0);
  const excluded = s.selected.filter((x) => !placed.some((p) => p.product_id === x.product_id));
  const reasons = last.warnings.filter((w) => /^Not shown/.test(w));
  return {
    lines: s.selected.length,
    units: s.selected.reduce((n, x) => n + x.qty, 0),
    renderedLines: placed.length,
    unitsPlaced: placed.reduce((n, p) => n + p.quantity_placed, 0),
    unitsRequestedOfRendered: placed.reduce((n, p) => n + p.quantity_requested, 0),
    excluded: excluded.map((x) => x.name),
    reasons,
    approximate: last.warnings.filter((w) => /^Approximate/.test(w)).length,
    unauthorized: items.filter((i) => !selectedIds.has(i.product_id)).length,
    total: s.totalMinor / 100,
    cold: s.runs[0]?.seconds ?? NaN,
    cached: s.runs.at(-1)?.seconds ?? NaN,
    status: last.status,
    file: last.file,
  };
}

const md: string[] = ["| Room | | lines rendered | units placed / requested | approx. | excluded | unauthorized | total (EGP) | run 1 s | run 2 s |", "|---|---|---|---|---|---|---|---|---|---|"];
const notes: string[] = [];
for (const sb of B) {
  const sa = A.find((x) => x.scenario === sb.scenario);
  for (const [label, s] of [["before", sa], ["after", sb]] as const) {
    if (!s) continue;
    const m = summary(s);
    md.push(`| ${s.scenario} | ${label} | ${m.renderedLines}/${m.lines} | ${m.unitsPlaced}/${m.units} | ${m.approximate} | ${m.excluded.join(", ") || "—"} | ${m.unauthorized} | ${m.total.toLocaleString("en")} | ${m.cold.toFixed(1)} | ${m.cached.toFixed(1)} |`);
    for (const r of m.reasons) notes.push(`- ${s.scenario} ${label}: ${r}`);
  }
  // Side-by-side image: before | after (last run of each).
  const fa = sa && summary(sa).file ? join(a, summary(sa).file!) : null, fb = summary(sb).file ? join(b, summary(sb).file!) : null;
  if (fa && fb && existsSync(fa) && existsSync(fb)) {
    const h = 512;
    const [ia, ib] = await Promise.all([sharp(fa).resize({ height: h }).toBuffer(), sharp(fb).resize({ height: h }).toBuffer()]);
    const [ma, mb] = await Promise.all([sharp(ia).metadata(), sharp(ib).metadata()]);
    await sharp({ create: { width: ma.width! + mb.width! + 12, height: h, channels: 3, background: "#fff" } })
      .composite([{ input: ia, left: 0, top: 0 }, { input: ib, left: ma.width! + 12, top: 0 }]).jpeg({ quality: 88 })
      .toFile(join(b, `before-after-${sb.scenario}.jpg`));
  }
}
const out = [...md, "", "Excluded from the 3-D render (exact reasons):", ...notes].join("\n");
writeFileSync(join(b, "compare.md"), out + "\n");
console.log(out);

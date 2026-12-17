/**
 * Compares two reconstruction regression runs (storage/eval/<label>.json from eval-reconstruction.ts):
 * per-stage counts, failure causes and a per-product table.   pnpm exec tsx scripts/eval-compare.ts baseline after
 */
import "@/config/load-env";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { env } from "@/config/env";
import { causeOf } from "./eval-causes";

type Row = { id: string; name: string; role: string; status: string; strategy: string | null; seconds: number; reference: string | null; causes: string[]; reasons: string[]; attempts: number; timings?: Record<string, number> };
const [a, b] = process.argv.slice(2);
const load = (l: string) => (JSON.parse(readFileSync(resolve(env().STORAGE_DIR, "eval", `${l}.json`), "utf8")) as { results: Row[] }).results;
// causes are re-derived from the stored reasons, so both runs use the same (current) grouping
const regroup = (rs: Row[]) => rs.map((r) => ({ ...r, causes: [...new Set(r.reasons.map(causeOf))] }));
const A = regroup(load(a!)), B = regroup(load(b!));
const ok = (r?: Row) => !!r && (r.status === "ready" || r.status === "approximate");
const stages = (rs: Row[]) => ({
  products: rs.length,
  validated_reference_photo: rs.filter((o) => o.reference).length,
  reconstruction_ran: rs.filter((o) => o.attempts > 0).length,
  ready: rs.filter((o) => o.status === "ready").length,
  approximate: rs.filter((o) => o.status === "approximate").length,
  needs_review: rs.filter((o) => o.status === "needs_review").length,
  no_photo_or_failed: rs.filter((o) => !["ready", "approximate", "needs_review"].includes(o.status)).length,
  validated_pct: Math.round((100 * rs.filter(ok).length) / Math.max(1, rs.length)),
  median_seconds: [...rs.map((r) => r.seconds)].sort((x, y) => x - y)[Math.floor(rs.length / 2)] ?? 0,
});
const causes = (rs: Row[]) => {
  const c: Record<string, number> = {};
  for (const r of rs) for (const k of r.causes) c[k] = (c[k] ?? 0) + 1;
  return c;
};
const lines = [`| Product | Role | ${a} | ${b} | ${b} cause |`, "|---|---|---|---|---|"];
for (const r of A) {
  const n = B.find((x) => x.id === r.id);
  const cell = (x?: Row) => (x ? `${x.status}${x.strategy ? ` (${x.strategy})` : ""} ${Math.round(x.seconds)} s` : "—");
  const mark = ok(n) && !ok(r) ? " ✅ repaired" : !ok(n) && ok(r) ? " ⚠️ regressed" : "";
  lines.push(`| ${r.name} | ${r.role} | ${cell(r)} | ${cell(n)}${mark} | ${n && !ok(n) ? n.reasons.slice(0, 2).join("; ") : ""} |`);
}
const summary = { [a!]: { stages: stages(A), causes: causes(A) }, [b!]: { stages: stages(B), causes: causes(B) } };
console.log(JSON.stringify(summary, null, 2));
console.log(lines.join("\n"));
writeFileSync(resolve(env().STORAGE_DIR, "eval", `compare-${a}-${b}.md`), `${lines.join("\n")}\n\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\`\n`);
process.exit(0);

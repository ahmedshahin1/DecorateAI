/**
 * One table row per scene: first picture → after at most one correction (automatic check / counted by eye), seconds.
 *   node scripts/bench/report.mjs <first.json> <corrected.json> <labels.json> <run log>
 */
import { readFileSync } from "node:fs";
const [first, fixed, lab] = process.argv.slice(2, 5).map((f) => JSON.parse(readFileSync(f, "utf8")));
const log = readFileSync(process.argv[5], "utf8"), secs = {};
for (const m of log.matchAll(/^done (\S+) (\d+)s/gm)) secs[m[1]] = Number(m[2]);
const order = ["P1", "P3", "P5", "P5Q", "P8", "F3", "N1", "N2", "N3", "H1", "H2"], set = (c) => c.split("-")[1];
const auto = (r) => `${r.correct}/${r.requested}${r.extras.length ? ` +${r.extras.length}` : ""} ${r.passed ? "pass" : "fail"}`;
const eye = (r) => { const l = lab[`${r.case}/${r.file}`]; return l ? `${l.ok}/${r.requested}${l.extra + l.duplicate ? ` +${l.extra + l.duplicate}` : ""}` : "–"; };
const score = (v) => v.correct - v.extras.length * 0.6 + v.instances.filter((i) => i.verdict === "uncertain" || i.verdict === "wrong_size").length * 0.5 - (v.room.kept ? 0 : 100);
console.log("| Scene | First: check | First: eye | Corrected: check | Corrected: eye | Seconds | Seen by eye |\n| --- | --- | --- | --- | --- | --- | --- |");
const right = (r) => { const l = lab[`${r.case}/${r.file}`]; return !!l && l.ok === r.requested && !l.extra && !l.duplicate && l.room; };
const t = { scenes: 0, pieces: 0, a: [0, 0, 0, 0], b: [0, 0, 0, 0] };
for (const f of first.sort((a, b) => order.indexOf(set(a.case)) - order.indexOf(set(b.case)) || a.case.localeCompare(b.case))) {
  const c = fixed.find((r) => r.case === f.case), r = c && score(c) > score(f) ? c : null, end = r ?? f, l = lab[`${end.case}/${end.file}`], l0 = lab[`${f.case}/${f.file}`];
  const s1 = secs[`${f.case}-G1-s1`], s2 = secs[`${f.case}-out-G1-s1.jpg-repair`];
  console.log(`| ${f.case} | ${auto(f)} | ${eye(f)} | ${r ? auto(r) : "not needed"} | ${r ? eye(r) : ""} | ${s1 ?? "–"}${r && s2 ? ` + ${s2}` : ""} | ${[l0?.note && r ? `first: ${l0.note}` : l0?.note, r && l?.note ? `corrected: ${l.note}` : ""].filter(Boolean).join("; ")} |`);
  t.scenes++; t.pieces += f.requested;
  for (const [k, v] of [["a", f], ["b", end]]) { const q = lab[`${v.case}/${v.file}`]; t[k][0] += v.correct; t[k][1] += +v.passed; t[k][2] += q?.ok ?? 0; t[k][3] += +right(v); }
}
const row = (n, x) => `| ${n} | ${x[0]}/${t.pieces} | ${x[1]}/${t.scenes} | ${x[2]}/${t.pieces} | ${x[3]}/${t.scenes} |`;
console.log(`\n| | Pieces (check) | Scenes (check) | Pieces (eye) | Scenes (eye) |\n| --- | --- | --- | --- | --- |\n${row("first picture", t.a)}\n${row("after one correction", t.b)}`);

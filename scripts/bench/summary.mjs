/**
 * Prints the result tables of docs/BENCHMARKS.md from the raw files.
 *   node scripts/bench/summary.mjs <verify.json> <labels.json> [run log]
 * verify.json: output of verify.ts --out. labels.json: what a person counted, {"A-P5/out-G1-s1.jpg": {"ok":5,"wrong":0,"missing":0,"duplicate":0,"extra":0,"room":true,"note":""}}
 */
import { readFileSync, existsSync } from "node:fs";
const [, , autoFile, labelFile, log] = process.argv;
const auto = JSON.parse(readFileSync(autoFile, "utf8"));
const labels = existsSync(labelFile) ? JSON.parse(readFileSync(labelFile, "utf8")) : {};
const secs = {};
if (log) for (const m of readFileSync(log, "utf8").matchAll(/^done (\S+) (\d+)s/gm)) secs[m[1]] = Number(m[2]);
const set = (c) => c.split("-")[1];
const order = ["P1", "P3", "P5", "P5Q", "P8", "F3", "N1", "N2", "N3"];
auto.sort((a, b) => order.indexOf(set(a.case)) - order.indexOf(set(b.case)) || a.case.localeCompare(b.case) || a.file.localeCompare(b.file));
console.log("| Scene | Pieces | Automatic check | By eye: right / wrong / missing / double / added | Room kept (eye) | Seconds (CPU) | Note |\n| --- | --- | --- | --- | --- | --- | --- |");
const sum = {};
const add = (k, o) => { const s = (sum[k] ??= { scenes: 0, autoPass: 0, eyePass: 0, eyeScenes: 0, pieces: 0, autoOk: 0, eyePieces: 0, eyeOk: 0, extraEye: 0, extraAuto: 0, room: 0 }); for (const [n, v] of Object.entries(o)) s[n] += v; };
for (const r of auto) {
  const l = labels[`${r.case}/${r.file}`], id = `${r.case}-${r.file.replace(/^out-|\.jpg$/g, "")}`;
  const bad = r.instances.filter((i) => i.verdict !== "ok").map((i) => `${i.name}: ${i.verdict}`).join(", ");
  console.log(`| ${r.case} ${r.file.replace(/^out-|\.jpg$/g, "")} | ${r.requested} | ${r.passed ? "pass" : "fail"} ${r.correct}/${r.requested}${r.extras.length ? `, ${r.extras.length} added` : ""} | ${l ? `${l.ok} / ${l.wrong} / ${l.missing} / ${l.duplicate} / ${l.extra}` : "–"} | ${l ? (l.room ? "yes" : "no") : "–"} | ${secs[id] ?? "–"} | ${[bad, l?.note].filter(Boolean).join("; ")} |`);
  for (const k of [set(r.case), "all"]) {
    add(k, { scenes: 1, autoPass: +r.passed, pieces: r.requested, autoOk: r.correct, extraAuto: r.extras.length });
    if (l) add(k, { eyeScenes: 1, eyePass: +(l.ok === r.requested && !l.extra && !l.duplicate && l.room), eyePieces: r.requested, eyeOk: l.ok, extraEye: l.extra + l.duplicate, room: +l.room });
  }
}
console.log("\n| Set | Scenes passed (automatic) | Scenes right (eye) | Pieces right (automatic) | Pieces right (eye) | Added or doubled (automatic / eye) |\n| --- | --- | --- | --- | --- | --- |");
for (const k of [...order, "all"]) if (sum[k]) { const s = sum[k]; console.log(`| ${k} | ${s.autoPass}/${s.scenes} | ${s.eyePass}/${s.eyeScenes} | ${s.autoOk}/${s.pieces} | ${s.eyeOk}/${s.eyePieces} | ${s.extraAuto} / ${s.extraEye} |`); }
const ids = new Set(auto.map((r) => `${r.case}-${r.file.replace(/^out-|\.jpg$/g, "")}`));
const t = Object.entries(secs).filter(([k]) => ids.has(k)).map(([, v]) => v).sort((a, b) => a - b); if (t.length) console.log(`\nSeconds per picture on this CPU: median ${t[t.length >> 1]}, range ${t[0]}–${t.at(-1)}`);

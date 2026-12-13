/**
 * Exercises the desktop app's in-app AI setup outside Electron (CI / developer check):
 *   tsx scripts/ai-runtime-check.ts <dataDir> [cpu|cu124] [--start]
 * Fresh dataDir = the same first-launch path a new user's app runs.
 */
import { AiRuntime, detectHardware } from "../src/runtime/ai-runtime";

const dataDir = process.argv[2] ?? ".data/ai-check";
const torch = (process.argv[3] === "cu124" ? "cu124" : "cpu") as "cpu" | "cu124";
const ai = new AiRuntime({ dataDir, appDir: process.cwd() });
console.log(JSON.stringify(detectHardware(dataDir), null, 1));
console.log(JSON.stringify(ai.plan(torch, []), null, 1));
const t = Date.now();
let last = "";
const tick = setInterval(() => {
  const p = ai.status().progress;
  const line = p ? `[${p.step}/${p.steps}] ${p.detail}${p.totalBytes ? ` ${((p.bytes ?? 0) / 1e6).toFixed(0)}/${(p.totalBytes / 1e6).toFixed(0)} MB` : ""}` : "";
  if (line && line !== last) console.log(`${((Date.now() - t) / 1000).toFixed(0)}s ${line}`), (last = line);
}, 5000);
await ai.install({ torch });
clearInterval(tick);
console.log(`install finished in ${((Date.now() - t) / 1000).toFixed(0)} s`);
console.log(JSON.stringify(await ai.verify()));
if (process.argv.includes("--start")) {
  const t2 = Date.now();
  await ai.start();
  console.log(`engine ${ai.status().engine} in ${((Date.now() - t2) / 1000).toFixed(1)} s`, JSON.stringify(await ai.health()));
  await ai.stop();
}

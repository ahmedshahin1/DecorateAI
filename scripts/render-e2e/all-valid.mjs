// TEST 1: a design whose products all have validated 3-D models renders all of them (no partial warning).
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
const [sess, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const st = JSON.parse(readFileSync(sess, "utf8"));
const ctx = await b.newContext({ storageState: st.storage, viewport: { width: 1500, height: 1000 } }); const page = await ctx.newPage();
const t0 = Date.now(); const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
await page.goto(st.url); await page.getByTestId("design-image").waitFor();
const state = async () => page.evaluate(async (u) => (await fetch(u)).json(), page.url().replace(/\/en\/rooms\/([^/?#]+).*/, "/api/rooms/$1/state"));
const edit = async (vid, body) => page.evaluate(async ([v, b]) => (await fetch(`/api/designs/${v}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).status, [vid, body]);
let s = await state();
const bad = (s.current.image_meta.render_products ?? []).filter((p) => p.status === "excluded").map((p) => p.product_id);
for (const pid of bad) { s = await state(); const it = s.current.items.find((i) => i.product_id === pid); if (it) log(`remove ${it.name_snapshot} → ${await edit(s.current.id, { action: "remove", itemId: it.id })}`); }
s = await state(); log(`selected: ${s.current.items.map((i) => `${i.name_snapshot}×${i.quantity}`).join(", ")}`);
const t = Date.now(); await edit(s.current.id, { action: "render", idempotencyKey: `t1${Date.now()}`, style: "products", mode: "3d" });
await page.reload(); await page.waitForTimeout(3000); await page.getByTestId("job-status").waitFor({ state: "hidden", timeout: 1_800_000 });
s = await state(); const m = s.current.image_meta; const d = m.render_diagnostics;
log(`v${s.current.version_number} image=${s.current.image_status} fidelity=${m.fidelity} partial=${m.partial} selected=${d.selected} valid=${d.valid_meshes} rendered=${d.rendered_instances} render=${d.elapsed_ms}ms wall=${Date.now() - t}ms`);
for (const p of m.render_products) log(`   ${p.status} ${p.name} ${p.placed}/${p.quantity}`);
log(`partial banner shown: ${await page.getByTestId("render-partial").count()}`);
await page.screenshot({ path: `${out}.png` }); await b.close();

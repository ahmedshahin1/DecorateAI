// TESTS 6, 7, 4 (and 8 with --reopen) through the real UI + the app's own API from the signed-in page.
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
const [base, photo, out, mode] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const t0 = Date.now(); const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
if (mode === "--reopen") {
  // TEST 8: same account after a full app restart — reopen the project and check the saved picture loads.
  const st = JSON.parse(readFileSync(`${out}-session.json`, "utf8"));
  const ctx = await b.newContext({ storageState: st.storage, viewport: { width: 1500, height: 1000 } }); const page = await ctx.newPage();
  await page.goto(st.url); await page.getByTestId("design-image").waitFor({ timeout: 120_000 });
  const src = await page.getByTestId("design-image").getAttribute("src");
  const ok = await page.evaluate(async (u) => { const r = await fetch(u); return `${r.status} ${r.headers.get("content-type")} ${(await r.arrayBuffer()).byteLength} bytes`; }, src);
  log(`reopened ${st.url}: image ${src} → ${ok}`);
  for (const id of ["fidelity", "render-partial", "versions"]) { const l = page.getByTestId(id).first(); if (await l.count()) log(`${id}: ${(await l.innerText()).replace(/\s+/g, " ").slice(0, 300)}`); }
  await page.screenshot({ path: `${out}-reopen.png` }); await b.close(); process.exit(0);
}
const ctx = await b.newContext({ viewport: { width: 1500, height: 1000 } }); const page = await ctx.newPage();
const waitIdle = async (ms = 3_600_000) => { await page.waitForTimeout(3000); await page.getByTestId("job-status").waitFor({ state: "hidden", timeout: ms }); };
const state = async () => page.evaluate(async (u) => (await fetch(u)).json(), page.url().replace(/\/en\/rooms\/([^/?#]+).*/, "/api/rooms/$1/state"));
const edit = async (vid, body) => page.evaluate(async ([v, b]) => { const r = await fetch(`/api/designs/${v}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; }, [vid, body]);
const render = async () => { const s = await state(); const r = await edit(s.current.id, { action: "render", idempotencyKey: `k${Date.now()}x`, style: "products", mode: "3d" }); await page.reload(); await waitIdle(); return r; };
const summary = async (label) => {
  const s = await state(); const m = Array.isArray(s.current.image_meta) ? s.current.image_meta.at(-1) : s.current.image_meta;
  const d = m?.render_diagnostics ?? {};
  log(`${label}: v${s.current.version_number} image=${s.current.image_status} fidelity=${m?.fidelity ?? "-"} error=${m?.render_error?.kind ?? "-"} selected=${d.selected} valid=${d.valid_meshes} rendered=${d.rendered_instances} elapsed=${d.elapsed_ms}ms`);
  for (const p of m?.render_products ?? m?.render_error?.products ?? []) log(`   ${p.status.padEnd(9)} ${p.name} ${p.placed}/${p.quantity}${p.reason ? " — " + p.reason.slice(0, 90) : ""}`);
  return { s, m };
};
await page.goto(`${base}/en/sign-up`);
await page.fill("#name", "Founder T6"); await page.fill("#email", `t6${Date.now()}@example.com`); await page.fill("#password", "password123");
await page.click('button:has-text("Create account")'); await page.waitForURL("**/projects");
await page.fill("#budget", "35000"); await page.click('button:has-text("Create and open")'); await page.waitForURL("**/rooms/**");
await page.setInputFiles("[data-testid=upload-input]", photo); await page.getByTestId("design-image").waitFor();
await page.fill("[data-testid=chat-input]", "A modern minimalist living room"); await page.click("[data-testid=chat-send]");
await page.getByTestId("product-item").first().waitFor({ timeout: 600_000 }); await waitIdle(); log("design done");
let { s, m } = await summary("initial");
writeFileSync(`${out}-session.json`, JSON.stringify({ url: page.url(), storage: await ctx.storageState() }));
page.on("pageerror", (e) => log(`pageerror ${e.message.slice(0, 200)}`));
page.on("console", (c) => c.type() === "error" && log(`console.error ${c.text().slice(0, 200)}`));

// TEST 6 — replace one product (UI: Cheaper → pick) and change another's quantity; unrelated assets are reused.
const items = s.current.items;
const rendered = (m.render_products ?? []).filter((p) => p.status === "rendered").map((p) => p.item_id);
const swap = items.find((i) => rendered.includes(i.id) && i.design_role !== "wall_art") ?? items[0];
const qty = items.find((i) => i.id !== swap.id && rendered.includes(i.id)) ?? items.find((i) => i.id !== swap.id);
const card = page.getByTestId("product-item").filter({ hasText: swap.name_snapshot }).first();
await card.getByTestId("cheaper-btn").click(); await page.getByTestId("alternatives").waitFor();
const opts = page.getByTestId("pick-alternative"); log(`alternatives for ${swap.name_snapshot}: ${await opts.count()} (3-D ready badges: ${await page.getByTestId("mesh-ready").count()})`);
if (await opts.count()) { await opts.first().click(); await page.waitForTimeout(3000); await waitIdle(); }
s = await state();
const q = s.current.items.find((i) => i.product_id === qty.product_id);
log(`quantity ${q.name_snapshot}: ${q.quantity} → ${q.quantity + 1} → HTTP ${(await edit(s.current.id, { action: "quantity", itemId: q.id, quantity: q.quantity + 1 })).status}`);
const t6 = Date.now(); await render(); log(`TEST 6 render took ${((Date.now() - t6) / 1000).toFixed(1)} s (wall clock incl. queue)`);
({ s, m } = await summary("after replace + quantity"));
await page.screenshot({ path: `${out}-t6.png` });

// TEST 7 — Arrange in 3-D: rotate a piece, save, regenerate.
await page.getByTestId("advanced").evaluate((d) => { d.open = true; });
log(`edit btn disabled=${await page.getByTestId("edit-3d-btn").isDisabled()}`);
await page.getByTestId("edit-3d-btn").click();
const edOk = await page.getByTestId("room-editor").waitFor({ timeout: 180_000 }).then(() => true, async () => { await page.screenshot({ path: `${out}-t7-fail.png` }); return false; });
log(`editor opened: ${edOk}`);
if (edOk) {
await page.waitForTimeout(4000);
const pick = page.getByTestId("editor-pick"); if (await pick.count()) { await pick.selectOption({ index: 1 }).catch(() => {}); }
await page.getByTestId("editor-rotr").click().catch((e) => log(`rotate: ${e.message.slice(0, 80)}`));
await page.getByTestId("editor-rotr").click().catch(() => {});
log(`editor: ${(await page.getByTestId("editor-selected").innerText().catch(() => "?")).replace(/\s+/g, " ")}`);
await page.screenshot({ path: `${out}-t7-editor.png` });
await page.getByTestId("editor-save").click(); await page.waitForTimeout(4000);
s = await state(); log(`after save: v${s.current.version_number} scene_edits=${JSON.stringify(s.current.scene_edits ?? null).slice(0, 160)}`);
await render(); ({ s, m } = await summary("TEST 7 regenerate after arrange"));
await page.screenshot({ path: `${out}-t7.png` });
}
writeFileSync(`${out}-session.json`, JSON.stringify({ url: page.url(), storage: await ctx.storageState() }));

// TEST 4 — only products without a usable 3-D model left: no picture, exact reasons, recovery actions.
s = await state();
const ok = new Set((m.render_products ?? []).filter((p) => p.status !== "excluded").map((p) => p.item_id));
for (const it of s.current.items.filter((i) => ok.has(i.id))) { s = await state(); const cur = s.current.items.find((x) => x.product_id === it.product_id); if (cur) await edit(s.current.id, { action: "remove", itemId: cur.id }); }
s = await state(); log(`left: ${s.current.items.map((i) => i.name_snapshot).join(", ")}`);
await render(); ({ s, m } = await summary("TEST 4 all products fail"));
const err = page.getByTestId("render-error"); if (await err.count()) log(`UI: kind=${await err.getAttribute("data-kind")} "${(await err.innerText()).replace(/\s+/g, " ").slice(0, 300)}" replace-buttons=${await page.getByTestId("replace-excluded").count()}`);
await page.screenshot({ path: `${out}-t4.png`, fullPage: true });
await b.close();

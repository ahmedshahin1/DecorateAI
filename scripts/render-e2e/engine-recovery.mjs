// TEST 9 through the real UI: engine stopped → specific error + recovery buttons → Start engine → Retry → 3-D render.
import { chromium } from "@playwright/test";
import pg from "pg";
const [base, photo, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const page = await b.newPage({ viewport: { width: 1500, height: 1000 } });
const t0 = Date.now(); const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
const waitIdle = async (ms) => { await page.waitForTimeout(3000); await page.getByTestId("job-status").waitFor({ state: "hidden", timeout: ms }); };
const email = `t9${Date.now()}@example.com`;
await page.goto(`${base}/en/sign-up`);
await page.fill("#name", "Owner T9"); await page.fill("#email", email); await page.fill("#password", "password123");
await page.click('button:has-text("Create account")'); await page.waitForURL("**/projects");
const c = new pg.Client(process.env.DATABASE_URL); await c.connect();
await c.query("update profiles set is_platform_admin=true where email=$1", [email]); await c.end();
await page.fill("#budget", "35000"); await page.click('button:has-text("Create and open")'); await page.waitForURL("**/rooms/**");
await page.setInputFiles("[data-testid=upload-input]", photo); await page.getByTestId("design-image").waitFor();
const api = (action) => page.evaluate(async (a) => (await fetch("/api/system/engine", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: a }) })).status, action);
log(`stop engine → HTTP ${await api("stop")}`);
await page.fill("[data-testid=chat-input]", "A modern minimalist living room"); await page.click("[data-testid=chat-send]");
await page.getByTestId("product-item").first().waitFor({ timeout: 600_000 }); await waitIdle(1_800_000); log("design job done (engine stopped)");
const err = page.getByTestId("render-error");
await err.waitFor({ timeout: 60_000 });
log(`error kind=${await err.getAttribute("data-kind")} text="${(await err.innerText()).replace(/\s+/g, " ").slice(0, 300)}"`);
await page.screenshot({ path: `${out}-error.png`, fullPage: true });
await page.getByTestId("engine-start").click();
await page.getByTestId("engine-note").waitFor({ timeout: 300_000 }); log(`note: ${await page.getByTestId("engine-note").innerText()}`);
await page.getByTestId("render-retry").click(); log("retry clicked");
await waitIdle(3_600_000); log("render done");
for (const id of ["render-error", "render-partial", "fidelity"]) { const l = page.getByTestId(id).first(); if (await l.count()) log(`${id}: ${(await l.innerText()).replace(/\s+/g, " ").slice(0, 300)}`); }
await page.getByTestId("advanced").evaluate((x) => { x.open = true; }).catch(() => {}); const d = page.getByTestId("render-diagnostics"); if (await d.count()) { await d.locator("summary").click(); log(`diagnostics: ${(await d.innerText()).replace(/\s+/g, " ").slice(0, 600)}`); }
await page.screenshot({ path: `${out}-after.png`, fullPage: true });
console.log("URL", page.url()); await b.close();

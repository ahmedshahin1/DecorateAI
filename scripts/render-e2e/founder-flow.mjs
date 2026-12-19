// Founder workflow through the real web UI (no mocks). Usage: node founder-flow.mjs <baseUrl> <roomPhoto> <outPrefix>
import { chromium } from "@playwright/test";
const [base, photo, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined }); const page = await b.newPage({ viewport: { width: 1500, height: 1000 } });
const t0 = Date.now(); const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
const waitIdle = async (ms) => { await page.waitForTimeout(3000); await page.getByTestId("job-status").waitFor({ state: "hidden", timeout: ms }); };
await page.goto(`${base}/en/sign-up`);
await page.fill("#name", "Founder Test"); await page.fill("#email", `f${Date.now()}@example.com`); await page.fill("#password", "password123");
await page.click('button:has-text("Create account")'); await page.waitForURL("**/projects");
await page.fill("#budget", "25000"); await page.click('button:has-text("Create and open")'); await page.waitForURL("**/rooms/**");
log(`room ${page.url()}`);
await page.setInputFiles("[data-testid=upload-input]", photo); await page.getByTestId("design-image").waitFor();
await page.fill("[data-testid=chat-input]", "A modern minimalist living room"); await page.click("[data-testid=chat-send]");
await page.getByTestId("product-item").first().waitFor({ timeout: 300_000 }); log("plan ready");
await waitIdle(1_800_000); log("first job done");
await page.fill("[data-testid=chat-input]", "increase the budget to 35000"); await page.click("[data-testid=chat-send]");
await page.waitForTimeout(5000); await waitIdle(1_800_000); log("budget job done");
await page.screenshot({ path: `${out}-1.png`, fullPage: false });
const rb = page.getByTestId("render-btn"); if (await rb.isVisible()) { await rb.click(); log("render clicked"); await waitIdle(3_600_000); log("render done"); }
await page.screenshot({ path: `${out}-2.png`, fullPage: true });
for (const id of ["render-error", "render-partial", "fidelity"]) { const l = page.getByTestId(id).first(); if (await l.count()) log(`${id}: ${(await l.innerText()).replace(/\s+/g, " ").slice(0, 400)}`); }
console.log("URL", page.url());
await b.close();

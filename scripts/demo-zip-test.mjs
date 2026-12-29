/**
 * Uses a running demo the way a client would: account → room photo → brief → products → picture. Prints what happened and
 * saves screenshots. Fails when a step does not work; a busy free AI service is no failure as long as the app says so.
 *   node scripts/demo-zip-test.mjs http://127.0.0.1:3000 <room.jpg> <output folder>      (NO_PICTURE=1: stop before the AI picture)
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
const [base, photo, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined, executablePath: process.env.BROWSER_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
const t0 = Date.now(), log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)} s] ${m}`);
const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) });
const text = (id) => page.getByTestId(id).first().innerText({ timeout: 2000 }).then((s) => s.replace(/\s+/g, " ").slice(0, 400), () => "");
try {
  await page.goto(`${base}/en/sign-up`, { timeout: 180_000 });
  await page.fill("#name", "Demo Test");
  await page.fill("#email", `demo${Date.now()}@example.com`);
  await page.fill("#password", "password123");
  await page.click('button:has-text("Create account")');
  await page.waitForURL("**/projects", { timeout: 180_000 });
  log("account created");
  await page.fill("#budget", "150000");
  await page.click('button:has-text("Create and open")');
  await page.waitForURL(/\/rooms\//, { timeout: 180_000 });
  await page.setInputFiles("[data-testid=upload-input]", photo);
  await page.getByTestId("design-image").waitFor({ state: "attached", timeout: 120_000 });
  log("room photo uploaded");
  await page.fill("[data-testid=chat-input]", "Modern living room with a coffee table, a side table and a planter. Budget 150000 EGP");
  await page.click("[data-testid=chat-send]");
  await page.getByTestId("product-item").first().waitFor({ state: "attached", timeout: 300_000 });
  const names = await page.getByTestId("product-item").evaluateAll((els) => els.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 90)));
  log(`products chosen (${names.length}):\n   ${names.join("\n   ")}`);
  await shot("1-products");
  const allow = page.getByTestId("allow-online-ai");
  await allow.waitFor({ timeout: 60_000 });
  log("the app asks before it sends the photo anywhere");
  if (process.env.NO_PICTURE) { console.log("PASS (picture not asked for)"); await browser.close(); process.exit(0); }
  await allow.click();
  // The old message stays until the job starts.
  await page.getByTestId("job-status").waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => {
    const f = document.querySelector("[data-testid=fidelity]"), e = document.querySelector("[data-testid=render-error]");
    return !document.querySelector("[data-testid=job-status]") && ((f && /checked:|not checked/.test(f.textContent)) || e);
  }, null, { timeout: 420_000 });
  await page.waitForTimeout(1500);
  await shot("2-picture");
  const error = await text("render-error"), checked = await text("fidelity");
  log(error ? `no picture, and the app says why: ${error}` : `picture made and checked: ${checked}`);
  console.log("PASS");
} catch (e) {
  await shot("failure").catch(() => {});
  console.error(`FAIL ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
}
await browser.close();

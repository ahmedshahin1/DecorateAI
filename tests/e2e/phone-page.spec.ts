/**
 * The page a phone gets ("Test on my phone"), in Safari's engine (WebKit) at iPhone size, with its security rules. Simulated: the camera,
 * the floor and the placing belong to a real iPhone. PHONE_BROWSER=chromium runs the same steps where WebKit is not installed.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devices, expect, test } from "@playwright/test";
// @ts-expect-error plain JavaScript
import { buildPhonePage } from "../../scripts/ar/phone-page.mjs";
// @ts-expect-error plain JavaScript
import { servePage } from "../../scripts/phone-test.mjs";

const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices["iPhone 15"]!;
test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, browserName: process.env.PHONE_BROWSER === "chromium" ? "chromium" : "webkit" });

test("iPhone: the 3-D products load at catalog size and offer the checked AR file", async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), "phone-page-"));
  type Product = { id: string; usdz?: string; placement: string; size_cm: { w: number; d: number; h: number } };
  const products = buildPhonePage(dir) as Product[], site = (await servePage(dir)) as { port: number; close: () => void };
  const outside: string[] = [], errors: string[] = [];
  page.on("request", (r) => { if (!r.url().startsWith(`http://127.0.0.1:${site.port}`) && !/^(blob|data):/.test(r.url())) outside.push(r.url()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  // Only Safari on a real iPhone says that it can open AR files; here the page is told so and the link is caught.
  await page.addInitScript(() => {
    const supports = DOMTokenList.prototype.supports, links: string[] = [];
    Object.assign(window, { __links: links });
    DOMTokenList.prototype.supports = function (t: string) { return t === "ar" || supports.call(this, t); };
    HTMLAnchorElement.prototype.click = function () { links.push(`${this.rel} ${this.href}`); };
  });
  try {
    for (const p of [products.find((x) => x.placement === "floor")!, products.find((x) => x.placement === "wall")!]) {
      await page.goto(`http://127.0.0.1:${site.port}/?p=${p.id}&lang=${p.placement === "wall" ? "ar" : "en"}`);
      await page.waitForFunction(() => (document.getElementById("viewer") as unknown as { loaded?: boolean })?.loaded, null, { timeout: 90_000 });
      const size = await page.evaluate(() => { const v = (document.getElementById("viewer") as unknown as { getDimensions(): { x: number; y: number; z: number } }).getDimensions(); return [v.x, v.z, v.y].map((n) => n * 100); });
      [p.size_cm.w, p.size_cm.d, p.size_cm.h].forEach((cm, k) => expect(Math.abs(cm - size[k]!), `${p.id} side ${k}`).toBeLessThan(0.2));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no sideways scrolling").toBe(true);
      await page.screenshot({ path: test.info().outputPath(`${p.id}.png`) });
      await page.locator("#ar").tap();
      await expect.poll(() => page.evaluate(() => (window as unknown as { __links: string[] }).__links.at(-1) ?? "")).toMatch(new RegExp(`^ar .*${p.usdz!.replace(/[.]/g, "\\.")}.*allowsContentScaling=0`));
    }
    expect(outside, "no outside requests").toEqual([]);
    expect(errors, "no page errors").toEqual([]);
  } finally { site.close(); }
});

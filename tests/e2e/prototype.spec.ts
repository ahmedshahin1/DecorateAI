/**
 * Founder acceptance flow: sign up → project → upload → generate → real
 * products + budget → cheaper replacement → new version → re-render →
 * Arabic navigation. Uses the synthetic fixture photo, not customer data.
 */
import { expect, test } from "@playwright/test";

test("customer designs a room with real catalog products", async ({ page }) => {
  await page.goto("/en/sign-up");
  await page.fill("#name", "E2E Customer");
  await page.fill("#email", `e2e${Date.now()}@example.com`);
  await page.fill("#password", "password123");
  await page.click('button:has-text("Create account")');
  await page.waitForURL("**/projects");

  await page.fill("#budget", "60000");
  await page.click('button:has-text("Create and open")');
  await page.waitForURL("**/rooms/**");

  await page.setInputFiles("[data-testid=upload-input]", "tests/e2e/fixtures/room.jpg");
  await expect(page.getByTestId("design-image")).toBeVisible({ timeout: 30_000 });

  // Room size: an estimate until a measured length is typed in; it stays after a reload.
  const size = page.getByTestId("room-size"), source = page.getByTestId("size-source");
  await expect(source).toHaveAttribute("data-source", "estimated");
  await size.locator("summary").click();
  await size.locator("input").first().fill("3.2");
  await size.getByRole("button").click();
  await expect(source).toHaveAttribute("data-source", "confirmed", { timeout: 30_000 });
  await page.reload();
  await expect(source).toHaveAttribute("data-source", "confirmed", { timeout: 30_000 });

  await page.fill("[data-testid=chat-input]", "Modern minimalist living room with natural stone and warm wood, budget 60000");
  await page.click("[data-testid=chat-send]");
  // The first design on a fresh start: the worker still loads and the pages are compiled for the first time.
  await expect(page.getByTestId("product-item").first()).toBeVisible({ timeout: 240_000 });
  await expect(page.getByTestId("job-status")).toBeHidden({ timeout: 120_000 });
  const subtotal1 = await page.getByTestId("subtotal").textContent();
  expect(subtotal1).toMatch(/EGP|\$/);

  // A product that is already the cheapest of its type says so; the first one with a cheaper option is replaced.
  const cheaper = page.getByTestId("cheaper-btn"), pick = page.getByTestId("pick-alternative").first(), none = page.getByTestId("no-alternatives");
  for (let k = 0; k < (await cheaper.count()); k++) {
    await cheaper.nth(k).click();
    await expect(pick.or(none)).toBeVisible({ timeout: 30_000 });
    if (await pick.isVisible()) break;
    await expect(none).toContainText("already the cheapest");
    await page.keyboard.press("Escape");
  }
  await pick.click();
  await expect(page.locator("[data-testid=versions] li")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("render-btn")).toBeVisible();
  await page.getByTestId("render-btn").click();
  await expect(page.getByTestId("job-status")).toBeHidden({ timeout: 120_000 });

  await page.getByTestId("lang-switch").click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl", { timeout: 30_000 });
});

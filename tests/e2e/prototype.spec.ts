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
  await expect(page.getByTestId("design-image")).toBeVisible();

  await page.fill("[data-testid=chat-input]", "Modern minimalist living room with natural stone and warm wood, budget 60000");
  await page.click("[data-testid=chat-send]");
  await expect(page.getByTestId("product-item").first()).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId("job-status")).toBeHidden({ timeout: 120_000 });
  const subtotal1 = await page.getByTestId("subtotal").textContent();
  expect(subtotal1).toMatch(/EGP|\$/);

  await page.getByTestId("cheaper-btn").first().click();
  await page.getByTestId("pick-alternative").first().click();
  await expect(page.locator("[data-testid=versions] li")).toHaveCount(2);
  await expect(page.getByTestId("render-btn")).toBeVisible();
  await page.getByTestId("render-btn").click();
  await expect(page.getByTestId("job-status")).toBeHidden({ timeout: 120_000 });

  await page.getByTestId("lang-switch").click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
});

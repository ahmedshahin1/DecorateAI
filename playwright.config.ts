import { defineConfig } from "@playwright/test";

/**
 * Critical-path E2E. Expects the stack running (`pnpm dev`) with the worker
 * using IMAGE_PROVIDER=mock so CI never calls a paid or rate-limited API.
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 420_000,
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000", viewport: { width: 1400, height: 1000 }, launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {} },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : { command: "node scripts/dev.mjs", url: "http://localhost:3000/en", reuseExistingServer: true, timeout: 300_000, stdout: "pipe", env: { IMAGE_PROVIDER: "mock" } },
});

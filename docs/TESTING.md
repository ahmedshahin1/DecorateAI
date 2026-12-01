# Testing

- `pnpm test` — Vitest: unit (budget math, money parsing, rules EN/AR, planner, AI output validation, import helpers,
  SSRF guard) + integration on an in-memory PGlite (tenant isolation, retrieval filters, job idempotency/atomic claim,
  credit reserve/finalize/release/limit, version immutability and price snapshots). No network, no AI costs.
- `pnpm test:e2e` — Playwright full customer flow against `pnpm dev` with `IMAGE_PROVIDER=mock` (DEMO-labelled).
  If the bundled browser is missing, set `PW_CHROMIUM_PATH` to a Chromium binary.
- CI: `.github/workflows/ci.yml` runs typecheck, lint, unit/integration tests and build. No secrets, no paid calls.

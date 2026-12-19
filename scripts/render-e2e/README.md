# Real render tests (no mocks)

Drive the running app (`pnpm dev`, local engine installed in-app) through its real UI with Playwright.
Set `CHROMIUM_PATH` if Playwright's own browser is not installed. Room photo: any JPEG of an empty room.

| Script | Spec test |
| --- | --- |
| `founder-flow.mjs <url> <photo> <out>` | 1/3/5 — sign up, plan, budget change by chat, 3-D render |
| `engine-recovery.mjs <url> <photo> <out>` | 9 — engine stopped → specific error → in-app Start → Retry (needs `DATABASE_URL` to make the test account the owner) |
| `edits-failures-reopen.mjs <url> <photo> <out>` | 6/4 — replace + quantity; only failing products left; writes `<out>-session.json` |
| `edits-failures-reopen.mjs <url> <photo> <out> --reopen` | 8 — reopen the project after restarting the app |
| `arrange-3d.mjs <out>-session.json <out> <photo>` | 7 — Arrange in 3-D, rotate, save, regenerate |
| `all-valid.mjs <session.json> <out>` | 1 — leave only products with validated models; no partial warning |

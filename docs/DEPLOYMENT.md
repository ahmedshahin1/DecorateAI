# Deployment

All options are free. Nothing here enables billing.

## Desktop app (built by GitHub Actions)
`.github/workflows/desktop.yml` builds Windows (.exe installer + .zip), macOS (.dmg) and Linux (.AppImage) on GitHub's
free runners and attaches them to a GitHub Release (tag `v<version>-build.<run>`, so earlier builds stay available
for rollback; `SHA256SUMS.txt` attached). Trigger: push to `claude/**`/`main`, a tag `v*`, or run it manually.
Job `e2e-windows` installs the Windows installer silently on a clean runner and runs `scripts/desktop-e2e.mjs`
(setup wizard with real downloads, account, Settings, 3-D Assets, design + 3-D render, editor, exports, quit); its
result is written into the release notes and its report/screenshots are the `desktop-e2e-windows` artifact.
The installers are not code-signed (no paid certificate): Windows SmartScreen asks "More info → Run anyway".
Only a build whose Windows test passed becomes the "latest" release; any other build is published as a pre-release.
Runs on the same branch queue (one at a time) so the long Windows test is not cancelled by a newer push. On a test
failure the job log shows the failing window's URL and text and the last 200 lines of the app log.
Processes (desktop): Electron main (window, IPC, database, offscreen 3-D renderer) starts three children — the web
server (`runtime/web-entry.cjs`), the worker (`runtime/worker-entry.cjs`, restarted if it dies) and the AI engine
(Python). Each child exits when the app's stdin pipe closes, so none outlive a closed or crashed app.
Layout: `desktop/main.cjs` (Electron shell) + `resources/app-bundle` = `desktop/stage` (Next standalone server in `web/`,
runtime bundle (`runtime.cjs`, `worker-entry.cjs`, `web-entry.cjs`) + PGlite/sharp/pg in `runtime/`, SQL, local-AI sources). User data: the OS app-data folder
(`%APPDATA%/Decorate AI/data` on Windows). Local build: `pnpm desktop:dist`.

## Website (Docker / Hugging Face Space)
`Dockerfile` = app bundle + Python CPU engine + models (~6 GB image). Runs `runtime/server-entry.cjs` on port 7860.
- Hugging Face Space (free CPU), automatic: add the GitHub repository secret `HF_TOKEN` (Hugging Face token with
  "write" access). `.github/workflows/website.yml` then publishes on every push; the Space builds the Dockerfile.
  Manual alternative: `HF_TOKEN=<write token> python deploy/hf-space/deploy.py [name]`.
  Free Spaces have no persistent disk: data resets on restart (use a persistent volume or Supabase for production).
- Any Docker host: `docker build -t decorate-ai . && docker run -p 7860:7860 -v decorate-data:/data decorate-ai`.

## Production later (requires founder approval)
Vercel (web) + Supabase (Postgres/Auth/Storage) + an always-on worker host. Apply `supabase/migrations/*`, `seed.sql`,
then `supabase/rls/policies.sql`; swap `src/server/auth/session.ts` for Supabase SSR auth and `lib/storage.ts` for
Supabase Storage signed URLs. `NODE_ENV=production` refuses mock AI and requires a real `AUTH_SECRET`.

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

## Phone test page (3-D / AR), free, no app code
**Without any hosting (try this first):** double-click `Test on my phone.cmd` on the Windows computer, type your e-mail address, scan the code with
the phone and enter the PIN Cloudflare sends you. Only the 3-D page and the approved product models are shared, only with the addresses you
type, and only while the window is open. The first start asks before it downloads Cloudflare's free program (55 MB, checksum verified).
Status: the script is tested with a stand-in for that program; the real connection and the AR start on an iPhone are **not verified yet**.
Android's own AR viewer loads the model outside the browser and has no PIN, so on Android the in-browser AR is used.

`pnpm ar:phone-page` makes `dist-zip/decorate-ai-phone-page.zip` (24 MB): the 3-D viewer and the approved product models, nothing else, with
rules that keep search engines and outside scripts away. It is not published anywhere yet: the founder decides where.
- **Cloudflare Pages** (free): dashboard → Workers & Pages → Create → Pages → upload the zip. For a private page switch on an Access policy
  with the testers' e-mail addresses. No token, no GitHub access needed. Android's own AR viewer opens the model without the browser's login, so
  with Access switched on only the in-browser AR can work there (to be tried on a real phone).
- **Hugging Face static Space** (free, always public): create a Space of type "Static" and upload the files of the folder.
Afterwards put the address into `public/view3d/config.json` (`phone_url`): the QR code in the app then opens the same product on the phone.
Without hosting: a `.usdz` file sent to an iPhone (Files, mail, AirDrop) opens in AR at its real size.

## Restricted online test of the whole app (Docker)
`Dockerfile` = app bundle, `runtime/server-entry.cjs` on port 7860 (`--build-arg WITH_LOCAL_AI=1` adds the optional ~5 GB engine).
`docker build -t decorate-ai . && docker run -p 7860:7860 -v decorate-data:/data -e INVITE_CODES=… -e HF_TOKEN=… decorate-ai`
- `INVITE_CODES`: comma-separated, at least 8 characters each. Without it nobody can open an account. The first code is the owner's: only with it
  can an address in `ADMIN_EMAILS` become an administrator.
- `DAILY_JOBS_PER_USER` (10) and `DAILY_JOBS_TOTAL` (50): designs and pictures in 24 hours. The free AI quota (about 7 pictures a day) ends earlier.
- `HF_TOKEN`: server-side only, "read" is enough. Projects, photos and accounts live in `/data`: a host without a permanent disk loses them.
- Hosting: Hugging Face now needs a paid plan for Docker Spaces, Vercel's free plan forbids commercial use. No free host was found that fits, so
  the full app is not online. See `STATUS.md`.

## Production later (requires founder approval)
Vercel (web) + Supabase (Postgres/Auth/Storage) + an always-on worker host. Apply `supabase/migrations/*`, `seed.sql`,
then `supabase/rls/policies.sql`; swap `src/server/auth/session.ts` for Supabase SSR auth and `lib/storage.ts` for
Supabase Storage signed URLs. `NODE_ENV=production` refuses mock AI and requires a real `AUTH_SECRET`.

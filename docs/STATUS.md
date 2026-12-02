# Status — 2026-12-02

**Stage:** working AI prototype with REAL free AI end-to-end (verified 2026-12-02):
free LLM planner (Pollinations keyless) + AI render of the uploaded room photo (local LCM-Dreamshaper +
ControlNet engine; Hugging Face FLUX Kontext / Qwen-Image-Edit Spaces first when quota allows). $0 spent.

## Works now (verified)
- Sign up / sign in (local auth), customer / designer / merchant account types, admin via `ADMIN_EMAILS`.
- Real catalog: 386 Shaheen Farouk Designs products, 875 variants, images, USD prices, dimensions parsed
  from size variants, imported from the store's public WooCommerce Store API (`pnpm catalog:import:sfd`).
- Projects → rooms → private photo upload (decoded, EXIF stripped, re-encoded, thumbnails).
- Chat → background job → brief → SQL-filtered retrieval → plan (LLM if configured, else rules) →
  integer budget enforcement → version + items with price snapshots → render job.
- Edits: cheaper / premium / replace / variant / quantity / remove / add (chat or buttons), each a new version;
  image marked stale until "Update visualization". Version history, compare before/after, share links + revoke.
- Credits: reserve → finalize / release, idempotency keys, 2 concurrent jobs per user, monthly allowance.
- Merchant dashboard (scoped), store sync button, analytics events; admin (approve merchants, manual plans, jobs).
- Arabic (RTL) + English UI.

## Verification (this session)
- `pnpm typecheck` ✔ · `pnpm lint` ✔ (warnings only) · `pnpm test` ✔ 25/25 (unit + integration on PGlite)
- `pnpm test:e2e` ✔ 1/1 full customer flow (image provider = mock, labelled DEMO)
- `pnpm build` ✔

## Real-AI verification (2026-12-02)
- Chat request → free LLM brief + plan (`plan.planner = llm:openai-fast`) in ~3–7 s → 3–7 real products in budget.
- Render via the failover chain: HF Spaces answered "ZeroGPU quota exceeded" for this shared cloud IP →
  local engine rendered the room photo (door/window/floor kept) in ~65–110 s on a 4-core CPU.
- Chat "replace … cheaper" → new version, total recalculated → "Update visualization" → new AI render.

## Delivery (2026-12-02)
- Desktop app: packaged Linux build launched here under a virtual display → full flow inside the app window
  (sign-up → upload → free LLM plan, 5 products → AI room render). Windows/macOS installers are built by GitHub Actions.
- Website: the staged production bundle runs as a server (`runtime/server-entry.cjs`) and passed the full flow on a
  fresh data folder (catalog auto-import, LLM plan, chat swap, re-render). Dockerfile + HF Space deploy script added.

- Installers published: https://github.com/ahmedshahin1/DecorateAI/releases (Windows .exe/.zip, macOS arm64 .dmg,
  Linux .AppImage), built by `.github/workflows/desktop.yml`, which smoke-tests the bundle on each OS before packaging.
- Website: `.github/workflows/website.yml` publishes to a free Hugging Face Space once the `HF_TOKEN` repo secret exists.

## Limits
- HF free GPU quota is per IP/day (more with a free HF token); the chain falls through to the local engine.
- Keyless Pollinations text: 16k-char requests, spacing between calls (client waits/retries), no vision.
- Local engine quality is good for concepts but product look is approximated from catalog text
  (materials/colours), not copied from product photos. Unlisted items (e.g. a sofa) may appear and are labelled.
- Code is pushed to branch `claude/happy-shannon-qkd6l6` on GitHub (not merged to main yet).
- Supabase RLS policies written but untested on Supabase. Prices are USD as published (no conversion).

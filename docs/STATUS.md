# Status — 2026-12-01

**Stage:** working development prototype (Milestones 0–5 core paths done; 6 partial; 7 partial).
A *fully integrated AI MVP* additionally needs a free provider key configured and verified (see Blockers).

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

## Blockers / limits
- **Live image generation not verified here**: the keyless Pollinations endpoint returned 402/503
  (1 image / 45 s per IP, shared cloud IP). Code path implemented with wait-and-retry. Room-preserving
  renders need a **free** Pollinations account key (`IMAGE_PROVIDER=pollinations`) — not yet tested with a key.
- **LLM planner/vision not verified with a key** (none available, $0 rule). Rules planner is used meanwhile.
- No GPU on the build machine; the founder's Windows PC was not reachable, so local SDXL/FLUX was not evaluated.
- Supabase RLS policies are written (`supabase/rls/`) but not yet applied/tested on a Supabase project.
- Catalog prices are USD as published; no EGP conversion (by rule).

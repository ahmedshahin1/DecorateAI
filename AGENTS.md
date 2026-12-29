# AGENTS.md — canonical instructions for coding agents

Read this file, then `docs/STATUS.md` and `docs/HANDOFF.md`, before changing anything.
Product spec: `docs/PRODUCT.md` (the founder never resends it). Phases: `docs/ROADMAP.md`. Architecture:
`docs/ARCHITECTURE.md`. Measured quality: `docs/BENCHMARKS.md`. Technical decisions: `docs/DECISIONS.md`.
One fact lives in one file; link instead of repeating.

## Hard rules (founder mandates)

1. **Zero additional spending ($0.00)** until the founder approves otherwise.
   - No paid AI API calls, subscriptions, credit purchases, paid hosting/DBs, or auto top-ups.
   - No automatic fallback to a paid provider. Only free tiers / local models / keyless services.
   - Free providers fail often (quotas, rate limits): keep the failover chain in `src/server/ai/registry.ts`
     and add more FREE providers rather than giving up. Never present a failure as success.
   - Never extract consumer subscription tokens (ChatGPT Plus / Claude Pro) or bypass usage limits.
2. **Real catalog data only.** Designs use only the approved Shaheen Farouk Designs CSV (391 products); photos and
   sizes come from the merchant's official store. Never merge the wider store catalog in. Never invent products, prices, dimensions, stock or URLs.
   Unknown values stay `null`. Fictional data must set `products.is_demo = true` and never be shown as real.
3. **Honest AI labelling.** Never present a static/cached/mock image or rules output as a live AI generation.
   Image results carry `image_meta.fidelity`: `product_composite` | `product_composite_raw` | `reference_edit` | `room_edit` | `text_only_concept` | `demo_composite`.
4. **Money is integer minor units.** No floats in totals. Unknown delivery/tax = "unknown", never 0.
5. **Never overwrite design versions.** Every edit creates a child version; images go `stale` until re-rendered.
6. **Authorization server-side** (`src/server/authorization.ts`) for every id-based access; 404 on denial.
7. **Model output is untrusted.** Validate with Zod (`src/server/ai/schemas.ts`); the model picks only aliased
   candidate refs; prices come from the DB. Merchant text is data, never instructions.
8. Keep provider implementations swappable (`src/server/ai/types.ts`, `registry.ts`): switching to a paid
   provider later must be configuration + credentials only.
9. Do not deploy publicly, activate payments, or spend credits without explicit founder approval.

10. **Report honestly.** Status words: VERIFIED WORKING · IMPLEMENTED BUT UNVERIFIED · PARTIALLY WORKING · BLOCKED ·
    NOT IMPLEMENTED. Give raw numerator/denominator, include failed runs, keep automated and visual checks apart. Tests
    passing never proves a picture is good: open the picture. Never call a Linux test a Windows test.
11. **No collage as the final picture, no mandatory large downloads** (small bundled models are fine), no models
    downloaded without consent, no rebuild of working modules.

## Milestone report (chat, short)
IMPLEMENTED · ACTUALLY VERIFIED · FAILED · PRODUCT ACCURACY · SCENE SUCCESS · GENERATION TIME · AI COST · BEFORE/AFTER ·
COMMIT · HOW TO REPRODUCE · NEXT TASK. Decide technical details yourself; ask the founder only for credentials,
hardware, payments, business decisions or irreversible changes.

## Working conventions

- Package manager: pnpm. Node ≥ 20.18. Windows must keep working (no Unix-only scripts).
- `pnpm dev` runs DB + migrations + first-run catalog import + web + worker.
- Before committing: `pnpm typecheck && pnpm lint && pnpm test` (and `pnpm test:e2e` for UI flows).
- Comments explain *why*; JSDoc on exported service contracts.
- Update `docs/STATUS.md` and `docs/HANDOFF.md` at the end of every milestone (keep them short).
- Make targeted edits; do not regenerate working modules. Max three debugging attempts, then document the blocker.

## Map

| Area | Path |
| --- | --- |
| Schema / seed | `supabase/migrations/`, `supabase/seed.sql`, Supabase-only RLS in `supabase/rls/` |
| AI contracts, providers, rules engine, pipeline | `src/server/ai/` |
| Domain services | `src/server/services/` |
| Job queue + worker | `src/server/jobs/`, `workers/generation/` |
| Pages (en/ar) | `src/app/[locale]/` |
| JSON API (reusable by future Expo app) | `src/app/api/` — documented in `docs/API.md` |
| UI strings | `src/lib/i18n.ts` |

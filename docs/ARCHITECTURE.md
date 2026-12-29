# Architecture

Modular monolith (Next.js App Router) + one separately runnable worker, sharing PostgreSQL.

```
Browser ──► Next.js pages (src/app/[locale]) ──► server services (src/server/services)
        └─► JSON API (src/app/api) ───────────┘        │
                                                       ▼
                                   PostgreSQL (PGlite locally / Supabase later)
                                                       ▲
Worker (workers/generation) ── claims generation_jobs ─┘──► AI providers (src/server/ai/providers)
```

- **Auth/authorization**: `src/server/auth/*`, `src/server/authorization.ts` (owner / org-member checks, 404 on denial).
- **AI layer**: `types.ts` (contracts + capabilities) → `registry.ts` (env-selected providers) → `orchestration/pipeline.ts`
  (stages A–I) and `orchestration/planner.ts` (LLM or rules planning, budget enforcement). `rules.ts` = EN/AR parser.
- **Editing**: `services/editing.ts` turns a classified intent into validated commands; never lets a model run code/SQL.
- **Jobs**: `server/jobs/queue.ts` (claim/lease/retry/idempotency + credits), `server/jobs/worker.ts` (loop).
- **Storage**: `lib/storage.ts` private files under `STORAGE_DIR`, served only by authorised routes.
- **Security**: `lib/safe-fetch.ts` (https-only, allow-lists, private-IP block, redirect re-checks), Zod on all inputs,
  HTML stripped from merchant text, uploads decoded + re-encoded.
- **i18n**: `/en` and `/ar` routes, `lib/i18n.ts`, `dir=rtl` for Arabic, locale-aware money formatting.

## From a request to a picture (six engines)

| Step | Engine | Code | In → out |
| --- | --- | --- | --- |
| 1 | Understanding | `ai/rules.ts`, `ai/orchestration/planner.ts` | text (EN/AR) → rooms, roles, quantities, budget, style |
| 2 | Product intelligence | `services/catalog.ts`, `catalog/*`, `ai/product-refs.ts` | roles → approved variants with price, size, clean photo |
| 3 | Budget | `ai/budget-optimizer.ts` | variants + budget → exact selection, or an honest "does not fit" |
| 4 | Room intelligence | `ai/room-geometry.ts` | photo → floor, camera, scale + confidence, plain wall, doors |
| 5 | Layout | `ai/placement.ts`, `ai/plan-render.ts` | products in cm + room → positions; drawn plan |
| 6 | Visualisation | `ai/guided-render.ts`, `ai/providers/*` | drawn plan + product photos → photo; local corrections and edits |
| 7 | Verification | `ai/verify-render.ts` | photo vs plan → state of every piece, added objects, room kept |

- `ai/orchestration/pipeline.ts` connects the steps, saves the picture with its layout and verdicts, and never replaces a
  valid picture with a failed one. Image services are chosen in `ai/registry.ts`; the token stays on the server.
- Step 6 only draws. Identity, price, quantity, size and position come from steps 1–5.
- 3-D/AR: `lib/glb.ts`, `scripts/ar/build.ts` → `public/view3d` (static page + models + `products.json`), linked from the catalog
  and from a design (`lib/view3d.ts`: only when the chosen size is exactly the modelled one).
- Optional 3-D render (local meshes, `local-ai/`, `ai/render3d/`): advanced, never needed.
- Benchmark: `scripts/bench/` (cases, own-CPU runner, checks). Results: `BENCHMARKS.md`.

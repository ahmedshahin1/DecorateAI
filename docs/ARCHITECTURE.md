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

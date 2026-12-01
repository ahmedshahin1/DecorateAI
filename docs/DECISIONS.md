# Decisions (ADR log)

1. **PGlite + socket server for local Postgres** instead of Docker/Supabase CLI — zero install on Windows, real
   Postgres SQL so migrations move to Supabase unchanged. PGlite serialises connections: no AI/network I/O inside transactions.
2. **Local session auth (scrypt + hashed session tokens)** for the $0 local prototype. `profiles.id` is designed to equal
   `auth.users.id` on Supabase; only `src/server/auth/session.ts` changes. RLS for Supabase lives in `supabase/rls/`.
3. **Catalog source = WooCommerce Store API** (public, read-only, official store; founder-authorised). Prices are integer
   minor units, USD as published; no FX conversion. Missing data stays null.
4. **Provider-independent AI**: one OpenAI-compatible text/vision provider covers Pollinations, Gemini (free tier) and
   Ollama; image providers: Pollinations reference editing (free key), Pollinations keyless (text-only, labelled), demo composite (tests).
   No paid fallback exists.
5. **Rules engine** (EN/AR keyword parsing + deterministic budget-aware planner) is the zero-key path and LLM safety net.
6. **Model picks aliases (P1V2)** from a ≤60-item candidate set; ids/prices mapped and validated server-side.
7. **Render failure keeps the plan** (image_status=failed) and refunds credits; edits mark images `stale` instead of pretending.
8. **Postgres job queue** (SKIP LOCKED claim, leases, idempotency keys) + separate worker process; no Redis.
9. **Next.js 15.5** (maintained backport line) over 16.x to stay on well-known APIs; TypeScript 5.9 (not the 7.x native port).

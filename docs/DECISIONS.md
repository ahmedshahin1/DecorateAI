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
10. **Free failover chain instead of one provider** (2026-12-02): keyless/free services rate-limit per IP, so images
    go Pollinations-edit(key) → HF FLUX Kontext → HF Qwen-Edit → local engine → keyless text-to-image, with
    per-provider cooldowns. Text: configured LLM → keyless Pollinations → rules.
11. **Local engine = LCM-Dreamshaper v7 (MIT) + ControlNet Canny v1.1 (OpenRAIL)** in a small FastAPI server:
    runs on CPU with no account; canny edges of the room photo keep architecture. Tuned: strength 0.95,
    control 0.6 until 60% of steps, 6 LCM steps, guidance 1.8. Rejected: SDXL-Turbo (licence/size), FLUX locally (VRAM).
12. **Model output is clipped, not rejected** (Zod transforms): free models return long strings; dropping a valid plan for that was wrong.
13. **Real-product composite renders** (update 4): text prompts cannot reproduce a specific SKU, so renders paste the
    merchant's own photos (BiRefNet-lite cut-outs, MIT) into the room photo at real sizes; AI is limited to blending
    light, and product pixels are restored afterwards. Honest by construction; works even with no AI service.

# Handoff

**Current milestone:** prototype hardening (M6/M7). Branch `claude/happy-shannon-qkd6l6`.

**Exact next task:** founder creates a free key at https://enter.pollinations.ai → put it in `.env.local`
(`IMAGE_PROVIDER=pollinations`, `POLLINATIONS_API_KEY`, `LLM_BASE_URL=https://gen.pollinations.ai/v1`,
`LLM_API_KEY`, `LLM_MODEL=openai`) → run one generation → confirm `image_meta.fidelity=reference_edit`
and that the planner label shows the LLM. Fix any request-shape mismatch in
`src/server/ai/providers/image.ts` / `openai-compatible.ts`.

**Then:** CSV catalog import (template, preview, row validation), merchant product editing UI,
pgvector semantic ranking, Supabase migration (apply `supabase/rls/`, swap `server/auth/session.ts`).

**Key files changed:** everything (initial build). Start at `AGENTS.md`, `src/server/ai/orchestration/pipeline.ts`,
`src/server/services/editing.ts`, `src/components/workspace/workspace.tsx`.

**Known bugs:** none open. Keyless image tier is unreliable by nature (rate limits) — failures keep the plan and refund credits.

**Credentials needed (all free):** Pollinations account key and/or Gemini AI Studio key. Nothing paid.

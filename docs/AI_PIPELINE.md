# AI pipeline

Executed by the worker for `design` jobs (`src/server/ai/orchestration/pipeline.ts`):

| Stage | Implementation | Without keys |
| --- | --- | --- |
| A Input | upload route: size, decode, EXIF orientation + strip, re-encode, thumbnail | same |
| B Room analysis | vision LLM, cached per room photo (`rooms.room_analysis_image_id`) | skipped |
| C Brief | LLM → `DesignBriefSchema`; typed numbers always from the deterministic parser | rules (EN/AR) |
| D Retrieval | SQL filters (approved, merchant active, market, currency, price, stock, role) + full-text rank; ≤6/role | same |
| E Planning | LLM picks aliased refs (P3V2) only; mapped + validated | deterministic budget-aware planner |
| F Budget | integer swap/downgrade/drop until within budget; delivery/tax "unknown" | same |
| G Render | room photo + product photos → Pollinations edit (`reference_edit`) | keyless text-to-image (`text_only_concept`, room NOT used) |
| H Validation | ids from DB, price snapshots, budget summary saved in `validation` | same |
| I Persistence | version, items, plan, brief, provider/model/fidelity, warnings | same |

Chat edits (`services/editing.ts`): intent → one of 12 actions → server command → new version (image `stale`).
Region editing: not supported by the configured model (no masks) — the assistant says so and offers a full re-render.
Cost control: credit reserve before work, finalize on success, release on failure/refund; idempotency keys; 2 active
jobs per user; retries only for transient errors (max 2 attempts); room analysis cached; candidate set capped.
Free providers: Pollinations (key: free account), Gemini API free tier (OpenAI-compatible endpoint), Ollama (local).

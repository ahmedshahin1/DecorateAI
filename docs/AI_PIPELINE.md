# AI pipeline

Executed by the worker for `design` jobs (`src/server/ai/orchestration/pipeline.ts`):

| Stage | Implementation | Without keys |
| --- | --- | --- |
| A Input | upload route: size, decode, EXIF orientation + strip, re-encode, thumbnail | same |
| B Room analysis | vision LLM, cached per room photo (`rooms.room_analysis_image_id`) | skipped |
| C Brief | LLM (keyless Pollinations by default) → `DesignBriefSchema`; typed numbers from the parser | rules (EN/AR) |
| D Retrieval | SQL filters (approved, merchant active, market, currency, price, stock, role) + full-text rank; ≤6/role | same |
| E Planning | LLM picks aliased refs (P3V2) only; mapped + validated | deterministic budget-aware planner |
| F Budget | integer swap/downgrade/drop until within budget; delivery/tax "unknown" | same |
| G Render | free chain: HF FLUX Kontext / Qwen-Edit Spaces → local engine (`room_edit`, room photo used) | keyless text-to-image last (`text_only_concept`) |
| H Validation | ids from DB, price snapshots, budget summary saved in `validation` | same |
| I Persistence | version, items, plan, brief, provider/model/fidelity, warnings | same |

Chat edits (`services/editing.ts`): intent → one of 12 actions → server command → new version (image `stale`).
Region editing: not supported by the configured model (no masks) — the assistant says so and offers a full re-render.
Cost control: credit reserve before work, finalize on success, release on failure/refund; idempotency keys; 2 active
jobs per user; retries only for transient errors (max 2 attempts); room analysis cached; candidate set capped.
Free providers: Pollinations (key: free account), Gemini API free tier (OpenAI-compatible endpoint), Ollama (local).

Image prompts are built from real catalog attributes (role + materials + colours + size), in two styles:
instruction (editing models) and descriptive (diffusion). See `buildRenderPrompts` in `pipeline.ts`.
Local engine API: `local-ai/server.py` (`/health`, `/render`), localhost only.

## Real-product renders (default, since update 4)
Stage G now shows the merchant's ACTUAL products instead of AI-invented furniture:
1. `ai/cutout.ts` — for each item, scores the product's photos (plain studio backgrounds first; dimension drawings
   and logos skipped), cuts the product out with **BiRefNet-lite** (MIT, ONNX via onnxruntime-node, CPU, no Python),
   keeps the main object, caches the result per photo. Model (224 MB) downloads once; prefetched at app start.
2. `ai/compose.ts` — finds the floor/wall line, derives px/cm from a 270 cm wall, sizes each product from its real
   dimensions (variant label → product → typical size; height first), simple perspective, designer slots (coffee table
   centre, side tables flanking it, lamps/plants framing, pendant from the ceiling, wall items on the wall), soft shadows.
3. Blending — the free image chain gets `mode: "harmonize"` (FLUX Kontext / Qwen Edit / local engine at low strength;
   text-only providers skip). Then `reapplyProducts` restores the exact product pixels when the AI kept positions.
4. No AI available → the composed photo is used as is (`product_composite_raw`). Labels: `product_composite(_raw)`.
"AI concept" (previous behaviour, illustrative furniture) remains available as a second button.

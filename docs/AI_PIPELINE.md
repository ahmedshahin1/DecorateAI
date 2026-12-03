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

### Update 5 — instance-aware, room-aware placement
- `ai/detect.ts`: **Grounding DINO tiny** (Apache-2.0, ONNX via transformers.js, CPU, ~204 MB once). For each product
  photo it detects the product type ("a side table", "a floor lamp"…) and picks ONE instance (a box that contains
  several similar boxes is a group → best member); products named "… Set" keep all pieces. Photos are ranked by
  detection confidence, plain background and whether the product is cut off. The crop is then cut out by BiRefNet.
  Lifestyle photos are therefore usable, so far fewer products are skipped.
- Room understanding: the same detector finds doors, windows and existing furniture in the client's photo.
- `ai/compose.ts`: collision-aware search for free floor near designer spots (no overlaps, doorways kept clear,
  existing furniture avoided), side tables flank the coffee table, wall items avoid windows/doors, items on tables
  drawn on the table top, product colour/brightness matched to the room's light.
- Blending: GPU editing models (FLUX Kontext / Qwen Edit / Pollinations) **redraw the whole scene** from the composed
  photo (perspective, contact, light) and their result is kept; the CPU engine only lightens and exact product
  pixels are restored. Any listed product that still can't be shown gets a "Not in picture" badge.

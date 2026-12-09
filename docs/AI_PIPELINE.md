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

### Update 6 — product placement pipeline (quantity-, size- and room-aware)
Replaces the slot-based compositor. All local, all free (CPU, ONNX); no paid service is used or needed.

| Stage | File | What it does |
|---|---|---|
| A. Product references | `ai/product-assets.ts` (+ `ai/sam.ts`, `ai/detect.ts`, `ai/cutout.ts`) | Every product photo is **classified** — `isolated`, `staged_scene` (other objects around it), `multiple_instances` (several pieces of the same type), `set` (pieces sold together), `no_target`. ONE piece is chosen (the piece whose proportions match the requested variant, unoccluded, not cut off), segmented by **SAM ViT-B** from point prompts (top-band points for legged furniture, negative points on the floor below it and on other objects), and its edges refined by **BiRefNet** (full model by default; `LOCAL_AI_QUALITY=balanced` → lite) only where both agree. Confidence (detector score, mask/box fit, occlusion, cut-off, shape vs catalog) → status `ready` (≥0.55) / `ambiguous` (≥0.35) / `unusable`. Stored in `product_assets` + PNGs under `storage/product-assets/` (cached per photo and pipeline version). Two passes: all photos fast, then edge refinement of the chosen one only. |
| B. Sizes | `catalog/product-dims.ts` | Variant label → product columns → typical size (labelled approximate). W/L/D/Dia/H in mm/cm/m/in, "A x B x C", W+L (long side = width, short = depth), "set of N"/"pair". Unusual values (e.g. a 35 cm-high "dining" table) are kept and reported; only impossible ones (e.g. a 1 cm floor lamp) are rejected and replaced by a labelled typical size — never stretched. Saved to `products.placement_dims`. |
| C. Room | `ai/room-geometry.ts` | **Depth Anything V2 small** + edges + detected doors: floor/wall line, free-floor mask, obstacles (depth protrusions + named doors/windows/furniture), horizon and camera height (depth slopes with the ceiling, else wall height 270 cm, else a ~205 cm door, else assumed 140 cm — always labelled), focal length (65° HFOV), back-wall width sanity check. Gives real-cm ⇄ pixel projection. Guards: only door-shaped detections (h/w 1.4–4.5, < 45 % of the frame) count as a 205 cm reference; a hidden floor edge uses the visible frame width instead of rescaling the room; camera height is capped to 90–220 cm; on plain floors a sharp full-width edge with the floor colour below it wins over a too-low depth junction. |
| D. Plan | `ai/placement.ts` | Anchor (the largest single table; sets last) at a natural depth so the group is readable; pieces that belong around it (chairs, side tables, lamps) are placed before a second table, which gets its own zone; **every unit** of every product becomes an instance with role-specific candidate spots: chairs beside/behind the table (pairs mirrored), side tables flanking, floor lamps beside side tables/corners, planters in corners/along walls, wall art in a row on free wall (not over doors/windows), pendants in a row above the table with a cord, decor/table lamps on table tops. Footprint collisions (+8 cm clearance), existing furniture, doorways and the visible floor are checked in cm. |
| E. Scale | `placement.ts: sizeInstance` | px/cm = focal / distance. Tall pieces fit by **height**, width kept between the catalog width and its W/D diagonal (3/4 view); wide-low pieces fit by **width**, height capped (top surface visible). Photos whose proportions cannot match the catalog box are flagged (`size_conflict`). Pendant cords are trimmed (`plan-render.ts: prepareCutout`). |
| F. Render | `ai/plan-render.ts` | Far → near, pieces on a table right after it, shadows = projected real footprint + contact line, mirrored pairs, pendant cords, colour matched to the room light. Debug overlay (floor mask, horizon/floor/ceiling lines, 50 cm floor grid, obstacles, footprints, labels with size / px-per-cm / confidence). Optional AI light blending is kept only if every product stayed in place (`productAlignmentError`), else the exact placement is shown. |
| G. Validation | `placement.ts: validatePlan` | Quantity placed vs requested, floor contact, overlaps, very small/large renders, table pieces about as wide as their table (catalog typo), ambiguous photos, approximate sizes → per-item confidence + warnings, saved in `image_meta.placement` and shown in the workspace "Placement details" panel. |

Debug view: open a design with `?debug=1` (or set `NEXT_PUBLIC_DEBUG_PLACEMENT=1`) → "Debug view" link in Placement details
(`/api/files/design/<version>?variant=debug`).
Tools: `pnpm catalog:process-images [--role …] [--limit N]` (batch preprocessing + readiness summary),
`pnpm eval:placement --room room.jpg [--scenario living|dining]` (real SFD products → render, debug, report.json).
Memory: onnxruntime sessions run without the per-shape memory arena (it grew by GBs per photo); peak ≈ 2.6 GB.
A re-render replaces the previous render's warnings on the version (design warnings such as budget notes are kept).


### Update 7 — photorealistic scene engine (local, $0)
The update-6 output was a planner + flat compositor: product photos pasted with drop shadows, optionally lightened by
CPU img2img with the products re-pasted on top (so still flat). Update 7 keeps the planner and adds real product
understanding, an asset quality gate with amodal completion, and a depth-guided generative scene pass.

| Stage | File | What it does |
|---|---|---|
| Product understanding | `catalog/product-semantics.ts` | Role, function, mount (floor/wall/ceiling/table), allowed rooms, outdoor, set, placeable — from category + name + variant + description. A variant that names another object wins over the category ("Mirror Only" → mirror, "1 Wall Sconce" → wall light) and the conflict is recorded; sinks only in bathrooms, fountains outdoors/entrances; samples/test listings are never placed. `fitsRoom` rejects products that do not belong in the room (shown as a warning, not placed). |
| Asset quality gate | `ai/asset-quality.ts` | From the cut-out's alpha + colours: fragments, ragged edges, soft (semi-transparent) share, box fill, colour detail. `ok` / `needs_completion` (cut by the photo edge or hidden behind another object, from `product_assets.hidden`) / `needs_review` (never placed; another authentic photo is tried, up to 3). |
| Amodal completion | `ai/product-completion.ts` | Hidden part estimated by the local engine (SD-1.5 inpaint, edge ControlNet on the visible outline, white studio background), re-segmented by BiRefNet; only pixels inside the hidden region are added, visible merchant pixels never change. Validated (added part connects to the product, ≤ 60 % estimated, segmenter still agrees with the visible part ≥ 85 %, proportions not further from the catalog size). Stored as `completed_path` + `reconstruction` {method, confidence, estimatedShare, label "estimated visual geometry"}. |
| Asset library | `product_assets` (migration 0004) | Per product photo + pipeline version: source hash, hidden parts, quality status/metrics, completed reference, reconstruction method/confidence, supported mounts, viewing angle. Reused across renders and edits. `pnpm catalog:process-images` preprocesses a group. |
| Complete interior | `ai/scene-render.ts: planIllustrative` | `INTERIOR_MODE=complete_interior` (default) adds clearly labelled, unpriced illustrative furniture the catalog does not sell (a sofa behind the coffee table, a rug under the group); the planner then re-plans the catalog pieces around the reserved sofa footprint. `catalog_only` adds nothing. |
| Scene render | `ai/scene-render.ts: renderScene` | C1 far catalog pieces → C2 illustrative furniture generated in place: masked inpaint guided by a **depth map of 3-D proxy boxes** (back rest, arms, seat) calibrated to the room's Depth-Anything map (least-squares fit on floor pixels) + room edges → C3 near pieces → D refinement: inpaint only the contact zones / product outlines (depth + edge ControlNet), product interiors kept as known content and **relit** (low-frequency luminance transfer from the refined pass, clamped). Room pixels outside the masks are byte-identical. |
| Validation | `renderScene` (V) | Per piece identity (gradient correlation ≥ 0.8, colour shift < 22, else the original pixels are restored, relit only — one bounded correction), room preserved outside the edit masks (% changed), halo ring, floor contact darkening, Grounding DINO count check (placed vs recognisable) and invented-object check. Stored in `image_meta.placement.scene`. |
| Engine | `local-ai/server.py` `/inpaint`, `ai/local-engine.ts` | LCM-Dreamshaper v7 + MultiControlNet [depth `control_v11f1p_sd15_depth`, canny]; CUDA when present, else CPU. Requests are cached on disk (`storage/engine-cache/<sha1>.png`), so re-rendering an unchanged scene or replacing one product only recomputes what changed. node:http with a long timeout (CPU passes exceed fetch's 300 s header limit). |

Labels: `fidelity=scene_refined` ("scene refined by the local AI") vs `product_composite*` ("basic preview — product
photos placed, no scene refinement"). Without the engine the app falls back to the basic preview and says so.
Illustrative items are listed under the picture as "Illustrative, not catalog products (not for sale, not priced)".
Scene representation per instance (`image_meta.placement.scene_instances`): instance id, product, position (cm),
rotation, size, anchor/mount, zone, depth, screen box, confidence.

**3-D reconstruction (assessed from the published requirements, not installed or benchmarked here):** TripoSR (MIT),
Stable Fast 3D (Stability community licence, free under $1M revenue) and Hunyuan3D-2 (Tencent community licence, not
licensed in the EU/UK/South Korea) build a mesh from ONE photo. They target CUDA GPUs (about 6 GB VRAM for TripoSR /
SF3D, more for Hunyuan3D-2 with textures); from a single product photo the unseen sides are guessed and blurred, and a
re-rendered mesh loses the exact merchant pixels that make the product recognisable. Decorate therefore uses
depth-aware generative refinement around the real photo pixels and does not claim true 3-D. A GPU machine can add
TripoSR later behind the asset library (`product_assets`, optional mesh field).

**Measured (this container: 4 CPU cores, 15 GB RAM, no GPU):** illustrative pass ≈ 120 s, refinement pass ≈ 70 s at
768×576 (8 LCM steps); ≈ 3–4 min per refined render, ~10× faster on a mid-range CUDA GPU.

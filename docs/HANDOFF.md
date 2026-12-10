# Handoff

**Current milestone:** prototype hardening (M6/M7). Branch `claude/happy-shannon-qkd6l6`.

**Done in update 9 (2026-12-10): 3-D reconstruction quality.** Strategy planner (`ai/mesh-strategy.ts`), builders +
repair (`local-ai/mesh_strategies.py`, engine `/mesh3d/probe` and `/mesh3d/build`), multi-photo refs
(`ai/product-assets.ts: getReconstructionRefs`), selection/validation/retries (`ai/mesh-assets.ts: getProductMesh`),
migration 0007 (attempts, shape class, strategy), "Approximate 3-D" warnings in `pipeline.ts`, `--retry` in
`pnpm catalog:reconstruct-3d`. Restart the engine after pulling (`pnpm ai:local`); run `pnpm db:migrate`.
Results: `docs/acceptance/update9/README.md`.
**Next for 3-D:** Alabaster H50 needs a correct photo or catalog size; Atlas top notch (needs a top-notch builder or
a second photo); hidden-bottom texture smear on Alabaster H80; run `pnpm catalog:reconstruct-3d --retry` over the
whole catalog and review the `needs_review` list; chairs/sofas still go to TripoSR (thin shells); GPU would cut
first-time preparation (≈ 1–3 min per product on CPU, ≈ 5 min with TripoSR).

**Done in update 8 (2026-12-10): SFD-only 3-D reconstruction engine (local, $0).** Mesh library
(`ai/mesh-assets.ts`, table `product_meshes`, migration 0006), engine endpoint `POST /reconstruct3d`
(`local-ai/reconstruct3d.py`: surface of revolution for round products, TripoSR for the rest, vendored in
`local-ai/triposr/`), headless Three.js renderer (`render3d/engine.ts`, `render3d/browser/renderer.js`), room scene
(`render3d/room-scene.ts`), wired into `renderWithRealProducts` (`fidelity=render_3d`; `RENDER_3D=off` disables it;
the old path is labelled "2D Preview"), orbit viewer (`components/workspace/mesh-viewer.tsx`). Removed: complete
interior mode (`INTERIOR_MODE`), "AI concept" render style and its fallback. Tools: `pnpm catalog:reconstruct-3d`,
`pnpm eval:room-3d`. Founder: `pnpm ai:setup` again (downloads TripoSR ≈ 1.7 GB, installs trimesh/xatlas/scikit-image)
then `pnpm ai:local`; Chromium for the renderer comes with Playwright (`npx playwright-core install chromium`) or set
`RENDER3D_CHROMIUM_PATH`.
**Next for 3-D:** pre-build meshes for the whole catalog (`pnpm catalog:reconstruct-3d --role <role> --limit N`),
review the `needs_review` list, multi-view reconstruction where SFD has several angles of the same piece, better
texture on unseen tops/backs, chairs/sofas (TripoSR thin-shell failures seen on "Side chair"), GPU run (faster).

**Done in update 7 (2026-12-09): photorealistic scene engine (local, $0).** Product semantics
(`catalog/product-semantics.ts`), asset quality gate (`ai/asset-quality.ts`), amodal completion of hidden product
parts (`ai/product-completion.ts`), asset library columns + per-variant cache (migrations 0004/0005), local engine
`/inpaint` with depth + edge ControlNet (`local-ai/server.py`, `ai/local-engine.ts`), scene renderer with illustrative
furniture (removed in update 8), depth-proxy guidance, relit product pixels and validation (`ai/scene-render.ts`), wired into
`renderWithRealProducts` (fidelity `scene_refined`; "Basic preview" label when the engine is off). See AI_PIPELINE.md
"Update 7". Founder: `pnpm ai:setup` (downloads the depth ControlNet, ~0.7 GB) then `pnpm ai:local`.
**Next for the scene engine:** GPU run on the founder's PC (CUDA is picked up automatically; expect ~20 s instead of
~3–4 min), angle-matched product photos, chairs rotated toward the table (needs side views), TripoSR meshes on a GPU
machine behind `product_assets`, per-region re-render on product replacement (today the engine cache only skips
unchanged passes).

**Done in update 6 (2026-12-09): product-placement pipeline.** Photo classification + one-piece segmentation
(`ai/product-assets.ts`, `ai/sam.ts`, table `product_assets`), dimension normalisation (`catalog/product-dims.ts`),
room geometry in cm (`ai/room-geometry.ts`), quantity-aware planner + validation (`ai/placement.ts`), renderer with
footprint shadows and debug overlay (`ai/plan-render.ts`), wired into `renderWithRealProducts` (`pipeline.ts`),
"Placement details" panel in the workspace (`?debug=1` shows the debug overlay link).
Tools: `pnpm catalog:process-images`, `pnpm eval:placement --room <jpg>`. See AI_PIPELINE.md "Update 6".
Verified: eval on real SFD products — living 11/11 units, 15/15 checks; dining 10/10 units, 12/12 checks; app render
path 7/7 products, debug image + placement metadata saved. Merchant data to fix: Terra Ashtray "D 80cm", Halo
Pendant width 1 cm, Terra Dinning Table "H 35cm" (flagged in Placement details, catalog value used).
**Next for placement:** angle-aware product views (pick the photo whose camera angle matches the room), occlusion by
existing furniture in the room photo, user drag-to-move with the same cm model, per-variant asset cache (today one
chosen piece per product photo), chairs rotated to face the table (needs side-view photos or a 3D proxy).

**Done in update 4:** product-photo fidelity (real-product composite renders, `ai/cutout.ts`, `ai/compose.ts`).
**Next:** smarter placement from room analysis (detect existing furniture/free floor), rugs/soft furnishings when the
merchant sells them, per-item drag-to-move in the canvas. **Older note —** product-photo fidelity — feed real product cut-outs to the renderer (e.g. paste
product images into a reference strip for FLUX Kontext, or IP-Adapter in local-ai/server.py), then CSV
catalog import and merchant product editing. Founder: run `pnpm ai:setup` once on the PC.

**Then:** pgvector semantic ranking, Supabase migration (apply `supabase/rls/`, swap `server/auth/session.ts`).

**Key files changed:** everything (initial build). Start at `AGENTS.md`, `src/server/ai/orchestration/pipeline.ts`,
`src/server/services/editing.ts`, `src/components/workspace/workspace.tsx`.

**Known bugs:** none open. Keyless image tier is unreliable by nature (rate limits) — failures keep the plan and refund credits.

**Credentials needed:** none. Optional free: HF_TOKEN, Pollinations key, Gemini key. Nothing paid.

**Delivery files:** `desktop/main.cjs`, `desktop/splash.html`, `electron-builder.yml`, `.github/workflows/desktop.yml`,
`src/runtime/*` (bundled by `scripts/build-runtime.mjs`), `scripts/stage-app.mjs`, `Dockerfile`, `deploy/hf-space/`.

**New files:** `local-ai/` (Python engine), `scripts/local-ai.mjs`, `src/server/ai/providers/free-image.ts`.

**Open items (not done, by decision or blocker):** Supabase hosting (needs founder account + approval), product-photo
fidelity in renders (needs an image model that takes product references — Pollinations key or IP-Adapter locally),
pgvector semantic ranking (full-text ranking used today), Arabic product names (not provided by the store or price list),
payments (post-MVP, needs approval). Price-list rows with price 0 need the merchant to supply prices.

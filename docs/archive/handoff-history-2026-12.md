# Handoff

**Current milestone:** standalone desktop prototype 0.3.0. Branch `claude/happy-shannon-qkd6l6`.

**Update 18 (2026-12-25): D1 approved and built in; NOT reliable yet.** See STATUS update 18. The realistic render works
end to end through the UI (15 s), but the free FLUX.2-klein-4B gets every product right in about 1 of 11 tries.
**2026-12-25: the founder cancelled the paid test** (Vercel AI Gateway needed a card on the account). Nothing was
spent. **Next:** stays free-only; any stronger-model test needs a new founder decision. Option kept on file: test
reliability on a stronger model with the same harness (`scripts/poc/run.py`):
HF PRO ($9/month: FLUX.2-dev / Qwen-Image-Edit-2511 full) or a paid API (FLUX.2 [pro] ≈ $0.03/MP, Gemini 3 Pro Image
≈ $0.13/image). No spending without approval. No installer until reliability passes.

**Update 17 (2026-12-21): visual quality PoC — NOT done, blocked.** The founder rejected the collage approach
(cut-outs + shadows). No free model output was produced: the anonymous ZeroGPU quota on this container's shared IP
was exhausted on the first call, and no HF token reached the session. The 391-product batch was stopped (~18 done).
Harness ready in `scripts/poc/` (models FLUX.2-klein-9B/4B, FLUX.2-dev, Qwen-Image-Edit-2511, DreamOmni2; 5 SFD
products; designs A/B/C). **Next:** a session with a free HF Read token as `HF_TOKEN` runs `scripts/poc/run.py` for
each model, builds the A/B/C/D sheet, and the founder judges it. No app work, no installer, until approved.

**Done in update 16 (2026-12-20): fidelity first.** See STATUS update 16. The AI photo is the exact placement image;
the online light pass is band-limited and gated (`mergeLightPass`). Retrieval offers only renderable products.
**Next:** (1) owner adds GitHub secret `HF_TOKEN` (write) → website workflow deploys the Space with the token as a Space
secret and ONLINE_AI=on → test the light pass on the live site and inspect results; (2) extend the reference pack:
`pnpm catalog:process-images --csv`, `pnpm catalog:export-refs`, then review (`refs-review.json`); (3) decide on a
paid image API for photoreal results (config only: IMAGE_API_BASE_URL/KEY/MODEL).

**Done in update 15 (2026-12-20): simplified core.** Default render = online "AI photo" (`renderAiPhoto` in
`server/ai/orchestration/pipeline.ts`, refs in `server/ai/product-refs.ts`, providers in `server/ai/registry.ts`,
Settings → Online AI form for a free HF token / optional image API). 3-D render is the optional advanced button.
**Next:** (1) founder enters a free Hugging Face read token in Settings → Online AI, then run the UI flow (generate,
inspect, replace a product, budget, regenerate) and record times; (2) finish the catalog reference pack
(`pnpm catalog:process-images --csv` ≈ 90 s/product on CPU, then `pnpm catalog:export-refs`, commit the refs folder);
(3) test a multi-reference provider (e.g. Pollinations flux.2-klein with an account key) for better fidelity.

**Done in update 14 (2026-12-19): P0 render failure.** See STATUS update 14 (root cause, fixes, tests 1–9 measured).
Key files: `server/ai/orchestration/pipeline.ts` (preflight, `RenderFailure`, outcomes, diagnostics),
`components/workspace/render-status.tsx`, `server/system/engine-manager.ts` + `app/api/system/engine/route.ts` +
`lib/engine-api.ts` (engine controls in the web app), `instrumentation.ts`, `server/ai/cutout.ts` (memory-aware model),
`scripts/render-e2e/`. Windows CI (real installer) passed 13/13 on runs 75 and 78 (pre-release v0.3.0-build.78, real 3-D render). Next: packaged Windows confirmation on the founder's PC (Edge renderer, existing installs get
"Repair" to add the lite cut-out model), then P4 reconstruction quality.

**Done in update 13 (2026-12-19): round vessels.** 21/36 validator passes (19 after visual inspection); see STATUS
update 13. Next: Octopia (cut-out notch in the top), Pompei/Pearla (TripoSR size), the cut-out gaps (Seashell, Anthill,
Stoneza, Lyra), and catalog-vs-photo disagreements to report to the merchant (Cava, Strata Side Table, Petra).

**Done in update 12 (2026-12-17): core quality sprint.** Regression set 36 products: 16 → 20 validator passes (14 → 18
after visual inspection). Rooms: cached/prepared re-render 2–5 s; cold time is mesh building. Details, tables and known
false passes: `docs/STATUS.md` (update 12). Tools: `scripts/eval-reconstruction.ts`, `eval-compare.ts`, `eval-rooms.ts`,
`eval-rooms-compare.ts` (room photos in `storage/eval/rooms`, not in git).
**Next:** reconstruction cut-outs are the main failure source (part of the product lost, neighbours or wall included):
detect background inside the mask (Vogue, Tuscan Console, Lithos reflections); room scale without a door or ceiling
(bathroom); window detection for wall pieces; test on a GPU PC.

**Done in update 11 (2026-12-14): packaged-app testing + fixes.** The packaged app is tested with
`scripts/desktop-e2e.mjs` (Linux package under Xvfb here; the real Windows installer in CI job `e2e-windows`). Desktop
process layout now: Electron main (window, IPC, PGlite, offscreen 3-D renderer) + children web server
(`src/runtime/web-entry.ts`), worker (`src/runtime/worker-entry.ts`, supervised in `src/runtime/start.ts`) and AI
engine (`local-ai/server.py`, exits when `LOCAL_AI_PARENT_PID` ends). 3-D render data between worker and main goes
through a temp folder (small JSON over IPC). `desktop/main.cjs` maps `localhost:<port>` back to `127.0.0.1` (Next
normalises redirects to localhost). `scripts/stage-app.mjs` makes the server's pnpm links relative to the package and
drops local-only folders. Details and results: `docs/STATUS.md` (update 11).
Results: the real Windows installer passes the whole packaged test (CI runs 46 and 49, 13/13 each; install, in-app AI setup,
model build, design, 3-D render, editor, exports, quit). Desktop privacy: online AI services are off until the owner
turns them on in Settings (`server/ai/registry.ts` → `syncOnlineConsent`, setting `online_ai`).
**Next:** test on the founder's PC (GPU, SmartScreen, Windows 10/11); improve 3-D model acceptance (most products fail
the silhouette/size checks on CPU from one photo — see the warnings on a rendered design and the 3-D Assets "Needs
review" filter); macOS/AppImage packages are untested end-to-end; the optional photo-refinement pack (5.7 GB) was not
installed in any packaged test. `E2E_WINDOW=1024x655` reproduces the Windows runner's window locally.

**Done in update 10 (2026-12-13): standalone desktop app.** In-app AI runtime (`src/runtime/ai-runtime.ts`,
`local-ai/locks/`, `local-ai/models-manifest.json`, setup page `components/system/setup-wizard.tsx`), engine
lifecycle + IPC (`desktop/main.cjs`, `desktop/preload.cjs`), offscreen Electron 3-D render backend
(`render3d/engine.ts`), preparation queue (`services/asset-prep.ts`, job kind `prepare_mesh`, migration 0008),
3-D Assets page (`services/assets-studio.ts`, `components/catalog/assets-studio.tsx`), strict CSV catalog
(`CATALOG_SOURCE=sfd_csv`, view `csv_price_ranges`, migration 0009), Settings (`components/system/settings-panel.tsx`,
`services/app-settings.ts`), room editor (`components/workspace/room-editor-3d.tsx`, `scene_edits` →
`applySceneEdits` in `pipeline.ts`, `saveSceneEdits` in `editing.ts`), exports (`api/designs/[versionId]/export`),
project backup (`services/project-backup.ts`), packaged-app test (`scripts/desktop-e2e.mjs`, CI job `e2e-windows`).
Dev stack unchanged: `pnpm dev`; after pulling run `pnpm db:migrate`.
**Next:** read the `desktop-e2e-windows` artifact of the latest Desktop apps run and fix what it shows; test on the
founder's own PC (GPU path, SmartScreen); review the 3-D `needs_review` list on the 3-D Assets page; macOS/Linux
packages are built but not tested end-to-end.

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

## Update 19 (2026-12-25)

Simple demo zip delivered (see STATUS update 19). **Next:** founder tries the zip on Windows and reviews the photos.
Then: paid model for reliability (founder decision) and the full app.

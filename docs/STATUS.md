# Status — 2026-12-10 (update 9)

## Added in update 9 — 3-D product reconstruction quality (all local, $0)
- Each SFD product is built the way its shape needs: revolution (turned lamps, tables, pots), straight prism
  (square planters), slab + legs (tables), thin panel (wall art), TripoSR only for organic pieces. Up to 3 photos of
  the same variant are ranked; ≤ 6 builds and ≤ 1 TripoSR run per product; every mesh is repaired and validated
  per axis against the catalog size and against the photo silhouette.
- Statuses: `ready`, `approximate` (rendered with an "Approximate 3-D" note saying what was estimated),
  `needs_review` (not rendered, reason shown). Tolerances are never loosened to pass a product.
- Textures de-lit (no dark side on turned pieces); metalness only when the photo shows metal; product previews use
  neutral light. Wall pieces no longer get a shadow column printed under them.
- Regression on 9 variants (Torché, Geometra, Columnar, Nero, Atlas, Oliva, Alabaster H80 + H50, Soluna):
  before 5 rendered (3 of them with an axis 18–34 % off) / 3 needs_review / 1 not built → after 5 ready, 3 approximate,
  1 needs_review (Alabaster H50: the photo is 21 % narrower than the catalog's D 50 — data conflict, reported).
  Room comparison A (2-D) / B (update-8 meshes, 5 of 7 products) / C (update-9 meshes, all 7), same quantities.
  Images and numbers: `docs/acceptance/update9/`.

## Added in update 8 — SFD-only 3-D reconstruction engine (all local, $0)
- Real-product renders are now **3-D** by default: each catalog product is a textured mesh (GLB: vertices, faces,
  UVs, PBR material, catalog size, +Y up, origin at the base), placed in a 3-D space recovered from the room photo
  and rendered with that photo's camera (focal length, horizon, camera height), light estimated from the photo, and
  real shadows cast by the geometry onto floor/wall shadow catchers (Three.js in headless Chromium).
- Meshes: round products (lamps, columns, round pots) by surface of revolution from the authentic cut-out (symmetry
  completes the hidden side); others by TripoSR (MIT) on CPU (≈ 30–45 s each). Validated against the photo silhouette
  and the catalog size; failures are `needs_review` and never rendered. Library: table `product_meshes`.
- Catalog only: "complete interior" (illustrative sofa/rug) and the "AI concept" render/fallback were removed.
- Fallback when 3-D cannot run: the update-7 output, labelled **"2D Preview"**.
- Workspace: per item "3-D model: vertices / faces · Rotate in 3-D" orbit viewer.
- Proof on 3 real SFD products: Torché Lamp (white variant photo; revolution, 21,342 v / 42,240 f, 32.4×32.4×110 cm
  vs H 110, silhouette 94 %), Geometra Planter Pots (photo of 3 different pots — the 50×50×75 pot isolated; TripoSR,
  33,361 v / 64,608 f, 48.7×32.8×75 cm vs 50×50×75, silhouette 96 %), Columnar Tables (occluded in a styled scene;
  revolution from the authentic cut-out, 30.4×30.4×55 cm vs 30×30×55, silhouette 94 %). Room: two versions
  (5 and 6 instances, quantities exact, 0 collisions, 0 non-catalog objects), rotation strip showing 4 sides of one
  mesh in the room. Real app path: 4 pieces rendered in 3-D; 3 items excluded with a stated reason (Soluna Lamp —
  cut-out lost part of the white base; Oliva — wall piece too deep; Alabaster — open shell), never faked.
  Unit 79/79, typecheck, lint (0 errors), build and e2e pass. Images: `docs/acceptance/update8/`.

## Added in update 7 — photorealistic scene engine (all local, $0)
- Product understanding before placement: function, mount and allowed rooms from category + name + variant;
  conflicts flagged (68 catalog products), samples/test listings never placed, wrong-room products not placed.
- Asset quality gate: broken cut-outs (flat colour, fragments, ragged edges) are never placed — other authentic
  photos are tried, else "needs review". Hidden/cut-off parts are estimated by the local engine only when the
  estimate validates, labelled "estimated visual geometry".
- Per-variant asset cache ("1 Wall Sconce" of a set = one sconce, not the set).
- Scene renderer: depth-calibrated proxy geometry + masked inpainting with depth + edge ControlNet; illustrative
  sofa/rug in `complete_interior` mode (removed in update 8); product pixels kept and relit; room pixels outside the
  edit masks unchanged; identity / count / grounding / halo / invented-object validation.
- App: `fidelity=scene_refined` when the local engine runs; otherwise the old output, now labelled "Basic preview".
- CPU (this container, no GPU): ≈ 3–4 min per refined render. See AI_PIPELINE.md "Update 7".
- Verified: living (13 units) and dining (10 units) on real SFD products, all quantities placed, room pixels outside
  the edit masks unchanged (0–0.4 % changed), identity checks 1.00 structure / < 1.5 colour shift on every piece,
  no invented objects; 2 products with broken photos excluded and reported. App render path: `scene_refined`,
  7/7 products. Unit 71/71, e2e 1/1, build ✔. Images: `docs/acceptance/update7/`.


## Added in update 6 — product placement that respects quantity, size and the room (all local, $0)
- Product photos are classified (isolated / styled scene / several pieces / set) and ONE matching piece is cut out
  (Grounding DINO + SAM + BiRefNet); assets cached in `product_assets`. Unclear photos are flagged, not guessed.
- Catalog sizes parsed and normalised (W/L/D/H, mm/cm/m/in, sets); missing sizes use a labelled typical size.
- Room analysis in centimetres (depth + edges + doors): floor line, free floor, horizon, camera height, obstacles.
- Planner places **every unit** requested (2 chairs → 2 chairs, 3 pendants → 3), role-aware layout (chairs around
  the table, side tables flanking, lamps beside, planters in corners, art centred on free wall, pendants over the
  table), no overlaps, doorways kept clear; perspective sizing from real dimensions.
- Validation + confidence per item; "Placement details" panel in the workspace; debug overlay with `?debug=1`.
- Verified on real SFD products: living scene 11/11 units placed (15/15 checks), dining scene 10/10 (12/12);
  app render path 7/7 products, nothing missing. Unit tests 51/51.

**Stage:** working AI prototype with REAL free AI end-to-end (verified 2026-12-02):
free LLM planner (Pollinations keyless) + AI render of the uploaded room photo (local LCM-Dreamshaper +
ControlNet engine; Hugging Face FLUX Kontext / Qwen-Image-Edit Spaces first when quota allows). $0 spent.

## Works now (verified)
- Sign up / sign in (local auth), customer / designer / merchant account types, admin via `ADMIN_EMAILS`.
- Real catalog: 386 Shaheen Farouk Designs products, 875 variants, images, USD prices, dimensions parsed
  from size variants, imported from the store's public WooCommerce Store API (`pnpm catalog:import:sfd`).
- Projects → rooms → private photo upload (decoded, EXIF stripped, re-encoded, thumbnails).
- Chat → background job → brief → SQL-filtered retrieval → plan (LLM if configured, else rules) →
  integer budget enforcement → version + items with price snapshots → render job.
- Edits: cheaper / premium / replace / variant / quantity / remove / add (chat or buttons), each a new version;
  image marked stale until "Update visualization". Version history, compare before/after, share links + revoke.
- Credits: reserve → finalize / release, idempotency keys, 2 concurrent jobs per user, monthly allowance.
- Merchant dashboard (scoped), store sync button, analytics events; admin (approve merchants, manual plans, jobs).
- Arabic (RTL) + English UI.

## Verification (this session)
- `pnpm typecheck` ✔ · `pnpm lint` ✔ (warnings only) · `pnpm test` ✔ 25/25 (unit + integration on PGlite)
- `pnpm test:e2e` ✔ 1/1 full customer flow (image provider = mock, labelled DEMO)
- `pnpm build` ✔

## Real-AI verification (2026-12-02)
- Chat request → free LLM brief + plan (`plan.planner = llm:openai-fast`) in ~3–7 s → 3–7 real products in budget.
- Render via the failover chain: HF Spaces answered "ZeroGPU quota exceeded" for this shared cloud IP →
  local engine rendered the room photo (door/window/floor kept) in ~65–110 s on a 4-core CPU.
- Chat "replace … cheaper" → new version, total recalculated → "Update visualization" → new AI render.

## Added in update 5 — one product = one piece, placed like a designer
- Instance detection (Grounding DINO) fixes "3 tables counted as 1"; room detection keeps doors clear and avoids
  existing furniture; no overlaps; colour/light matching; FLUX Kontext redraws the full scene when available.
- Verified in the app: 6/6 products placed, none missing, door detected, scene redrawn by FLUX Kontext (149 s).

## Added in update 4 — real products in the picture
- Renders now place the merchant's real product photos (cut out automatically, sized from real dimensions) into the
  client's room photo, then a free AI blends light/shadows and the exact product pixels are restored.
  Verified in the app: 6/6 products placed, `exact_products=true`, 70 s end-to-end on a 4-core CPU.
- "AI concept" render kept as an option. Unit tests for the compositor (34 tests total).

## Added in update 3
- **EGP pricing:** official Shaheen Farouk Designs price list imported — 779 EGP prices on 391 products, kept side by
  side with the 875 USD store prices (`product_prices`; never converted). Projects/catalog default to EGP for Egypt.
  Rows not imported (reported in the merchant dashboard): 144 with price 0 (mostly dining tables — likely "price on
  request"), 16 without price, 6 placeholder/test rows, 8 with conflicting prices for the same item (Lunara Sink,
  Rift Coffee Table), 107 identical repeats.
- **Merchant CSV price-list import** (spec §14): template, header mapping, SKU / name+size matching, new sizes and
  products, validation, duplicate/conflict detection, error report, preview → apply; CLI `pnpm catalog:import:prices`.
- **Merchant product management**: create/edit products, sizes, EGP/USD prices, images, availability; moderation
  (merchant changes → pending; admin approves/rejects; admin review queue).
- **Account page**: profile, language, currency, optional style/colour preferences (used by the AI brief), saved
  products (heart in the workspace), plan usage, permanent account deletion. Room photo deletion in the workspace.
- Rate limiting (sign-in/up per IP, chat/upload/edits per user), installable PWA manifest, projects grouped by client.
- Tests: 31 unit/integration (incl. CSV import + EGP retrieval), e2e flow green; production build green.

## Delivery (2026-12-02)
- Desktop app: packaged Linux build launched here under a virtual display → full flow inside the app window
  (sign-up → upload → free LLM plan, 5 products → AI room render). Windows/macOS installers are built by GitHub Actions.
- Website: the staged production bundle runs as a server (`runtime/server-entry.cjs`) and passed the full flow on a
  fresh data folder (catalog auto-import, LLM plan, chat swap, re-render). Dockerfile + HF Space deploy script added.

- Installers published: https://github.com/ahmedshahin1/DecorateAI/releases (Windows .exe/.zip, macOS arm64 .dmg,
  Linux .AppImage), built by `.github/workflows/desktop.yml`, which smoke-tests the bundle on each OS before packaging.
- Website: `.github/workflows/website.yml` publishes to a free Hugging Face Space once the `HF_TOKEN` repo secret exists.

## Limits
- HF free GPU quota is per IP/day (more with a free HF token); the chain falls through to the local engine.
- Keyless Pollinations text: 16k-char requests, spacing between calls (client waits/retries), no vision.
- Local engine quality is good for concepts but product look is approximated from catalog text
  (materials/colours), not copied from product photos. Unlisted items (e.g. a sofa) may appear and are labelled.
- Code is pushed to branch `claude/happy-shannon-qkd6l6` on GitHub (not merged to main yet).
- Supabase RLS policies written but untested on Supabase. Prices are USD as published (no conversion).

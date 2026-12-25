# Status — 2026-12-20 (update 16, version 0.3.0)

## Update 18 — approved approach built into the app; reliability not yet acceptable (2026-12-25)
- Founder approved D1 (FLUX.2-klein-4B, room photo + authentic product photos) as the direction.
- Built in: `server/ai/reference-render.ts` (prompt, role-based layout, room check), `Flux2KleinReferenceProvider`
  (`providers/free-image.ts`), `getReferenceRenderProvider` (registry), default step of `renderAiPhoto`. Token stays
  server-side (HF_TOKEN / owner setting). Products with only staged photos are now usable (the model takes the product
  from the scene). If the AI fails or changes the room (upper-photo difference > 30; good 6–12, broken 57), the exact
  preview is shown with a clear warning. UI label: "realistic AI render (model)".
- Measured through the real UI: 4 renders, 14–19 s each, room kept every time (difference 6–11).
- Reliability (sheet `docs/poc/reliability-2026-12-25.jpg`): 0 of 4 app renders and 0 of 3 controlled re-runs had
  every product right and nothing added. Errors: product dropped (planter 5×), product duplicated or replaced by
  another catalog-looking piece, props copied from staged photos. Only D1 (hand-written prompt) was fully right:
  1 clean of 11 klein-4B outputs. Not acceptable for users yet.
- Free quota measured: ~7 images per day per free account (both days).
- Paid reliability test (Vercel AI Gateway, $5-capped key): blocked by Vercel ("add a credit card"), then cancelled by
  the founder. $0 spent; no paid service active.
- Tests 142/142 (6 new), tsc clean, lint 0 errors.

## Update 17 — visual quality PoC (blocked, not approved)
- Founder: the composite result is not approved; prove a model can render real SFD products realistically first.
- Free Spaces running on 2026-12-21: FLUX.2-klein-9B, FLUX.2-klein-4B, FLUX.2-dev, Qwen-Image-Edit-2511 (+ fast LoRA
  Space), DreamOmni2-Edit. Paused or broken: Qwen multi-image AoTI, Kontext multi-image, Insert-Anything, OmniGen2,
  Step1X-Edit.
- Free limits (HF docs): ZeroGPU anonymous 2 min/day, free account 5 min/day, PRO 40 min/day. HF Inference
  Providers: no free credits.
- First attempt: anonymous quota exhausted. Then the founder supplied a free token (used in-session only, not stored).
- Results (sheet: `docs/poc/visual-comparison-2026-12-21.jpg`): FLUX.2-klein-4B design A = all 5 products, room kept, nothing
  added (15.5 s). klein-9B A = all 5, one vase added (20.3 s); retry added a plant and changed the planter.
  klein-4B B = planter missing; C = coffee table missing, lamp merged with pendant. Qwen-2511 fast Space: room lost.
  Qwen-2511 full and FLUX.2-dev: refused (need > free max GPU time). 1 clean result out of 7. Free quota (5 min/day)
  ran out after 7 calls. Awaiting founder visual review; not approved.
- Harness: `scripts/poc/`. Paid options listed in the session report, not activated.

## Update 16 — fidelity first (founder review of update 15: AI added furniture, removed the door, dropped products, changed designs)
**Result is now always exact:** the user's own photo, unchanged, with the merchant's real product cut-outs at catalog
size and quantity, local contact shadows and colour matching (`renderPlan`). An online "light pass" (free FLUX Kontext
Space) is merged ONLY in a narrow band around the products and ONLY if it kept products and room in place
(`mergeLightPass` in `server/ai/compose.ts`): the real update-15 output (sofa set added, door removed) is rejected
(product drift 43, room change 64); a realistic relight is accepted (9 / 6) and leaves every pixel outside the band
unchanged. No user token, key, model or setting: online AI is on for the hosted site and uses the owner's server-side
token (Space secret); the desktop app works offline with local shading.
**Catalog-only and complete:** the designer, alternatives and catalog offer only products the picture can show (clean
reference cut-out or validated 3-D model), so every selected product is drawn. Placement now keeps every product fully
in frame and stops a piece from hiding one placed earlier. Cut-out cleanup removes studio-floor patches and white halos.
**Reference pack:** second visual review at 200 px — 36 products kept, 34 rejected with reasons (several pieces in one
photo for a one-piece variant, props/plants that are not the product, torn or incomplete cut-outs, backdrop left over,
top-down photo + catalog D 80 cm for Terra Ashtray). 852 KB.

**Real UI test (dev web app, empty data dir, no models, online AI off):**
| Step | Result |
| --- | --- |
| Sign-up → upload → brief → design + picture | 13–21 s; 6 real CSV products, all 6 drawn, EGP 55,655; render 2–3 s |
| Replace side table (1 alternative offered) | Nero → Tiba, re-render 9.2 s, EGP 57,307 |
| Replace coffee table | "No other product of this type can be shown yet" (only Caldera has a clean reference) |
| "Lower the budget to 20000 EGP" | new design 4 items EGP 18,288 + picture, 7.2 s |
| Room preserved | door, window, ceiling light, floor identical in every version; nothing outside the CSV |
| Realism | **not met**: faithful but reads as a photo collage (flat lighting); the AI light pass could not be verified here |

**Free provider limits (verified 2026-12-20, huggingface.co/docs/hub/spaces-zerogpu):** ZeroGPU daily GPU quota per
account: anonymous 2 min, free account 5 min, PRO 40 min. One owner token serves all users → about 10–15 light passes
a day for the whole site. Enough for founder testing, not for public use. Pollinations edits need an account balance.

**Blockers:** (1) no free provider gives reliable, high-quantity photoreal edits — the one that is free redraws
products and the room unless gated; (2) only 36/391 CSV products have a clean reference yet (cut-out batch ≈ 90 s
per product on CPU, each result needs review); the SFD catalog has no sofas/beds/chairs, so rooms stay sparse.

## Update 15 — core product simplified: "AI photo" is the default, the 3-D engine is optional
**What changed.** The default render is now the lightweight **AI photo**: room photo + design brief + budget → real SFD
products from the CSV (prices, quantities, budget unchanged) → a placement guide built from the room photo and the
products' clean reference cut-outs → one online image-editing call that turns the guide into a furnished photo. No local
models, no Python, no 7 GB download, no engine start. The 3-D render (TripoSR meshes) stays as **"3-D render
(advanced)"**; the desktop app no longer opens the 3-D setup on first run, and models are never downloaded without the
user starting the optional setup (`LOCAL_AI_ALLOW_MODEL_DOWNLOADS`).

**Layers.** A app + catalog (CSV only) · B planning (rules or keyless text model) · C retrieval + budget (unchanged) ·
D image provider interface (`server/ai/providers/image.ts`, chain in `registry.ts`: optional OpenAI-compatible
`/images/edits` API with several reference images → FLUX.1 Kontext / Qwen-Image-Edit Hugging Face Spaces) · E optional
3-D engine. A paid provider later = `IMAGE_API_BASE_URL/KEY/MODEL` or Settings → Online AI (owner only); no code change.

**Product references** (`server/ai/product-refs.ts`): shipped catalog reference pack
(`catalog-data/shaheen-farouk-designs/refs`, made once by the operator: `pnpm catalog:process-images --csv` then
`pnpm catalog:export-refs`) → earlier engine cut-out → plain-background cut-out of the merchant photo (studio shots).
Products with none of these are excluded with the reason (not invented). AI isolation of staged photos is OFF: in the
test FLUX Kontext turned "Kanop Coffee Table (Seperated)" into a different, generic round table.

**Measured (2026-12-20, this container, dev web app, empty data dir, no models installed):**
| Check | Result |
| --- | --- |
| Sign-up → project → upload → brief → design | 17 s, 8 real CSV products in budget |
| Online AI off (default) | `online_ai_off` panel with reason, "Allow online AI" and Settings buttons; no substitute picture |
| Online AI allowed, no token | `ai_service_unavailable` in 44 s with the exact Spaces quota messages; per-product reasons listed |
| Free providers | HF Spaces (Kontext, Qwen edit) online, single input image, anonymous ZeroGPU quota exhausted after 1 run here → a free HF read token is needed; Pollinations edits need an account key with balance; keyless Pollinations text works (1 reply / 45 s) |
| Catalog photos | 62/391 CSV products have a plain-background studio photo; the rest are staged scenes → need the reference pack |
| Catalog reference pack | 70/391 products exported; 20 rejected by visual review (torn white-on-white, measurement lines, staged scene, several sizes for one product, props on top) → **50 products shipped, 1.3 MB**; lookup ≈ 30 ms; the planner now ranks these first within each role |
| First real AI photo (anonymous FLUX.1 Kontext Space, 31.5 s, 3 pieces placed) | Pendant light kept well; lamp redrawn close. **Failed the brief:** the service added a sofa set, rug, coffee table and plant that are not in the list, and reframed the room (door gone). Product drift 43. → prompt rewritten as an edit-only instruction, and a new room-change check (64 on this run; relighting ≈ 16–20) now shows a red "the AI changed your room" warning. The new prompt is **not yet verified**: the anonymous quota allowed 1 run, then "ZeroGPU runs limit" again |
| Placement bug seen in the guide | the Soluna table lamp was stacked on the planter pot (to check) |


## Update 14 — P0 "The visualization failed" fixed (reproduced first, tested through the real UI)
**Root cause (reproduced on a fresh dev install):** new design versions stored `image_meta` as JSON `null`; the render
failure was merged with `coalesce(image_meta,'{}') || {render_error}`, which on a JSON null builds the ARRAY
`[null, {render_error}]`. The workspace read `image_meta.render_error.kind` → undefined → generic "The visualization
failed". The real reason (here: local engine not running) was only in the warnings. In addition the engine was checked
only after ~4.5 min of product preparation, the web app had no engine controls (terminal needed), and the online
planner was on by default (its model alias returned HTTP 400). Found while testing the fix: the cut-out model
(BiRefNet-full) peaks above 6.5 GB per photo on CPU and the kernel killed the worker mid-job on a 16 GB machine; the
3-D editor crashed on current Chromium (`useEffect` returned the Promise of `scrollIntoView`); a merchant photo naming
pattern ("…-Clothing-Logo-16.png") hid all photos of 5 products; an 80 cm piece was placed on a 40 cm side table.

**Fixes:** SQL NULL + migration 0010 + object-only merge; preflight (engine `/health`, renderer test render) before any
product work; per-product outcomes (rendered / approximate / excluded + exact reason), partial flag, empty-scene check,
read-back of the saved JPEG, `renderPlan` only when there is no 3-D render; the failed version shows the room photo, not
the previous version's picture; workspace error panel with reason, action and Start / Restart / Repair / Set up / Retry /
Choose an alternative buttons and a copyable "Render diagnostics" panel (job, stage, engine, renderer, counts, time; no
photos, paths or keys); `pnpm dev` manages the same verified AiRuntime as the desktop app (`/api/system/engine`,
in-app Setup/Settings) and auto-starts it; the renderer falls back to the installed Edge/Chrome; online AI off by
default everywhere; planner prefers products with a validated model within each role ("3-D ready" badge); BiRefNet-lite
(pinned, SHA-256) added to the core pack and used unless ≥ 9 GB is free (full model measured at 7.6 GB peak, lite 0.75 GB; with the lite model some products miss the silhouette check narrowly — thresholds unchanged); worker auto-restart in `pnpm dev`.

**Real end-to-end results (dev web app, fresh database, local engine, CPU, `scripts/render-e2e/`):**
| Test | Result |
| --- | --- |
| 1 all products valid | 4/4 rendered, no partial warning, render 2.3 s (cached) |
| 2 cached + new | Terracota Side Table built cold in 65 s, 5 others reused |
| 3 one fails → partial | 4/7 rendered; 3 listed with exact validator reasons + "Choose an alternative" |
| 4 all fail | no picture, `no_valid_meshes`, 3 reasons + 3 replace buttons, 144 ms, credit refunded |
| 5 budget by chat | "increase the budget to 35000" → v2 got its own 3-D render (cold: 18 min 22 s for 7 new products) |
| 6 replace + quantity | Cheaper → pick, lamp ×2 → 2/2 placed; unrelated meshes reused |
| 7 arrange in 3-D | rotate → save (v2 with scene_edits) → render 1.0 s |
| 8 restart + reopen | whole stack restarted; project, versions and picture (200, image/jpeg) reopen |
| 9 engine stopped | `engine_not_running` banner → Start local engine → Retry → render 2.8 s |
| 10 packaged | Linux package (this container, Xvfb, Electron offscreen renderer): 13/13 steps incl. in-app model build (Amara Side Table Ready, 74 s), 3-D render (partial, cold 922 s), editor, exports. Windows (real NSIS installer, clean GitHub Windows runner): run 75 13/13 (3-D render cold 1477 s, 2 pieces) and run 78 at bf963e8 13/13 (AI install 106 s, model build 140 s, 3-D render cold 1627 s, 3 pieces, editor, exports, quit). Pre-release v0.3.0-build.78; latest stays build 53 |
Products whose models fail validation stay excluded (thresholds unchanged). Merchant data to report: "Terra Ashtray" is
listed as D 80 cm (rendered at that size, on the floor).


## Update 13 — round vessels (same 36-product set, thresholds unchanged)
`scripts/eval-compare.ts final u13`: **21/36 validator passes** (19 ready, 2 approximate; was 20/36). Repaired: Cascaro
Sink, Botanical Sink (the rim ellipse of a photo taken from above is now fitted instead of read at the 98.5 %-width row,
which sits at 0.83·b — clean rims were rejected and the camera angle never solved). Removed a false pass: Strata Side
Table was "approximate" by inventing a 14 cm "hidden" bottom although the photo shows the whole piece (catalog D 30 ×
H 50 does not match the photo); the hidden-end extension now needs a straight cut-off bottom or the reference analysis'
occlusion evidence — a curved visible base is refused ("photo's proportions disagree with the catalog size"). Petra
fails for the same reason. Also fixed in every hollow piece: the inner floor faced down (a hole seen from above), the
inside colour sampled the photo's corner instead of the opening; elevated photos texture each ring from where its front
really is (the outer wall no longer shows the inside seen through the opening); sinks are open vessels with a 15 cm basin
(assumed, reported). Visually checked: all revolve passes. Pass after visual inspection: 19 (Peblora and Vogue excluded, as before).
Still failing (15): Pompei, Strata Planter, Octopia, Pearla, Cava, Petra, Strata Side Table, Ashtray (size/proportions);
Serapeum, Seashell, Anthill, Stoneza, Lyra, Suma (hidden part / cut-out gap); Bultaa (no photo). 90 % not reached.

## Update 12 — core quality and performance sprint (measured against Build 49)
**Product reconstruction, 36-product regression set** (`scripts/eval-reconstruction.ts`, causes `scripts/eval-causes.ts`,
compare `scripts/eval-compare.ts baseline final`; CPU, same machine, validation thresholds unchanged):

| | validator pass | ready | approximate | needs review | no photo | pass after visual inspection |
|---|---|---|---|---|---|---|
| Build 49 | 16/36 (44 %) | 12 | 4 | 17 | 3 | 14 (Stoneza: cylinder from a backdrop cut-out; Peblora: broken ring) |
| now | 20/36 (56 %) | 17 | 3 | 15 | 1 | 18 (Vogue: wall patches in the cut-out; Peblora unchanged) |

Repaired: Bolder, Ravora (camera angle solved from the outline), Tuscan Wall Mirror + Tuscan Console mirror (shaped wall
panel instead of a cropped rectangle), Vogue (flawed, see above). Stoneza now fails honestly. Still failing (16): size off
the catalog / photo disagrees (Pompei, Strata Planter, Octopia, Pearla, Cava, Petra, Botanical Sink, Cascaro, Ashtray),
part hidden or lost in the cut-out (Serapeum, Seashell, Anthill, Stoneza, Lyra, Suma), no validated photo (Bultaa).
The 90 % target is **not** reached.

Changes: detached-speck removal on reconstruction cut-outs; revolve solves the camera angle from the outline when the
rim ellipse agrees; wall pieces that are not rectangles get their own outline as a solid plate; consoles/counters are
never revolved; validated meshes are carried over across pipeline updates only when the old mesh's cut-out matches
today's cut-out of the same photo (mask IoU ≥ 0.9) and the catalog size is unchanged; room analysis cached per photo.

**Rooms** (`scripts/eval-rooms.ts`, `scripts/eval-rooms-compare.ts`; living room, bathroom, office; real SFD products,
CSV prices; unauthorized products 0 in every run):

| room | Build 49 lines / units | now lines / units | run 1 → run 2 (s), Build 49 | now, assets prepared |
|---|---|---|---|---|
| living (7 lines, 9 units, EGP 95,886) | 5/7, 7/9 | 4/7, 6/9 | 304 → 3.7 | 4.3 → 2.0 |
| bathroom (5 lines, 6 units, EGP 32,341) | 2/5, 3/6 | 3/5, 4/6 | 4.1 → 3.0 | 3.3 → 2.4 |
| office (6 lines, 7 units, EGP 84,536) | 5/6, 6/7 | 6/6, 7/7 | 379 → 3.7 | 4.2 → 2.7 |

Living lost the Stoneza false pass; bathroom gained the mirror and the wall light is no longer hung on the cistern (wall
cells nearer than the wall in the depth map are avoided); the office console renders as an approximate box built from a
wrong cut-out (legs and wall, top missing) — visually wrong, should be reviewed in 3-D Assets. A cold room is dominated
by building the products' meshes (≈10–100 s each on CPU once the cut-outs exist; 2–8 min per room); a re-render or a
new design with prepared products takes 2–5 s. Bathroom scale is off (no ceiling or door visible: the back wall is put at
~4.7 m), so pieces render too small there; wall pieces can still land on a window the detector misses (office).
GPU not measured (no GPU here); the engine uses CUDA automatically when the cu124 runtime is installed. The 5.7 GB
refinement pack is used only by the explicit 2D Preview mode, not by 3-D renders; not evaluated here.

## Update 11 — packaged-app testing and the fixes it found
Tested the **installed/packaged app** itself with `scripts/desktop-e2e.mjs` (Playwright driving the real Electron
build): Linux package under Xvfb in this container, and the real Windows installer on GitHub's clean Windows runner
(CI job `e2e-windows`). Fixed what those runs showed:
- **App crashed on the first 3-D model build (Linux):** the worker's native image/AI libraries clashed with Electron's
  glib inside the main process. The worker now runs as its own supervised process (`runtime/worker-entry.cjs`):
  restarted if it dies, its job returned to the queue or failed with the reason. 3-D renders still use the app's
  Chromium; scene files and images pass through a temporary folder (a multi-MB IPC message stalled on Windows).
- **No orphan processes:** web server, worker and AI engine exit when the app closes or crashes (stdin-pipe watch).
- **Start page:** Next.js rewrites 127.0.0.1 to "localhost" in redirects, which moved the window off the app's
  trusted origin; the app maps it back. (An intermediate fix had made "/" answer with a server error — caught by the
  packaged test, fixed.)
- **First launch:** catalog pages say "importing the catalog" and refresh themselves instead of showing an empty list.
- **Settings** failed on a fresh install (missing storage folder); **quit** hung after a clean stop — both fixed.
- Editor: opens scrolled into view; pieces can be picked by name. Messages give the real reason a step was skipped.
- **Privacy (desktop): online AI is opt-in.** The chat brief went to the free Pollinations text API by default, and an
  explicitly chosen 2D Preview could send the room picture to free Hugging Face Spaces. Now off until the owner ticks
  Settings → "Allow free online AI services" (`app_settings.online_ai`, gate in `server/ai/registry.ts`
  `syncOnlineConsent`/`onlineAIAllowed`); meanwhile the planner is the local rules engine and pictures come only from
  the local engine. The 3-D render was always local. Unit tests: `tests/unit/online-consent.test.ts`.
- First-launch catalog import retries (store pages and the whole import, same session); hidden helper windows are
  non-focusable; the 3-D editor fits short windows.
- CI: no release from cancelled runs; only a build whose Windows test passed is "latest" (others are pre-releases);
  runs queue instead of cancelling the long Windows test; failures print the window text and the app log.

### Packaged Linux app (this container, 4 CPU, no GPU, Xvfb) — run 11: 13/13 steps passed
Fresh database, and the build folder (`.next`) moved away during the run, so the package ran on its own files:
first launch (start 3.9 s, lands on /en) · bridge 0.3.0 · AI engine running (installed earlier in-app with verified
downloads; a full in-app install passed in run 1, 175 s) · account · Settings (verify files, stop/start) · strict CSV
catalog (391) · model build through the queue (Amara Side Table, Ready, 104 s, viewer, 31×31×50 cm) · project → photo
→ chat → design (6 real products) · **3-D render in the app's own Chromium** (18.5 min on CPU: the products' models
are built first; 2 of 6 placed in the picture, the others reported in the design notes) · **editor** (select, rotate,
duplicate 2→3, undo 3→2, save as a new version) · exports CSV + quote PDF through the native dialog · quit in 1.9 s
with the engine stopped. Login survives a restart (checked by relaunching).

### Windows (GitHub's clean Windows Server runner, real NSIS installer, silent install)
Run 33 (worker in-process): silent install → first launch → **in-app AI install with verified downloads (72 s)** →
account → Settings → catalog → **model build (Amara Side Table, Ready, 73 s)** pass; the design step then timed out.
Runs 34–39 (worker as its own process): every engine call took exactly 15 min. Cause: the engine's
stdin-watch thread blocked new-process creation on Windows; replaced by a parent-process watch (run 41+).
Runs 41–44: install → first launch → AI install (84–109 s) → account → Settings → catalog → **model build Ready in
81–138 s** (was 15+ min) pass; the chat box then could not be typed into. Cause: the runner's screen is 1024×768, so
the window is narrower than the app's 1024 px breakpoint and the room workspace shows its Design / Assistant /
Products tabs — the chat was behind the Assistant tab and the test never opened it. The test now opens the right tab.
Along the way: a one-off "fetch failed" on first launch left the catalog empty until the next start (run 42) — the
import now retries each store page and retries the whole import in the same session; the hidden 3-D/PDF helper
windows were made non-focusable.
**Run 45 (real installer, clean Windows runner): 12/13** — install → AI install with verified downloads (112 s) →
account → Settings → strict CSV catalog (391) → model build (Amara Side Table, Ready, 141 s) → design with 6 real
products → **3-D render of the room (26 min on the runner's CPU)** → CSV + quote PDF through the save dialog → quit
with the engine stopped. Failed: the 3-D editor was 718 px tall in a 655 px window (part off-screen). Fixed: the editor
now fits the window at the photo's aspect ratio. (That step was optional in the test, so run 45 was still published as
"latest"; the editor step is now required.)
**Packaged Linux run 13 (rebuilt with all of the above, window forced to 1024×655 like the runner): 13/13 passed**
(design with 6 products, 3-D render 18.3 min, editor 2→3→2 and save, exports, quit). Run 12 at 1024×768: 13/13.
**Run 46 (real installer, clean Windows runner, window 1024×655): 13/13 passed** — AI install 100 s, model build 119 s,
design with 6 products, 3-D render 21 min, editor 2→3→2 and save, CSV + quote PDF, quit with the engine stopped. Build
46 is the "latest" release.
**Run 49 (real installer, clean Windows runner, online AI off — the new default): 13/13 passed** — AI install 73 s,
model build 78 s, design with 7 products by the local planner, 3-D render 14 min, editor, exports, quit; no request to
any online AI service in the log. Build 49 is the "latest" release.
**Packaged Linux run 14 (online AI off, the new default; window 1024×655): 13/13 passed** — the local rules planner
chose 7 real products; the app log shows no request to any online AI service. Only 1 of the 7 was placed in the 3-D
picture: the other 6 models failed the quality checks (silhouette vs the photo, size vs the catalog) and are listed by
name with the reason (2 of 6 placed in earlier runs). This is the main quality limit today.
Not tested: a real founder PC (GPU, SmartScreen prompt, Windows 10).


## Added in update 10 — standalone desktop prototype (all local, $0)
The installed app is the product: install → first launch → in-app AI setup → work. No terminal, Python, git or
developer tools.
- **AI setup in the app** (`/setup`, opens on first launch): hardware check (CPU/RAM/GPU/disk with plain-language
  limits), sizes before download, private Python 3.12 runtime, hash-locked packages (`local-ai/locks`), model packs
  from `local-ai/models-manifest.json` (core 3-D 3.26 GB; optional photo refinement 5.71 GB) — every file SHA-256
  verified, resumable, repairable. Engine start/stop/restart/verify in the app, loopback only, secure IPC
  (no shell exposed to the page).
- **No silent 2-D fallback:** "Render in 3-D" fails visibly with the reason and a Settings link; "2D Preview" is a
  separate, labelled button.
- **Strict SFD CSV catalog** (desktop default `CATALOG_SOURCE=sfd_csv`): 391 products with CSV EGP prices; the
  WooCommerce prices are not mixed in.
- **3-D Assets page** (`/assets`): filters, status counts, interactive model viewer (views, wireframe, dimensions),
  approve/reject, rebuild; **preparation queue** (pause, resume, cancel, retry, move to front; design jobs first).
- **Settings page** (desktop): language, theme (light/dark/system), engine status and controls, models, disk,
  hardware, quality presets (fast/balanced/high), clean outdated 3-D builds, logs, version.
- **Interactive 3-D room editor** ("Arrange in 3-D"): the photo's own camera and the real product models; select,
  drag on the floor (wall pieces along the wall), rotate, duplicate, delete, undo/redo, room limits, overlap warning;
  "Save layout" makes a new version (quantities and budget follow: duplicating an Atlas Table added EGP 12,790);
  the next 3-D render uses the layout; GLB export of the arranged scene.
- **Exports** with native save dialogs in the app: PNG, JPEG, before/after, CSV (formula-safe), quote (PDF), GLB.
- **Projects:** rename, duplicate, export/import backup (`.decorate.json`, photos included), delete with confirmation.
- **Memory:** photo-analysis models are freed after each step (the worker peaked at ~7 GB with all three loaded).
- **Release:** version 0.3.0, a new tag for every build (earlier releases stay for rollback), `SHA256SUMS.txt`,
  install + hardware notes, unsigned-installer notice; a CI job installs the real Windows installer silently on a
  clean runner and runs `scripts/desktop-e2e.mjs` against it.

### Verified (dev server, real catalog, real local engine, CPU)
Design → 3-D render → editor (select, drag, rotate 30°, duplicate, undo, redo, overlap flagged, GLB "glTF" 120 KB)
→ save (v2, subtotal EGP 34,020 → 46,810) → 3-D re-render with the layout (editor and render agree) → exports PNG,
JPEG, before/after, CSV, quote (HTML with CSP); 0 page errors. Projects: rename, duplicate, export, import (room
and photo restored), delete cancelled and confirmed. Unit 100/100, typecheck, lint 0 errors, build (CI), e2e 1/1.
Honest gaps seen in that run: of 3 chosen products one was excluded from the 3-D render (Alora Planter Pot — model
colour differs from the photo, needs review) and one was not placed in the picture (Manara Side Table; the reason is listed in the design notes); both are reported,
not faked.

## Update 9 — 2026-12-10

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

## Update 19 (2026-12-25): simple demo zip

Founder direction: keep it simple. The app UI plus the free AI photo with a few real SFD products; full app with
paid AI only after this demo is accepted.
- The AI photo is now the result. On AI failure the app shows a clear error with "Try again", never a flat collage.
- First render asks once: "Allow online AI and create the photo" (one click, owner consent saved).
- Up to 5 products per photo (main pieces first); the rest stay in the list, marked "not in this photo".
- "Try another look" re-renders with a new arrangement and seed.
- One-click start: `Start Decorate AI.cmd` (Windows) / `start.sh` (macOS/Linux). Needs Node.js 22 LTS.
- Tested here (Linux, from a clean unzip, no token): sign-up → upload → chat → consent → render in 16 s;
  "Try another look" 12 s. Both renders had all 5 products, nothing added, room kept
  (docs/poc/zip-demo-2026-12-25.jpg). Not yet tested on Windows.

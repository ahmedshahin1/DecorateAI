# Update 9 acceptance — 3-D product reconstruction quality

All products are real Shaheen Farouk Designs catalog items at their catalog variant sizes. No other product,
stock asset or generic furniture appears in any image (unauthorised objects: **0**). Everything ran locally on this
container (4 CPU cores, 15 GB RAM, **no GPU**), $0.

Reproduce: `pnpm ai:local`, then
`pnpm catalog:reconstruct-3d --retry --product "Torché Lamp" --variant "H 110" … --out <dir>` and
`pnpm eval:room-3d --room <empty_room.jpg> --lines <lines.json> --out <dir>`.

## What changed in the reconstruction
- **Shape first, then strategy.** Each product photo is probed (outline symmetry, top ellipse, straightness, legs,
  thickness); the catalog text and the probe give a shape class (round, box/prism, legged table, wall-flat, organic).
  Strategies are tried in order, at most 6 builds and at most 1 TripoSR run per product:
  revolution (turned pieces; only when the outline is actually symmetric), straight prism / hull (square or faceted
  pieces), slab-and-legs table, thin panel (wall art), TripoSR (everything else).
- **Several photos.** Up to 3 photos of the same variant are ranked (whole piece visible, isolated, sharp, large);
  photos of other colour variants are not mixed in.
- **Repair.** Duplicate/degenerate faces removed, holes closed, small floating parts dropped, normals fixed,
  base set flat on the floor, front axis normalised.
- **Catalog sizes are construction constraints.** Heights are set exactly; widths/depths come from the photo and are
  compared per axis with the catalog (error in cm and %). Tolerance per shape class (round ±12 %, box ±8 %).
- **Material.** Texture is de-lit: the photo's side-to-side shading on turned pieces is divided out (per colour
  channel), so a lamp is no longer dark on one side. Metalness stays 0 unless the photo shows a metal surface; a
  product is not made metallic because "brass" appears in its text.
- **Statuses.** `ready` (all checks pass), `approximate` (rendered with an "Approximate 3-D — …" note: something was
  estimated, such as a hidden bottom), `needs_review` (not rendered; reason shown), `failed`.
  A mesh is never marked valid when a check fails.

## Results — 9 product variants (§16 list + Soluna)

| Product (variant) | Before (update 8) | After | Strategy | Size, cm (W×D×H) | Per-axis error vs catalog | Silhouette |
|---|---|---|---|---|---|---|
| Torché Lamp (H 110) | ready, revolution, 32.4×32.4×110, sil. 94 % | **ready** | revolution | 34.5×34.5×110 | H 0 % (W not in catalog) | 88 % (no visible gain; score lower) |
| Geometra Planter Pots (W50 L50 H75) | ready*, TripoSR, 48.7×32.8×75 (depth −34 %) | **approximate** | straight prism | 50×50×74.4 | W 0, D 0, H −0.8 % | 97 % |
| Columnar Tables (D30 H55) | ready, revolution, 30.4×30.4×55, banded texture | **ready** | revolution | 31.8×31.8×55 | W/D +6.2 %, H 0 | 93 % |
| Nero Side Table (W38 H40) | ready*, TripoSR, 31.3×30.6×40 (−18 %), sil. 76 % | **ready** | revolution | 39.6×39.6×40 | W/D +4.3 %, H 0 | 95 % |
| Atlas Table (W100 L100 H50) | ready*, TripoSR, 100×75.9×42.8 (D −24 %, H −14 %) | **approximate** | slab + legs | 100×100×50 | 0 / 0 / 0 | 65 % |
| Oliva Limestone Set (Tableau L100 W70) | needs_review, TripoSR 100×55.6×151 | **ready** | thin panel | 70×6×100 | 0 / – / 0 (6 cm depth assumed) | 84 % |
| Alabaster Planter Pots (H80 D60) | needs_review, TripoSR open half-shell, wrong size picked (H 50) | **approximate** | revolution | 59.9×59.9×80 | −0.1 % / 0 | 87 % |
| Alabaster Planter Pots (H50 D50) | not built | **needs_review** | revolution | 39.3×39.3×50 | W/D **−21.3 %** | 96 % |
| Soluna Lamp (W30 H170) | needs_review, TripoSR 52×102×170 | **ready** | revolution | 33.5×33.5×170 | W/D +11.5 %, H 0 | 94 % |

\* marked ready by the update-8 checks although the size was off by up to 34 % on one axis — the update-9
checks compare every axis and would not pass them.

Full stats per product (attempts, reasons, texture, de-lighting, timings): `products.json`.

## Files
| File | What it shows |
|---|---|
| `compare-<product>.jpg` | Photo used → update-8 mesh from 6 cameras → update-9 mesh from the same 6 cameras, with sizes and status. |
| `overview-1..3.jpg` | All comparison sheets on three pages. |
| `meshes/*.glb` | The update-9 meshes (GLB, metres, +Y up, front +Z, origin at base centre). |
| `room-A-B-C.jpg` | Same room, same products, same quantities: A = 2-D composite, B = 3-D with update-8 meshes (Oliva and Alabaster had to be left out), C = 3-D with update-9 meshes (all 7 products). |
| `rotation-strip.jpg` | One instance turned 0/90/180/270° in the room. |
| `scene-A.json`, `scene-B.json`, `room-report.json` | Instances, positions, rotations, sizes, collisions (0), timings. |
| `app-render-3d.jpg` | **The real app path** (render job through the worker → `renderWithRealProducts`) on the saved design used in update 8: Atlas Table, 2 × Nero, Soluna Lamp, Oliva Tableau (on the wall), The Imprint Vase (on the table's real top; first-time build inside the job: revolution, ready, W/D −10 %), Alabaster H50. Job completed in 363 s, `fidelity=render_3d`, 6/6 instances, 0 collisions. Warnings shown to the user: "Not shown in 3-D — Alabaster Planter Pots: … width 39.3 cm vs catalog 50 cm …" and "Approximate 3-D — Atlas Table: …". In update 8 the same design showed 4 pieces (Soluna, Oliva, Alabaster excluded). |

## Remaining defects (honest list)
- **Alabaster H50:** the only photo of this size is 1.27× taller than wide; the catalog says H 50 D 50. Every attempt is
  ~21 % too narrow → `needs_review`, not rendered. Needs a better photo or a corrected catalog size.
- **Alabaster H80:** the bottom 13 cm is hidden in the photo and extended from the visible profile (stated in the
  "Approximate" note); small ring at the join and smeared texture where the photo is occluded.
- **Atlas Table:** the photo has a fruit bowl in a notch on the top; the slab-and-legs build reads it as a plain top.
  Silhouette 65 % → approximate.
- **Columnar Tables:** colour is warmer than the product looks elsewhere — it is the real pixel colour of a warm staged
  photo; kept, not repainted.
- **Nero:** slight iridescent sheen copied from the photo.
- **Soluna:** width +11.5 % (inside the ±12 % round tolerance); the thin stem makes the shade look like it floats at
  small scale.
- **Geometra:** depth is a straight prism (side not photographed) → approximate.

## Timings (CPU)
- First-time preparation per product (photo ranking, cut-outs, probes, builds, validation): 58 s (Geometra) –
  169 s (Columnar); up to ≈ 335 s when TripoSR runs.
- Engine build per strategy: 0.1–1.7 s (TripoSR ≈ 35–45 s).
- Cached mesh lookup and validation: ≈ 9–11 s per product; cached room render ≈ 2 s per frame.

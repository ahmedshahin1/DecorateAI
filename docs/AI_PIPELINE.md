# AI pipeline

What happens between "press the button" and the picture. Numbers: `BENCHMARKS.md`. Reasons: `DECISIONS.md`. Older
versions of the pipeline (local 3-D engine, light pass): `archive/ai-pipeline-history-2026-12.md`.

| # | Step | Code (`src/server/ai/`) | AI used |
| --- | --- | --- | --- |
| 1 | Upload: check, rotate, strip metadata, thumbnail | `services/` + upload route | – |
| 2 | Brief: named products, quantities, colours, budget (EN/AR) | `rules.ts`; free text model only when nothing was named | optional, free |
| 3 | Candidates from the approved price list (391 products) | `services/catalog.ts` | – |
| 4 | Best list inside the budget (exact integers, `value` / `balanced` / `premium`) | `budget-optimizer.ts` | – |
| 5 | Room: floor, walls, ceiling, camera, doors, windows, scale | `room-geometry.ts` | Depth Anything small, on this computer |
| 6 | Product photo without background or studio floor, exact variant size | `product-refs.ts`, `plan-render.ts` | – |
| 7 | Plan in centimetres: groups, clearances, doors/windows, wishes | `placement.ts` | – |
| 8 | Drawn plan (the guide picture) | `plan-render.ts` | – |
| 9 | Realistic picture from the guide + every product photo | `guided-render.ts`, `providers/` | FLUX.2-klein-4B, free online |
| 10 | Check: each planned piece present, right design, colour, size; no extras; room kept | `verify-render.ts` | DINOv2 small, on this computer |
| 11 | Correct only the wrong part, or one new attempt; at most `AI_MAX_GENERATIONS` (2) | `guided-render.ts` | as 9 |
| 12 | Save the version with per-item states; a failed picture never replaces the last valid one | `orchestration/pipeline.ts` | – |

**Edits** start from the last checked picture: only the area of the changed piece is made again; removing a piece needs
no AI. **The AI never decides** products, prices, quantities, sizes or places.

**Privacy.** Steps 1–8 and 10 stay on the computer/server. Step 9 sends the room photo and the product photos to the
online model, only after the user pressed "Allow online AI" (setting `online_ai`).

**Changing the image model.** Implement `ImageProvider` (`types.ts`) with multi-reference input and register
it in `registry.ts`. Then run the benchmark: same scenes, same checker.

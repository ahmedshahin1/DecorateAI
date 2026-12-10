# Update 7 acceptance — real SFD catalog products, same empty room

Room: `empty_room.jpg` (an empty living room photo, no furniture). Products: real Shaheen Farouk Designs catalog
items with their catalog variant sizes. Reproduce: `pnpm ai:local` then
`pnpm eval:placement --room <room.jpg> --scenario living --refine` (and `--scenario dining`, `--mode catalog_only`);
every intermediate (room depth, floor mask, product cut-outs, masks, depth guides, engine passes, preliminary,
final, report.json) is written to the output folder.

| File | What it shows |
|---|---|
| `living-before-after.jpg` | Left: update-6 output (flat composite). Right: update-7 scene engine (complete-interior mode). |
| `dining-before-after.jpg` | Same for the dining scenario (4 chairs, 3 pendants, table, side table, table set). |
| `living-catalog-only.jpg` | `INTERIOR_MODE=catalog_only`: catalog products only, refinement pass only. |
| `living-stages.jpg` | Room depth · proxy depth guide for the illustrative sofa · illustrative mask · preliminary · refinement mask · final. |
| `product-assets.jpg` | Processed references: Columnar Tables (hidden part completed, 18 % estimated), Oliva "1 Wall Sconce" (one piece of the set), Torché Lamp, Side chair. |
| `app-render-scene-refined.jpg` | The app's own render path (`renderVersion`) on a saved design: `fidelity=scene_refined`, 7/7 products, illustrative sofa + rug listed as not for sale. |

Excluded by the quality gate (not placed, reported): Seashell Pendant (only photo cut out as one flat colour),
Luna Dome Black Pendant (all 4 photos: wall kept behind the pendant / fragmented mask).
CPU time (4 cores, no GPU): living 189 s engine (illustrative 117 s + refinement 65 s), cached illustrative pass
on re-render 0 s; catalog-only 67 s; app render path 382 s including product processing.

# Update 8 acceptance — SFD-only 3-D reconstruction engine

All products are real Shaheen Farouk Designs catalog items at their catalog variant sizes. Everything ran locally on
this container (4 CPU cores, 15 GB RAM, **no GPU**), $0.

Reproduce: `pnpm ai:local`, then
`pnpm catalog:reconstruct-3d --product "Torché Lamp" --variant "H 110" --product "Geometra Planter Pots" --variant "H 75" --product "Columnar Tables" --variant "D 30" --out <dir>`
and `pnpm eval:room-3d --room <empty_room.jpg> --out <dir>`.

| File | What it shows |
|---|---|
| `poc-Torch_Lamp.jpg` | **Simple product.** SFD photo → mask → isolated → mesh input → the same mesh from 6 cameras (front, ¾, right, rear, left, elevated). Surface of revolution: 21,342 vertices / 42,240 faces, 32.4 × 32.4 × 110 cm (catalog H 110; width not in the catalog), silhouette 94 %. The chosen photo shows the white version of the lamp; the catalog has no colour variant. |
| `poc-Geometra_Planter_Pots.jpg` | **Multi-object photo.** The photo shows three different Geometra pots (with plants); the 50 × 50 × 75 cm pot is isolated without its neighbours or plant. TripoSR: 33,361 vertices / 64,608 faces, 48.7 × 32.8 × 75 cm vs catalog 50 × 50 × 75 (depth −34 %: the unseen depth is inferred, reported, not stretched). The offset-panel step is the real design. |
| `poc-Columnar_Tables.jpg` | **Incomplete / occluded product.** The table stands behind armchairs in a styled scene. The 2-D generative completion (shown, labelled "est.") invented a side flap, so it was **not** used for the mesh: the round table is rebuilt by revolution from the authentic cut-out, the hidden side follows from symmetry. 30.4 × 30.4 × 55 cm vs catalog 30 × 30 × 55 (+1.3 %), silhouette 94 %. |
| `meshes/*.glb` | The actual meshes (GLB: positions, normals, UVs, baseColor texture, PBR material; metres, +Y up, front +Z, origin at the base centre). Open in any glTF viewer. `*.report.json` = stats, validation, dims, method. |
| `room-before-after.jpg` | Same empty room. Top: the update-7 path (flat photo composite — note the damaged completed table photo pasted as is). Middle (version A) and bottom (version B): the 3-D engine, different quantities (2/1/2 vs 3/2/1), positions and rotations; shadows cast by the meshes; light direction estimated from the window. |
| `rotation-strip.jpg` | One planter instance turned 0° / 90° / 180° / 270° in place in the room: four different sides of the same mesh. |
| `scene-A.json`, `scene-B.json` | Scene description: per instance id, product id, variant id, mesh reference, position (m), rotation (°), size (cm), bounding box, support surface, confidence, visible pixels, screen box; collisions; light estimate. |
| `app-render-3d.jpg` | **The real app path** (`renderVersion` on a saved design in the app's room): 4 catalog pieces as meshes (Atlas Table, 2 × Nero Side Table, The Imprint Vase standing on the table's real top), fidelity `render_3d`, 231 s including mesh builds. Three items were **excluded, not faked**, and listed to the user as "Not shown in 3-D": Soluna Lamp (the cut-out lost the middle of its white base → mesh in two pieces), Oliva Limestone Set (wall piece reconstructed 55.6 cm deep), Alabaster Planter Pots (open half-shell, footprint 76 %). |
| `room-report.json` | Requested vs instantiated vs visible per product, render times, collisions (0), non-catalog objects (0). |

Validation numbers: quantities A 5/5, B 6/6 instantiated and visible; 0 collisions; 0 unauthorised objects; render
≈ 2 s per 1024 × 768 frame (SwiftShader CPU WebGL); mesh build 0.1 s (revolution) / ≈ 35–45 s (TripoSR, CPU).

# Decisions (ADR log)

1. **PGlite + socket server for local Postgres** instead of Docker/Supabase CLI — zero install on Windows, real
   Postgres SQL so migrations move to Supabase unchanged. PGlite serialises connections: no AI/network I/O inside transactions.
2. **Local session auth (scrypt + hashed session tokens)** for the $0 local prototype. `profiles.id` is designed to equal
   `auth.users.id` on Supabase; only `src/server/auth/session.ts` changes. RLS for Supabase lives in `supabase/rls/`.
3. **Catalog source = WooCommerce Store API** (public, read-only, official store; founder-authorised). Prices are integer
   minor units, USD as published; no FX conversion. Missing data stays null.
4. **Provider-independent AI**: one OpenAI-compatible text/vision provider covers Pollinations, Gemini (free tier) and
   Ollama; image providers: Pollinations reference editing (free key), Pollinations keyless (text-only, labelled), demo composite (tests).
   No paid fallback exists.
5. **Rules engine** (EN/AR keyword parsing + deterministic budget-aware planner) is the zero-key path and LLM safety net.
6. **Model picks aliases (P1V2)** from a ≤60-item candidate set; ids/prices mapped and validated server-side.
7. **Render failure keeps the plan** (image_status=failed) and refunds credits; edits mark images `stale` instead of pretending.
8. **Postgres job queue** (SKIP LOCKED claim, leases, idempotency keys) + separate worker process; no Redis.
9. **Next.js 15.5** (maintained backport line) over 16.x to stay on well-known APIs; TypeScript 5.9 (not the 7.x native port).
10. **Free failover chain instead of one provider** (2026-12-02): keyless/free services rate-limit per IP, so images
    go Pollinations-edit(key) → HF FLUX Kontext → HF Qwen-Edit → local engine → keyless text-to-image, with
    per-provider cooldowns. Text: configured LLM → keyless Pollinations → rules.
11. **Local engine = LCM-Dreamshaper v7 (MIT) + ControlNet Canny v1.1 (OpenRAIL)** in a small FastAPI server:
    runs on CPU with no account; canny edges of the room photo keep architecture. Tuned: strength 0.95,
    control 0.6 until 60% of steps, 6 LCM steps, guidance 1.8. Rejected: SDXL-Turbo (licence/size), FLUX locally (VRAM).
12. **Model output is clipped, not rejected** (Zod transforms): free models return long strings; dropping a valid plan for that was wrong.
13. **Real-product composite renders** (update 4): text prompts cannot reproduce a specific SKU, so renders paste the
    merchant's own photos (BiRefNet-lite cut-outs, MIT) into the room photo at real sizes; AI is limited to blending
    light, and product pixels are restored afterwards. Honest by construction; works even with no AI service.
14. **Placement in real centimetres, not screen slots** (update 6): products are laid out on the floor plane in cm
    (camera model from Depth Anything V2 + floor/ceiling lines + door height), then projected. This is what makes
    quantity (every unit is an instance), size (px/cm from distance) and collisions measurable and testable.
    Rejected: per-role screen fractions (old compose.ts — sizes drifted with the photo, quantities capped at 2).
15. **One piece per product photo, verified** (update 6): Grounding DINO decides what the photo contains (isolated,
    styled scene, several pieces, set); SAM segments exactly one piece from point prompts; BiRefNet only refines
    edges where it agrees with SAM. Each reference gets a confidence and a ready/ambiguous/unusable status that is
    shown to the user. Rejected: whole-photo matting (merged the three tables of a multi-product photo into one).
16. **Height-first sizing inside the catalog box** (update 6): the catalog W×D×H bounds the silhouette; tall pieces
    fit by height, wide-low pieces by width; photos that cannot fit are flagged, never stretched.
17. **AI blending must keep the placement** (update 6): a GPU edit is kept only if the products are still where they
    were placed (alignment check); otherwise the exact composite is shown — quantities and sizes stay truthful.
18. **ONNX sessions without the CPU memory arena** (update 6): the arena grew per input shape (each product photo has
    another size) and the process reached 13.5 GB; without it peak is ~2.6 GB on 16 GB machines.
19. **Scale cues are checked, never trusted blindly** (update 6): one bad cue (a wall or window detected as a "door",
    a floor edge hidden by furniture) once set a 469 cm camera height and shrank every product. Doors must be
    door-shaped, a hidden floor edge falls back to the frame width, and camera height stays within 90–220 cm.
    Catalog sizes follow the same rule: unusual merchant values are used and flagged; only impossible ones are replaced.
20. **[Superseded by 24]** **Generative refinement around real pixels, not 3-D meshes** (update 7): single-photo 3-D models (TripoSR, SF3D,
    Hunyuan3D-2) need a CUDA GPU and invent the unseen sides; re-rendered meshes also lose the merchant's exact
    pixels. The scene engine instead places the real cut-outs in a depth-calibrated scene and lets the local
    SD-1.5 + depth/edge ControlNet engine inpaint only contact zones, outlines and illustrative furniture; product
    interiors are kept and relit, with an identity check that restores the original pixels when a piece drifts.
21. **A broken cut-out is never placed** (update 7): the asset quality gate rejects flat-colour, fragmented or ragged
    masks; another authentic photo is tried, else the product is listed as "needs review" (no whole-photo fallback).
    Hidden parts are only estimated when the estimate validates, and are labelled as estimated geometry.
22. **[Withdrawn in update 8 — see 25]** **Illustrative furniture is labelled and unpriced** (update 7): `INTERIOR_MODE=complete_interior` (default) may add a
    sofa/rug the catalog does not sell so the room reads as finished; it is listed as "not a catalog product", has no
    price or link and never enters the subtotal. `catalog_only` turns it off.
23. **Product semantics before placement** (update 7): category + name + variant decide function, mount and allowed
    rooms. A variant naming a different object wins ("Mirror Only", "1 Wall Sconce") and gets its own one-piece asset
    (`product_assets.variant_key`); sinks/fountains/samples never land in the wrong room.
24. **Real 3-D meshes, CPU, $0** (update 8): TripoSR (MIT) runs on CPU in ≈ 30–45 s per product (verified on 4 cores,
    no GPU), so the scene is built from textured meshes rendered with the room photo's camera. Rejected: SF3D
    (gated, non-commercial-style licence), Hunyuan3D-2 (licence excludes EU/UK/KR), TRELLIS (CUDA only), Blender/bpy
    (no wheel for Python 3.13 here; Three.js in headless Chromium gives PBR + shadows with no install).
25. **SFD catalog only** (update 8): no generated, illustrative or "concept" furniture in any render. `INTERIOR_MODE`
    and the "AI concept" render style were removed; when the real-product render cannot run, the version shows no
    image with the reason, never a generator's invention.
26. **Round products are rebuilt by revolution from the authentic cut-out** (update 8): one photo fixes the shape of a
    rotationally symmetric object exactly, and its hidden side follows from symmetry, so the generative 2-D completion
    is not used for them. Applied only when the catalog describes the piece as round and the silhouette passes the
    symmetry test; everything else goes to TripoSR.
27. **A mesh that fails validation is never rendered** (update 8): silhouette, catalog proportions and depth checks;
    `needs_review` meshes leave the item out of the 3-D render with a visible note. The 2-D path remains only as a
    fallback and is labelled "2D Preview".
28. **Build each product from its shape, not one model for everything** (update 9): a turned pot is a surface of
    revolution, a square planter is a prism, wall art is a panel, a table is a slab on legs; TripoSR stays for organic
    pieces (≤ 1 run per product). Simple constructions follow the photo exactly and take catalog sizes as hard
    constraints; TripoSR guesses the unseen depth. No new model was downloaded.
29. **"Approximate" is a status, not a pass** (update 9): a mesh with an estimated part (hidden bottom, straight depth
    not photographed) is rendered with a visible "Approximate 3-D" note; any failed check (size off beyond the class
    tolerance, silhouette, hidden share) is `needs_review` and not rendered. Tolerances are never loosened to let a
    product through (the Alabaster H50 photo/catalog conflict stays `needs_review`).
30. **The picture is guided by a drawn plan, not by a sentence** (2026-12-28): the planner's exact positions and sizes are
    drawn into the client's room photo with the real product photos; the image model turns that drawing into a
    realistic photo. This fixes position, size and quantity, and removes the five-product limit (every product is
    in the drawing even when the service takes fewer reference photos). The drawing itself is never shown as a result.
31. **Every picture is checked against the plan before it is shown** (2026-12-28): a 51 MB vision model (DINOv2-small,
    shipped with the app, runs on any CPU) compares each planned place with the empty room and the drawing. Missing,
    swapped, wrongly sized or added objects are corrected at most `AI_MAX_GENERATIONS` − 1 times. Limits are never
    loosened to raise the score. Hanging lamps are measured from their outline.
32. **Corrections and edits touch only their own area** (2026-12-29): the part around the wrong or changed piece is
    zoomed, drawn from the plan, finished by the model and put back; finished neighbours keep their pixels. After an
    edit, unchanged products keep their exact place. Removing a product puts the client's own room back, without AI.
33. **Small hanging lamps get their size in words** (2026-12-29): the model drew lamps of about 3 % of the picture
    width up to 1.9× too wide. Stating the share fixed it in the first test; dropping the product photo lost the design,
    and a strong zoom made the model invent another room.
34. **Windows, doors and plain wall are read from the photo** (2026-12-29): colour and edges per 16-px cell, no extra
    model, so it works for every user. The optional detector still adds what it finds.
35. **Budget: exact search, not greedy** (2026-12-28): integer optimisation over variants and quantities. Three or more
    named products are the client's own list: nothing is added to it. When the list cannot fit the budget the app
    says what it costs and what it left out.
36. **The free text model is used at most once per design, never for a named list** (2026-12-29): it answers once per
    45 s, which added about 50 s, and the optimiser decides the selection anyway.
37. **Benchmark on our own CPU** (2026-12-28): the same open model (FLUX.2-klein-4B) runs in this development container
    (3–5 min per picture), so quality is measured without the free online quota (about 7 pictures a day).
38. **AR page is a static page with model-viewer** (2026-12-29): `public/view3d`, no app install, no paid SDK, size
    locked. Only products that a person looked at from all sides are published: two meshes that passed the automatic
    check had holes. Round pieces of one material are rebuilt from their outline with a clean surface sample.
39. **"Move …" is a stored wish, not a pixel edit** (2026-12-29): the design keeps where the client wants a product
    (`plan.moves`); the planner finds a free place that fulfils it by the normal rules, and only that piece is redrawn.
    If it is impossible the piece stays where it was and the design says why.
40. **One known length fixes the room** (2026-12-29): the client may type the back wall width or the ceiling height; the
    whole scene is rescaled. Numbers that cannot fit the photo (off by more than 2.5×) are refused.
41. **`.gitignore` rules for folders start with `/`** (2026-12-29): `out/` had hidden the source folder `src/app/api/out`,
    so "View in store" was a dead link in every build made from Git (installers up to 0.3.0 and the first demo zip).
42. **The planner sees what already stands in the room** (2026-12-29): patches of the photo that are not plain floor or wall
    (chairs, desks, bags) are marked with the same small model that checks the pictures, and kept free. Objects are not named.
43. **Permission to send the room photo is asked once per account** (2026-12-29), stored with the account, and can be
    refused: then the app plans and prices but makes no AI photo.
44. **The demo zip is started on a clean Windows machine by GitHub** (2026-12-29), when its start files change or by hand
    (`.github/workflows/demo-zip.yml`): unzip, start, sign in, one design. It tests the zip, not the installer.
45. **Clean product photos are picked by hand** (2026-12-29): `refs-picked.json` names, per product, the merchant photo that
    shows one piece alone. The cut-out is made on our own computer and looked at by eye; doubtful ones are left out. Only
    products with a clean cut-out are offered in designs; the whole catalog stays visible in the catalog page.
46. **Products are recognised by their page name, not only by the photo address** (2026-12-29): the shop changes its photo
    list, and one test machine probably received an older product list from the shop's cache.
47. **A lampshade must keep its colour** (2026-12-29): the check accepted lit lamps too easily (terracotta drawn amber or
    pale yellow). It now rejects them, and the correction redraws only the lamp, zoomed in. Telling the model "switched
    off" or "keep the colour" in the first picture did not help; recolouring the pixels looked dull and was dropped.
48. **Hanging lamps are sized by their width** (2026-12-29): the catalog height often includes the neck or cord.
49. **The check also looks at the parts of a product** (2026-12-29): a black table drawn with a white top passed, because its
    average colour was right. One connected part that differs on more than 10 % of the product now fails it (right products: at
    most 3 % in about 200 checks; the white top: 21 %). Mirrors are left out: they reflect. Lamps: see 54.
50. **A lamp's cord must reach a free ceiling** (2026-12-29): in room E the pendant was planned right under the ceiling fan and
    looked as if it hung from it. The planner now moves it beside the fan.
51. **Arabic requests are read in any spelling** (2026-12-29): أ/إ/ا, ة/ه, ترابيزة/طرابيزة, prefixes and the forms for two.
52. **Each colour of a product has its own photo** (2026-12-29): the Noura planter is sold in blue and red, but only the blue
    photo was in the pack, so a red one would have been drawn blue. Both are in now; a test guards it.
53. **On phones the app leads to the next step** (2026-12-29): after the room photo it opens the Assistant, after the products
    it opens the design with the question about the picture. The menu has its own row, nothing is cut off.
54. **Lamps: a part that turned much darker is wrong** (2026-12-29): a white floor lamp was drawn with a black foot and the check
    only said "uncertain", which is not corrected. Switching a lamp on never makes a part much darker, so that is now a wrong
    product (right lamps: at most 1 % of the area in about 80 checks; the black foot: 66 %; limit 10 %).
55. **Too large in both directions is wrong from 1.3×** (2026-12-29): a small side table drawn 1.4× too large passed, because
    small pieces have a wide tolerance (one step of the measurement is a large share of them). Width and height together are
    a safer sign: right pieces reach at most 1.26, that table 1.34.
56. **The instruction names the colour of plain products** (2026-12-29): with products the benchmark had not seen before, one
    product's colour ran into another (a white table lamp became olive green like the wall lights). The colour is measured on the
    product photo ("white table lamp"); patterned pieces get no word, because one word would mislead. Same scenes and seed:
    olive lamp → off-white, yellow terracotta shade → orange-terracotta, a brown one stayed brown. In one of the four scenes the new picture had an extra wall lamp nobody asked for (one seed, so it may be chance).
57. **Very small or different-looking pieces are "please check", not "right"** (2026-12-29): two tiny wall lights with another shape
    passed with a likeness of 0.58 and 0.64. Below 0.70 the check now says it is not sure (right products: 0.71 and more, one
    tiny pendant 0.66). Below 0.55 it stays "wrong".
58. **Eleven cut-outs were looked at again** (2026-12-29): ten had a piece of studio floor attached or a damaged rim and were made
    again; the Cube Chair was taken out, because its only photo shows a closed block and the AI drew an armchair from it.
59. **Small objects inside a patch of light are found** (2026-12-29): an extra wall lamp with its own glow was counted as light on
    the wall. The check now looks for sharp new edges inside such a patch where the room was plain. On 41 pictures this found the
    lamp and gave no new false alarm.
60. **A correction changes only the piece** (2026-12-29): corrected lamps left visible boxes of another light, the rest of the old
    lamp, or a floor shadow in the air. Now the light is matched along all four sides of the area, walls and floor inside it come
    from the client's own photo, an old lamp that hangs beside its place is cleared as well, and a shadow below a hanging lamp is
    removed. No extra AI call. The thin cord is kept (the first version of this rule erased it).
61. **Two far-apart mistakes are corrected in one zoomed request** (2026-12-29): a correction used to send one crop around all
    wrong pieces, so with two far-apart small pieces the model saw them tiny and drew them wrong again. Now it gets two zoomed
    parts next to each other with a white line between them. Still one AI call. Very small pieces are zoomed up to 3.5× (was
    2.5×). Where the answer does not differ, the picture's own pixels stay, so there is no visible edge.
62. **A piece with a missing top or foot is wrong** (2026-12-29): a floor lamp drawn 22 % too short and a pendant without its
    upper part (31 %) passed. The check now compares the top and bottom rows of the planned piece with the client's empty room.
    Pieces that look right lack at most 8 %; the limit is 15 %. On 49 labelled pictures it changed no verdict on a right piece.
63. **What is removed takes its shadow with it** (2026-12-29): where an old or unplanned piece was cleared, a faint patch of its
    shadow or colour stayed on the floor. The shadow is now followed as far as it is connected, and exactly that part is replaced
    by the client's room photo. Where the shadows of two pieces touch, each part belongs to the nearer piece; a piece that stays is
    protected as it was really drawn, not only as planned. Where the wrong piece covered another one (a lamp on a table), the
    covered spot is drawn anew. The light is measured only where the
    picture and the room photo differ evenly: leaves behind a window had tinted a ceiling green. No AI call.
64. **Small mirrors and wall lights get a size sentence, wall lights no cord** (2026-12-29): like small lamps they came back up to
    twice too big. A wall light next to a hanging lamp once got a cord; a cord above a wall light is now dropped.
65. **The colour of a right piece is brought to its product photo** (2026-12-29): the model draws the terracotta lamp more orange or
    darker than it is, in almost every picture. When the check recognises a plain-coloured piece, its hue and colour strength are
    corrected to the photo in the light of the room; shadow, shine and texture stay. No AI call. Colour distance of that lamp:
    before 12–28, after 1–6. Pieces the check calls wrong are not recoloured but drawn again (a glowing yellow shade would become
    pink glass). Patterned pieces, mirrors and plain brightness differences are left alone.
66. **A hold-out test with products no rule had seen** (2026-12-29): the scores on the known scenes were good because rules were made on
    them. Products are now chosen by a fixed rule (hash of the name) and tested with frozen code; the result is reported as it is.
67. **What the hold-out showed, fixed afterwards** (2026-12-29): (a) pale warm products were called "white" in the request and came
    back pure white; they are now "cream", "beige" or "taupe"; (b) the colour step could not give a tone back to a piece drawn
    colourless; now it can; (c) a speckled lamp drawn smooth passed the check; a new rule finds a lost surface pattern (right pieces keep
    45 % or more, that lamp 13 %, limit 30 %).
68. **Filling a cleared place** (2026-12-29): the light is measured per surface (wall from wall, not from the sunny floor below) and what
    is left of the difference is spread smoothly from the border inwards, so no patch can be seen.
69. **A missing piece leaves nothing behind** (2026-12-29): after the last correction the client's room is put back where a piece is still
    missing (no pale ghost, no lonely cord). The list says "Missing" and the picture agrees.
70. **Colour step, second version** (2026-12-29): shade and foot of a lamp are judged apart; beside a white piece on a pale wall only pixels
    nearer to the piece's colour than to the wall's are changed (no halo).
71. **Close look at every piece** (2026-12-29): planned and drawn piece are cut out, enlarged to the same size and compared part by part
    (upper, middle, lower third). Another lamp foot or another wall light is now "wrong"; a piece too small to judge is "not sure",
    never "right". Stricter than before; no older limit was loosened. About 4 seconds per picture, no AI call.
72. **A piece of a set is its own product** (2026-12-29): options such as "Sink Only", "Mirror Only", "Tableau" or "2 Wall Sconce" get their
    own clean photo from the shop, their own role and their own count. A search for a basin no longer returns the cheaper mirror of the
    same page. A whole set is not offered for the picture (its pieces cannot be placed one by one yet) and says so.
73. **Room sizes always say where they come from** (2026-12-29): estimated from the photo (can be off by a quarter), measured by the client,
    or measured by a device. Fit advice (too wide, too high, passage, crowded floor) uses the same number and the same words.
74. **An online copy is closed by default** (2026-12-29): a hosted server opens accounts only with an invitation code, only the first code can
    make an administrator, and designs are limited per person and per day. The old workflow that would have uploaded the whole source to a
    public Hugging Face Space as soon as a token was added is removed. For phones there is a small package with the viewer and the approved
    models only (`pnpm ar:phone-page`).
75. **3-D models are prepared once and checked, not made on the client's computer** (2026-12-29): GLB and USDZ in metres, every size checked against
    the catalog, unseen sides named as such. Pieces for which no honest model can be made are listed in `AR.md` with the reason.
76. **A phone test that needs no hosting** (2026-12-29): "Test on my phone.cmd" shares only the 3-D page and the approved models, from a small
    read-only server on 127.0.0.1, through Cloudflare's free quick tunnel. Only the e-mail addresses typed in can open it (one-time PIN,
    `cloudflared --allowed-mail`); an address that would be open is closed at once; everything ends with the window. The program is one
    fixed official version, downloaded only after a yes and used only when its SHA-256 is right. Not tried over the internet yet: that
    starts on the founder's computer, by the founder.
77. **The room gets its own colours back** (2026-12-29): the model "corrects" strongly coloured or dark rooms (an ochre wall came back
    olive, a dark hall came back bright). One colour transform for the whole picture is measured on everything that is not a product and undone
    (`room-tones.ts`); new shadows and lamp light stay. Median distance to the client's photo on four such rooms: 13–16 → 3–5. No AI call.
78. **Furniture in the photo is told from doors and windows by its height** (2026-12-29): what stands in front of the wall and ends below about
    1.6 m is furniture and is never covered; toys, mats and sun on the floor cost a little; a chest of drawers is no longer read as a window.
79. **Only a seat may be mirrored** (2026-12-29): a mirrored pattern is not the product that is sold. A table lamp may be as wide as the table
    top; pedestal sinks stand on the floor; a bowl sink says that it needs a counter; in a very deep room the pieces are staged in front.
80. **The check looks at frames, feet and tints** (2026-12-29): a mirror frame in another colour is "wrong", a lamp foot or an unlit piece with
    another tint is "not sure"; "not sure" pieces get the correction too, and only a better picture replaces the old one. All limits were
    added, none was loosened.
81. **Away from the products the picture is the client's own photo** (2026-12-29): the model redraws the whole room and can lose a plant, turn
    a TV into a window or add a lamp. After a whole new picture, everything outside a margin around each planned piece comes from the
    photo; only the soft change of light (lamp glow, shade) is taken over (`own-room.ts`). Belongings right beside a product count too: a
    strong change that is not joined to the product goes back. No AI call, under 1 s. On the 16 saved first pictures of the two hold-outs and the new set no piece was rated worse and all invented objects were gone; a product drawn too large stays whole.
82. **The catalog counts as loaded only when the approved price list was applied to the end** (2026-12-29): the start script asked once whether
    products exist and went on without any when that question failed; a window closed during the first minute left products without prices.
    Both starts (script and Windows app) now ask until they get an answer, load again when it was not finished, and say so if they cannot.
83. **A corrected piece keeps its own colours, the wall keeps the client's** (2026-12-29): the answer for a small part was brought to the light of the
    picture as a whole; in an orange room navy stripes turned olive. Now the wall takes the whole change, the product only as much tint as brings it
    closest to its plan; if the model repainted the wall, the client's photo stays and only light and shadow are taken over (`piece-tint.ts`). A
    shadow fades out before the border of the corrected part. No AI call.
84. **The colour step also does mirror frames and pale pieces drawn too dark** (2026-12-29): glass is left alone; same rule as before (only pieces
    the check recognised). All steps between the model and the finished picture are lossless; the file is saved once, with full colour resolution.
85. **A correction may start from any picture whose room is kept** (2026-12-29), also when most pieces are wrong: the room is the client's photo now, so
    zooming in on the wrong pieces works better than a second whole picture. Still at most one correction.
86. **3-D views draw only when something moves** (2026-12-29): product viewer and room editor drew 60 times a second even at rest. On a computer
    without a graphics card that slowed the whole window; the Windows test once waited 30 s for the next page. Now 0 at rest.

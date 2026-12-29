# Benchmarks

How good are the pictures, measured. Numerators and denominators are raw; failures stay in. Targets (0 invented
products, 90 % of the pieces right, 90 % of the scenes right after at most two corrections) are targets, not claims.

## Second hold-out: unseen products AND unseen rooms (2026-12-29)

The most honest number we have. 30 products (31 pieces) that no rule had ever seen, chosen by a fixed rule (hash of the name), in six new and difficult
real rooms. Engine frozen at `dd28a0d` before the first picture; one fixed seed; all pictures counted; nothing tuned on them before scoring. Judged by eye
by Claude with every piece enlarged beside its product photo. Raw data: `scripts/bench/results/holdout-2-frozen.json`.

| Measured separately | Result | Target |
| --- | --- | --- |
| **Pieces right** (identity, shape, size, colour, material) after at most one correction | **22/31 = 71 %** (first picture 20/31) | 90 % – not reached |
| **Scenes fully right** | **0/6** | 80 % – not reached |
| Identity: clearly this product | 27/31 | |
| Shape and size | 29/31 | |
| Colour and material | 22/31 | |
| Placement makes sense in this room | 25/31 | |
| Quantity | no piece missing at the end, 1 piece added that nobody asked for | |
| Room: walls, doors, windows kept | 5/6; belongings of the client kept 5/6; colours of the room kept 2/6 | |
| False acceptance: scenes the check passed although something was wrong | 2 of the 2 it passed | 0 |
| False acceptance: pieces called right that were wrong | 6 of 27 | 0 |
| False alarm: right pieces called wrong | 1 of 22 | |
| Failed AI calls | 0 of 8 | |
| Time per picture on 4 processor cores | median 349 s, correction 217–358 s (the free online service needs 4–10 s) | |
| AI cost | $0 | $0 |

| Room | First: check | First: eye | Corrected: check | Final: eye | Scene right | Seconds | What was wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| G, child's room full of things | fail 4/5 +1 | 5/5 | not corrected | **5/5** | no | 386 | a second wall light was invented; plants, a vase and a toy of the client disappeared; lamp among the toys, planter in front of drawers |
| H, narrow orange room | pass 6/6 | 5/6 | not corrected | **5/6** | no | 344 | lamp foot honey-coloured instead of light grey, **and the check passed it**; room brighter |
| I, corner with brown walls and carpet | fail 4/5 +1 | 4/5 | not corrected | **4/5** | no | 353 | round wall light lost its black opening; brown walls became olive |
| J, deep attic with skylight | fail 2/5 +1 | 1/5 | pass 5/5 | **2/5** | no | 340 + 217 | fountain blue, small wall light without its speckles, pot without its lemons, a grey rectangle on the wall, **and the check passed it** |
| K, raw concrete room | fail 3/5 | 3/5 | fail 4/5 +1 | **4/5** | no | 301 + 358 | rough wall light drawn smooth; room much brighter |
| L, room with a dark TV wall | fail 4/5 +1 | 2/5 | not corrected | **2/5** | no | 358 | mirror frame brown wood instead of beige, sink smooth instead of rough, wall light too dark; the client's TV panel became a window |

**What it says:** shapes and sizes are nearly solved (29/31); **colour and material are the weak point** (22/31), above all in strongly coloured or dark
rooms, which the free model also "corrects" to neutral light. The check does not yet notice every wrong tone.

### The same six scenes after the improvements – NOT independent
The engine was changed after looking at the results above, so this only shows that the found faults were fixed. It never replaces the numbers above.
Judged with the same strictness; data: `scripts/bench/results/holdout-2-after.json`.

| | Frozen engine (independent) | Improved engine (not independent) |
|---|---|---|
| Pieces right | 22/31 (71 %) | **25/31 (81 %)** |
| Scenes fully right | 0/6 | **2/6** |
| The right product | 27/31 | 31/31 |
| Shape and size | 29/31 | 29/31 |
| Colour and material | 22/31 | 25/31 |
| Well placed | 25/31 | 26/31 |
| Room, belongings and colours kept | 2/6 | **6/6** (in one room a large pot is placed on top of toys and hides them) |
| Objects nobody asked for | 1 | 0 |
| Wrong pieces the check let pass | 6 | 3 (2 of them in one scene that "passed") |
| Time for a design, one correction included | median 349 s | 431–682 s (two test programs shared the processor) |

What changed: the picture is the client's own photo away from the products; a corrected piece keeps its own colours (they were mixed with an orange wall);
mirror frames get the colour of the photo; shadows end softly. **Still wrong:** a rough surface drawn smooth, a cream lamp drawn pure white, a taupe lamp drawn
dark brown, a 20-pixel wall light, a mirror a third too tall. These are faults of the small free model on small or rare pieces; the app names three of
the six itself. 16 older corrected pictures were done again with the new steps: no piece was rated worse, the room is closer to the photo in all of them.

Room photos (used only to test, not in this repository), all listed as [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) in Open Images:
[DSC_0356](https://www.flickr.com/photos/chop/8415043585) by Leon Wilson; [Our room](https://www.flickr.com/photos/gromgull/5460533515) by Gunnar Grimnes; [Master Bedroom Closet](https://www.flickr.com/photos/fuzzcat/5818757665/) by Kate Haskell; [Wow that's yellow](https://www.flickr.com/photos/juhansonin/318623998) by Juhan Sonin; [Statsi Prison](https://www.flickr.com/photos/oh-berlin/7092840045) by Oh-Berlin.com; [Sample suite layout at the Ülker Sports Arena](https://www.flickr.com/photos/davidcjones/5862419127) by David Jones.

## Known scenes and first hold-out (2026-12-29)

What was measured: the picture as the app shows it, first after one AI picture, then after **at most one** automatic correction. All
pictures of a set are counted, none was left out or picked. One fixed seed. AI cost: **$0** (own processor). Raw numbers:

| Set | Pictures | Pieces right (eye) | Scenes fully right (eye) | Scenes passed by the check |
| --- | --- | --- | --- | --- |
| Main set, first picture | 26 scenes, 118 pieces | 105/118 | 13/26 | 13/26 |
| Main set, after one correction | same | 117/118 | 25/26 | 24/26 |
| New products, first picture | 5 scenes, 36 pieces | 22/36 | 0/5 | 0/5 |
| New products, after one correction | same | 34/36 | 4/5 | 2/5 |
| **Hold-out, code frozen before**, first picture | 5 scenes, 32 pieces | 19/32 | 0/5 | 1/5 |
| **Hold-out, code frozen before**, after one correction | same | **23/32** | **0/5** | 4/5 |
| Hold-out again, after fixing what it showed | same | 29/32 | 3/5 | 4/5 |
| Old method (words only), first picture | 2 scenes, 10 pieces | 6/10 | 0/2 | – |

Targets of the founder: 90 % of the pieces, 90 % of the scenes, nothing added. **Reached on the known scenes, not reached on unknown
products.** Added or doubled products left in a finished picture: 0. In first pictures: 1 in the new-product set, 2 in the hold-out
set; the check found all three and they were removed without AI.

**How far to trust this**
- The main set and the new-product set were used to find and fix mistakes, and corrections were made again after a fix (28 correction runs
  for 17 scenes). They show what the present code does with these scenes, **not** what to expect elsewhere. At the first try with the
  new products the corrections gave 32/36 pieces.
- The **hold-out set** is the honest number: offered products that no rule was ever tried on, chosen by a fixed rule (hash of the
  name), with the code frozen before the first picture (`6ea0bea`). It is small: 5 scenes, one seed, the same five rooms.
- First pictures of the main set were made with code `3e6ffb2`; the check, the colour step and the corrections are the code of `6ea0bea`. The later code was run over both sets again: no verdict got worse, the pictures look the same.

### Hold-out set (frozen code)
Five scenes with thirteen products (two sets) that no rule had seen, in five known rooms; code frozen at `6ea0bea`.

| Scene | First: check | First: eye | Corrected: check | Corrected: eye | After the fixes below: eye | Seen by eye with the frozen code |
| --- | --- | --- | --- | --- | --- | --- |
| B-H1 | 4/6 fail | 3/6 | 6/6 pass | 4/6 | 5/6 | wall disc white instead of champagne; lamp foot a plain ball |
| C-H1 | 6/6 pass | 4/6 | not corrected | 4/6 | 6/6 | speckled pendant drawn smooth; wall disc white |
| E-H1 | 5/6 fail | 2/6 | 6/6 pass | 3/6 | 6/6 | wall disc white; lamp foot dark grey; fountain without its deep ribs |
| A-H2 | 6/7 +1 fail | 6/7 +1 | 7/7 pass | 7/7, patch of light on the wall | 7/7 | first: pendant missing, a wall lamp added |
| D-H2 | 4/7 +1 fail | 4/7 +1 | 5/7 fail | 5/7 | 5/7 | pendant a grey ghost; wall light blurred |

**What it says:** with products it does not know, the frozen app got about 7 of 10 pieces right after one correction and no scene
without a visible mistake. The check passed 30 pieces, the eye 23: it missed pale colours, a lost surface pattern, a changed lamp foot
and the patch of light.

**Fixed afterwards** (commits `a925ef3`, `8ea6dac` and the one with this text): pale warm colours are named and given back; a lost
pattern is found; shade and foot of a lamp are coloured apart; no patch of light where an object was removed; a piece that stays
missing leaves no ghost. The same scenes then: 29/32 pieces, 3/5 scenes by eye. This second number is **not** independent any more.
Still wrong: a lamp foot of another shape passes the check (B-H1); very small wall lights (16 pixels wide in D-H2).

### Main set, every scene
| Scene | First: check | First: eye | Corrected: check | Corrected: eye | Seconds | Seen by eye |
| --- | --- | --- | --- | --- | --- | --- |
| A-P1 | 1/1 +1 fail | 1/1 | not needed |  | 260 | false alarm of the check: the table's own long shadow |
| B-P1 | 1/1 pass | 1/1 | not needed |  | 251 |  |
| C-P1 | 0/1 fail | 0/1 | 1/1 pass | 1/1 | 241 + 157 | first: side table drawn about 1.4x too large |
| D-P1 | 1/1 pass | 1/1 | not needed |  | 242 | about 1.1x |
| E-P1 | 0/1 fail | 0/1 | 1/1 pass | 1/1 | 311 + 224 | first: side table drawn about 1.5x too large |
| A-P3 | 3/3 pass | 3/3 | not needed |  | 290 |  |
| B-P3 | 2/3 fail | 2/3 | 3/3 pass | 3/3 | 250 + 277 | first: lamp foot black instead of white |
| C-P3 | 3/3 pass | 3/3 | not needed |  | 304 | side table ~8 % wider |
| D-P3 | 3/3 pass | 3/3 | not needed |  | 323 |  |
| E-P3 | 2/3 fail | 2/3 | 3/3 pass | 3/3 | 342 + 271 | first: lamp foot black instead of white |
| A-P5 | 5/5 pass | 5/5 | not needed |  | 297 |  |
| B-P5 | 4/5 fail | 4/5 | 5/5 pass | 5/5 | 270 + 301 | first: pendant lit, brown-amber instead of terracotta |
| C-P5 | 4/5 fail | 4/5 | 5/5 pass | 5/5 | 225 + 171 | first: pendant lit, amber instead of terracotta; corrected: pendant hangs behind the ceiling fan of the room |
| D-P5 | 4/5 fail | 4/5 | 5/5 pass | 5/5 | 280 + 266 | first: pendant lit, pale yellow instead of terracotta; corrected: pendant dusty terracotta after the colour step |
| E-P5 | 5/5 pass | 5/5 | not needed |  | 356 | planned under the ceiling fan (planning, fixed since) |
| A-P5Q | 4/6 fail | 5/6 | 5/6 fail | 6/6 | 278 + 279 | first: right side table drawn with a white top (it is black) |
| B-P5Q | 5/6 +2 fail | 5/6 | 6/6 pass | 6/6 | 556 + 249 | first: pendant about 1.4x too large and beside its planned place |
| C-P5Q | 6/6 pass | 6/6 | not needed |  | 366 | faint grey smudge on the wall beside the pendant |
| D-P5Q | 6/6 pass | 6/6 | not needed |  | 350 | the room's bare bulb was replaced by the pendant, as planned |
| E-P5Q | 6/6 pass | 6/6 | not needed |  | 455 | pendant planned under the ceiling fan: planning fault, picture follows the plan |
| A-P8 | 8/8 pass | 8/8 | not needed |  | 339 | big planter a little darker than its photo |
| B-P8 | 7/8 +1 fail | 7/8 | 8/8 pass | 8/8 | 253 + 156 | first: pendant glows amber instead of terracotta; black planter darker than its photo |
| C-P8 | 7/8 fail | 7/8 | 8/8 pass | 8/8 | 373 + 424 | first: pendant lit up pale yellow instead of terracotta; it also hangs in front of the room's own ceiling fan |
| D-P8 | 7/8 fail | 7/8 | 8/8 pass | 8/8 | 553 + 371 | first: pendant drawn lit, pale yellow instead of terracotta; corrected: pendant slightly pink |
| E-P8 | 8/8 pass | 7/8 | not corrected |  | 1831 | flowered planter: gold rim lost, two birds instead of a bird and lemons; the check passes it |
| F-F3 | 3/3 pass | 3/3 | not needed |  | 230 | planter planned in front of the desk |

Sets: P1 3/5 → 5/5 scenes right by eye, P3 3/5 → 5/5, P5 2/5 → 5/5, P5Q 3/5 → 5/5, P8 1/5 → 4/5, office 1/1.
Judged again at the end with all 118 pieces enlarged beside their product photos: one label changed (E-P8, a fault the check passes).
The check failed two good pictures: A-P1 (a long shadow counted as an object) and A-P5Q (a dark lamp it was not sure about).

### New products, every scene
| Scene | First: check | First: eye | Corrected: check | Corrected: eye | Seconds | Seen by eye |
| --- | --- | --- | --- | --- | --- | --- |
| A-N1 | 4/6 fail | 4/6 | 6/6 pass | 6/6 | 274 + 372 | first: pendant without its upper part; wall light is another lamp |
| C-N2 | 5/8 fail | 5/8 | 8/8 pass | 8/8 | 363 + 373 | first: chair turned into an armchair with a seat; mirror 1.5x and another shape; floor lamp's shade too short (0.78 of the height) |
| D-N2 | 5/8 fail | 5/8 | 7/8 fail | 8/8 | 406 + 281 | first: chair turned into an armchair with a seat; mirror 1.45x and another shape; pendant without its wooden top, beside its place; corrected: mirror about 1.2x too large |
| A-N3 | 4/7 fail | 4/7 | 5/7 fail | 7/7 | 324 + 372 | first: white table lamp drawn as an olive copy of the wall light; both wall lights drawn as shaded lamps |
| D-N3 | 5/7 +1 fail | 4/7 +1 | 6/7 fail | 5/7 | 268 + 262 | first: white lamp drawn olive; both wall lights too big and another shape; second vase added (side table colour fixed by the colour step); corrected: left wall light 2x too large and doubled, right one with a wrong lower shade |

The Cube Chair (in C-N2 and D-N2) is no longer offered. Wall lights are the weakest group: only 40–60 pixels tall, they often
come back with another shape, and the check is unsure about small right ones as well.

### Time
One picture on 4 processor cores without a graphics card: median about 290 s, corrections median 266 s (148–424). In the app the free
online service needs 4–10 s per picture (see "Live runs").

### Colour words in the request (tried, kept)
Naming the colour ("white table lamp") for plain products, four scenes, first pictures by eye: 16/23 pieces against 15/23 without.
Too small a difference to call it proven; it costs nothing.

## What is tested
- **Rooms:** five empty real rooms: A straight-on, B deep and wide, C angled with a wood floor and a fan, D angled with
  a glass wall, E corner view with sun on the carpet. F is a cluttered office, the hard case. The photos have no licence for
  publishing, so they are not in Git (`storage/bench/rooms/`, private development use only).
- **Product sets** (approved CSV catalog only, official photos): P1 one side table · P3 coffee table, side table, floor
  lamp · P5 adds a pendant and a planter · P5Q four products, six pieces (two side tables, two planters) · P8 eight products
  with a mirror · F3 side table, planter, pendant in the office.
- **Model:** FLUX.2-klein-4B (Apache-2.0), the model of the free online service, run on our own processor with the prompt,
  guide picture and product photos the app sends. No quota, no cost, one fixed seed (1), no picking of the best result.
- **G1** = the app now (layout first, then the picture). **M0** = the app before (words and product photos only).

## How it is counted
- **Automatic:** the check that runs in the app after every picture (`src/server/ai/verify-render.ts`). Every planned piece
  must be present, look like its photo, have its colour and be about its planned size; nothing else may have appeared;
  the room must be the same room. A scene passes only when everything passes.
- **By eye:** Claude looked at every picture next to its plan and counted right / wrong / missing / double / added pieces.
  This is one reviewer, and not a person: the founder's own judgement still decides.

## Is the automatic check itself reliable?
Fourteen pictures with a known answer, checked with the final limits:

| Pictures | Expected | Result |
| --- | --- | --- |
| 10 made wrong on purpose (missing piece, empty room, wrong product, two swapped, wrong size, wrong colour, added or double piece) | fail | 10/10 fail, with the right reason |
| 4 good ones (untouched, lighter, darker, repaired) | pass | 4/4 pass |

Found by eye in the final run, then added to the check: a lampshade in another colour (right lamps turn the hue by 0–5°, wrong
ones by 15–49°, limit 10°), one wrong part of a product (right products differ on at most 3 % of their area, a black table
with a white top on 21 %, limit 10 %). A lamp's width was once measured as 2.0× instead of 1.2×, because the window frame behind it
had moved by a pixel; that is corrected. Also added since: a piece whose top or bottom is missing (cut off by more than 15 %), and a
lost surface pattern (right pieces keep 44 % or more of it, a smooth copy of a speckled lamp 13 %, limit 30 %). Error of the width now: up to about 0.1 against five lamps measured by hand.

Limits: a lamp foot of another shape, a changed painted decoration or a slightly wrong tone can pass; a small added object right beside a product can be missed; a
faint smudge on a wall is not reported; it does not judge beauty. The limits were set on these same rooms and products. On the
hold-out set the check passed 7 of 32 pieces that the eye found wrong, so **a passed picture still needs a person's look**.

## Live runs in the app (free online model, room A and C)

| Run | Result | Time |
| --- | --- | --- |
| Room A, first design, 6 pieces | 6/6 after one correction | 6.0 s + 4.2 s AI |
| Replace one product | 6/6, 4.2 % of the picture changed | 4.1 s AI |
| Remove one product | 5/5, no AI needed, 1.7 % changed | – |
| Move one product | 5/5 | 11–12 s in all |
| Room C, 7 pieces, from the unzipped demo | 7/7 first try | 9.5 s AI, 18 s in all |

## Do it again
1. Put room photos into `storage/bench/rooms/` (names start with a letter), the model as described in `scripts/bench/klein_cpu.py`.
2. `pnpm exec tsx scripts/bench/build.ts --out storage/bench/run` makes the plans.
3. `python scripts/bench/jobs.py storage/bench/run G1 A-P5,C-P8 1 jobs.json`, then `python scripts/bench/klein_cpu.py jobs.json` (4–6 minutes per picture on 4 cores).
4. `pnpm exec tsx scripts/bench/verify.ts --dir storage/bench/run --out auto.json`
5. Look at every picture **enlarged, beside its product photo** (small mistakes are not visible in the overview), write `labels.json`,
   then `node scripts/bench/summary.mjs auto.json labels.json`; table per scene: `scripts/bench/report.mjs`.
6. Failed scenes: `scripts/bench/repair.ts` makes the same correction the app makes; run it, check again.

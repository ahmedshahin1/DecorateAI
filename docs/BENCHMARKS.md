# Benchmarks

How good are the pictures, measured. Numerators and denominators are raw; failures stay in. Targets (0 invented
products, 90 % of the pieces right, 90 % of the scenes right after at most two corrections) are targets, not claims.

## Final run (2026-12-29, code `3e6ffb2`)

IN PROGRESS: the pictures are being made; this section is filled from the raw files when they are done.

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
had moved by a pixel; that is corrected. Error of the width now: up to about 0.1 against five lamps measured by hand.

Limits: a small added object right beside a product can be missed; a faint smudge on a wall is not reported; parts of lamps and
mirrors are not compared; it does not judge beauty. The limits were set on these same rooms and products, so this is not an
independent test of the check: other rooms may show new kinds of mistakes.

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
5. Look at every picture, write `labels.json`, then `node scripts/bench/summary.mjs auto.json labels.json`.
6. Failed scenes: `scripts/bench/repair.ts` makes the same correction the app makes; run it, check again.

# Status

Last update: 2026-12-29. Short on purpose: what works today and what does not. Numbers: `BENCHMARKS.md`. Next task:
`HANDOFF.md`. Older history (updates 1–19): `archive/status-history-2026-12.md`.

Words used: VERIFIED WORKING · IMPLEMENTED BUT UNVERIFIED · PARTIALLY WORKING · BLOCKED · NOT IMPLEMENTED.

| Part | Status | Evidence |
| --- | --- | --- |
| AI photo of the client's room with the real products (free online model) | PARTIALLY WORKING: 25/26 known scenes right after one correction, but with products it had never seen 23/32 pieces and 0/5 scenes (29/32 and 3/5 after fixing what that test showed) | `BENCHMARKS.md` |
| Check of every picture against the plan, bounded corrections, item states | PARTIALLY WORKING: finds missing, wrong, wrongly sized, added pieces; missed fine faults (tone, lamp foot) in 7 of 32 unknown pieces | labelled good and bad pictures |
| More than five products, quantities above one | VERIFIED WORKING up to 8 products | `BENCHMARKS.md` |
| Edit one product (replace, add, remove, quantity, colour, move) without redrawing the rest | VERIFIED WORKING in the running app (replace, remove, move); the others share the same code and have unit tests | live run 2026-12-29 |
| Products offered in designs: those with a clean cut-out photo | 111 of 391 (no dining tables or consoles yet); the catalog page shows all | `catalog-data/…/refs`, looked at by eye |
| Requests in English and Arabic, no paid language model | VERIFIED WORKING for the tested sentences | unit tests + live run |
| Budget: exact selection, honest "does not fit", best value / premium | VERIFIED WORKING | unit tests + live run |
| Doors, windows, plain wall kept clear, no extra model | VERIFIED WORKING on 5 rooms | overlays checked by eye |
| Optional room measurements | IMPLEMENTED BUT UNVERIFIED on a really measured room | unit tests + saved in the app |
| 3-D / AR page with 3 products at exact size | IMPLEMENTED BUT UNVERIFIED on real phones | simulated Android/iPhone in the browser |
| 3-D/AR button in the catalog and in a design, only for a product and size with a checked model (3 today) | VERIFIED WORKING in the browser | unit tests + live run |
| AR for all products, several products at once, QR | NOT IMPLEMENTED | Phase 4 |
| Optional 3-D render with local models | PARTIALLY WORKING (about half of the products pass the 3-D checks) | archive, update 13 |
| Windows installer 0.3.0 | Older build: does not contain the work above; unsigned | archive, update 11 |
| Demo zip (Node.js needed) | VERIFIED WORKING on Linux up to the consent question (2026-12-29); the AI picture from this build was not tried (free quota used up) | unzipped, started, used like a client; last automatic Windows test: commit `6e8661e`, not this build |
| Public website / hosting | BLOCKED: founder decision | |

## Known limits
- **Free quota:** the free online model makes about 7 pictures a day per Hugging Face account. A design needs 1–2, an edit
  1 (removing a product: 0). Enough for a demo, not for customers. Paid AI is planned by the founder after the prototype.
- **Scale from one photo is an estimate** unless the client types a measurement.
- Lamps are the hardest piece: the free model often changes size or shade colour in the first picture; the check finds it and the
  second picture corrects it. Mirrors show a plausible, not a computed, reflection.
- The five benchmark room photos have no licence for publishing: development only, never in Git or marketing.

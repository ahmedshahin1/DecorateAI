# Status

Last update: 2026-12-29. Short on purpose: what works today and what does not. Numbers: `BENCHMARKS.md`. Next task:
`HANDOFF.md`. Older history (updates 1–19): `archive/status-history-2026-12.md`.

Words used: VERIFIED WORKING · IMPLEMENTED BUT UNVERIFIED · PARTIALLY WORKING · BLOCKED · NOT IMPLEMENTED.

| Part | Status | Evidence |
| --- | --- | --- |
| AI photo of the client's room with the real products (free online model) | PARTIALLY WORKING: known scenes 25/26 right; **products and rooms it had never seen: 22/31 pieces (71 %), 0/6 scenes fully right** (targets 90 % and 80 %); the same six scenes after the fixes, not independent: 25/31 (81 %), 2/6 | `BENCHMARKS.md`, raw data in `scripts/bench/results/` |
| Check of every picture against the plan, bounded corrections, item states | PARTIALLY WORKING: finds missing, wrong, wrongly sized, added pieces; on the unseen set it passed 6 wrong pieces of 27 (tones, lost patterns) | `BENCHMARKS.md` |
| The room stays the client's own photo: colours, furniture and belongings away from the products | VERIFIED WORKING on saved pictures of 16 scenes (no AI call); right beside a product the model can still change something | `room-tones.ts`, `own-room.ts`, `piece-tint.ts`, unit tests, looked at |
| First start loads the whole approved catalog, also after an interrupted start | VERIFIED WORKING from an empty folder (391 products); Windows app: same rule, see workflow | customer journey from zero |
| More than five products, quantities above one | VERIFIED WORKING up to 8 products | `BENCHMARKS.md` |
| Edit one product (replace, add, remove, quantity, colour, move) without redrawing the rest | VERIFIED WORKING in the running app (replace, remove, move); the others share the same code and have unit tests | live run 2026-12-29 |
| Products offered in designs: those with a clean cut-out photo | 113 of 391 (no dining tables or consoles yet); the catalog page shows all | `catalog-data/…/refs`, looked at by eye |
| Pieces of a set ("Mirror Only", "Sink Only") as their own product, with their own photo and count | VERIFIED WORKING; a whole set is not placed in the picture and says so | unit tests |
| Requests in English and Arabic, no paid language model | VERIFIED WORKING for the tested sentences | unit tests + live run |
| Budget: exact selection, honest "does not fit", best value / premium | VERIFIED WORKING | unit tests + live run |
| Projects, versions, shopping list, quotation export | VERIFIED WORKING | customer journey in the browser |
| Doors, windows, furniture and plain wall kept clear, no extra model | PARTIALLY WORKING: 25/31 sensible places in six full or odd rooms; weak spots: small doors in deep attics, crowded rooms | `BENCHMARKS.md` |
| Room size: estimated / confirmed by the client / from a device, shown everywhere with its source | VERIFIED WORKING in the app; not yet compared with a really measured room | unit tests + browser |
| 3-D models: 12 products in 14 sizes, exact catalog size, GLB + USDZ | VERIFIED WORKING (size and outline checked automatically, six views looked at) | `AR.md` |
| 3-D viewer and AR button: catalog, product, design, replace dialog; QR code to the phone | VERIFIED WORKING in the browser | browser tests in Chromium and Safari's engine |
| AR on a real iPhone or Android phone | IMPLEMENTED BUT UNVERIFIED: only simulated phones so far; the founder's test decides | `AR.md` |
| Phone test without hosting (`Test on my phone.cmd`, only for the e-mail addresses typed in) | IMPLEMENTED BUT UNVERIFIED: tested with a stand-in for Cloudflare's program | `DEPLOYMENT.md` |
| Several products at once in AR, room scanning | NOT IMPLEMENTED; path in `ROADMAP.md` | |
| Closed online copy of the whole app (invitation codes, daily limits, owner account) | IMPLEMENTED, tested locally; BLOCKED for the internet: no free host fits | `DEPLOYMENT.md` |
| Demo zip (Node.js needed) | VERIFIED WORKING on Linux and on GitHub's Windows machine up to the consent question; on 2026-12-29 the free quota was used up, the app said so and offered to retry | workflow "Demo zip on Windows" |
| Windows installer | VERIFIED WORKING on GitHub's Windows machine, 14/14 steps (build 136, app code of `a3dba8a`: installed, set up, used, closed); online AI was off in that test; unsigned; pre-release, "latest" is still the older build 53 | workflow "Desktop apps" |
| macOS app | IMPLEMENTED BUT UNVERIFIED; none in build 136 (GitHub had no free Mac); last one is in build 133 | releases |
| Optional 3-D render with local models | PARTIALLY WORKING (about half of the products pass the 3-D checks) | archive, update 13 |

## Known limits
- **Free quota:** the free online model makes about 7 pictures a day per Hugging Face account. A design needs 1–2, an edit
  1 (removing a product: 0). Enough for a demo, not for customers. Paid AI is planned by the founder after the prototype.
- **Colour and material of small pieces** are the most common mistake: the free model smooths rough surfaces and changes tones. The check finds
  many of these, not all. A person should look at a picture before it goes to a client.
- **Scale from one photo is an estimate** (can be off by a quarter) unless the client types a measurement.
- Bowl sinks need a counter, which the catalog does not have: they are placed on the wall and the design says so.
- Mirrors show a plausible, not a computed, reflection.
- The older five benchmark room photos have no licence for publishing: development only, never in Git or marketing. The six new ones are CC BY 2.0
  (authors in `BENCHMARKS.md`); they are not in Git either.
- The GitHub repository is **public** today. Nothing secret or private is in it; whether it should stay public is the founder's decision.

# Product — Decorate AI

Canonical product specification (founder's startup-grade spec + AR supplement + execution instructions, 2026-12-29,
condensed). Phases: `ROADMAP.md`. What works today: `STATUS.md`. Measured quality: `BENCHMARKS.md`.

## Vision
A commercially competitive AI interior design + commerce SaaS by X Tech Agency (founder: Ahmed Shahin). Egypt first,
then international. Used by home owners, interior designers and furniture/decor merchants; shown to competition
judges, grant bodies, partners and investors. Efreshli AI is one reference point, not the ceiling. We compete on
spatial intelligence, product accuracy, budget optimisation, UX and commerce. Never copy a competitor's branding,
interface, assets or code.

The $0 budget is a constraint of the validation phase, not the product vision. Use the phase to prove feasibility,
visual quality, product accuracy, reliability and differentiation. Never promise what is not verified.

Differentiators: every placed object is a real catalog product with its real price · sizes in real centimetres ·
pictures checked against the plan · deterministic budget · conversational editing · Arabic + English · AR at true size
· provider-independent AI.

## Six engines (separate modules, structured contracts)
| Engine | Job | Code |
| --- | --- | --- |
| A Room intelligence | floor, walls, ceiling, openings, camera, scale + confidence; optional user measurements | `server/ai/room-geometry.ts` |
| B Product intelligence | identity, variant, role, mount, size, look, clean reference, pieces per photo / per sale | `server/catalog/*`, `server/ai/product-refs.ts` |
| C Layout planner | functional groups, positions in cm, clearances, collisions, orientation | `server/ai/placement.ts` |
| D Budget optimiser | integer arithmetic, priorities, alternatives (best value / premium in budget) | `server/ai/budget-optimizer.ts` |
| E Visualisation | drawn plan + authentic references → image model; the room's own colours given back; local corrections and edits | `server/ai/guided-render.ts`, `room-tones.ts`, `true-colours.ts`, `providers/` |
| F Verification + correction | compare the picture with the plan; repair, retry (bounded) or flag | `server/ai/verify-render.ts` |

The image model never decides commercial facts, prices, identities, quantities or budgets.

## Rules that never bend
- **Catalog only.** New commercial objects come only from the approved Shaheen Farouk Designs CSV (391 products). No
  invented sofas, rugs, plants, accessories. Existing objects in the client's photo stay. If the catalog lacks a
  category: say so, leave the area empty; do not force every category into a room.
- **Never confuse** a sink with a bowl, a planter with a chair, a pendant with a floor lamp, one piece with a set.
  Purchase quantity never comes from counting objects in a photo. Use the exact variant's reference.
- **Physical size matters.** Catalog centimetres drive the projected size; no shrinking to fit; show uncertainty when
  the scale is estimated. A single photo gives no exact measurements: store confidence, accept optional room
  width/length/height or a reference measurement.
- **Item states** are separate: selected · planned · rendered · missing · failed validation. Never label an item as in
  the picture when it is not.
- **Honest output.** No flat collage as the final picture, no mock or cached result shown as live, no self-reported
  "confidence" as quality. A failed picture never replaces the last valid one.
- **Privacy.** Room photos leave the machine only with explicit consent. Credentials stay server-side.

## Design rules (planner)
Living: group furniture; side tables beside seating (or the coffee table when there is no seating); lamps serve a zone;
planters complement corners; keep circulation, doors and windows clear. Bathroom: sinks need support/installation
zones; wall lights align with their mirror/sink; respect free floor. Office: respect work areas and circulation.

## Conversational editing
Commands become validated structured operations ("move the planter next to the window", "use two Nero side tables",
"keep everything except the pendant", "reduce the budget to 20,000", "warmer palette", "premium alternative"). Edit
only what was asked where the provider allows it; keep versions and undo.

## Workspace
Original room, current design, before/after, chat, product cards with verified facts, replace/variant/quantity, budget
breakdown, alternatives, versions, progress of generation AND verification. No dead controls; no object mapping shown
as exact unless it is. Competition-grade look. EN + AR.

## Augmented reality ("View in your space")
Three connected experiences on the same product ids, variants, prices, dimensions and assets: **AI Design Studio**
(photo), **3-D planner**, **live AR**. Real camera AR (WebXR / Scene Viewer / Quick Look via model-viewer), never an
overlay. Web-first, no app install, no paid SDK. Fixed true scale (no pinch-resize; size changes = another catalog
variant). Floor pieces first (side/coffee tables, floor lamps, planters); wall/ceiling pieces later. Every asset is
tied to merchant, product, SKU, variant, dimensions, photos, version, validation status and method. Products without a
validated model are marked "not yet available in AR". AR button only on capable devices, 3-D viewer otherwise. Camera
permission only on launch; no footage uploaded. QR handoff from desktop to phone needs a reachable https URL (a
localhost address does not work on a phone). Smart fit check is a later phase and never a guaranteed measurement.

## Professionals and merchants (later, architecture kept)
Designers: clients, rooms, proposals, budget comparison, quotations, share links, approvals. Merchants: catalog
import, reference preparation, quality review, recommendation statistics, clicks, verified leads.

## Architecture principles
Online web/mobile SaaS is the long-term product; the desktop/zip build is a prototype delivery method. Customers never
handle runtimes, Python, API keys, model downloads, terminals or databases. Catalog, planning, pricing and rendering
stay independently configurable; paid providers = configuration + credentials only.

## Quality targets (not current claims)
0 intentionally unauthorised products · exact prices and totals · ≥ 90 % product-instance accuracy · ≥ 90 % complete
scenes after bounded corrections (longer-term) · architecture preserved · no large mandatory downloads · $0 spend.
Every percentage is reported with numerator/denominator, failed runs included, automated and manual checks separate.

## Demo and grants
The demo shows: problem, real uploaded room, understanding, real merchant products, picture, exact prices, refinement,
budget optimisation, shopping/quotation flow, merchant/designer value. Keep one clearly labelled saved project for
when the free AI is unavailable. Never invent customers, traction, statistics, partnerships or grant eligibility.

# Roadmap

Order is binding: finish the current phase's milestone before unrelated features. $0 spend throughout.

## Phase 1 — AI visualisation accuracy and reliability (current)
- [x] Reproducible benchmark (`scripts/bench/`, results in `BENCHMARKS.md`)
- [x] Layout-guided generation (position, size, quantity come from the plan, not from the prompt)
- [x] No fixed product limit
- [x] Verification, bounded corrections, honest item states
- [x] Hold-out test with unknown products and frozen code (result: targets not reached, `BENCHMARKS.md`)
- [ ] 90 % of pieces and scenes on a fresh hold-out set (last one: 72 % of pieces, no scene)
## Phase 2 — Spatial intelligence and budget
- [x] Exact budget optimisation; quantities in English and Arabic
- [x] Windows, doors and plain wall kept clear without extra models
- [x] Targeted edits: replace, add, remove, quantity without redrawing the rest
- [x] "Move the planter next to the window" as a chat command (EN/AR), only that piece is redrawn
- [x] Optional room measurements from the client (one length fixes the scale)
- [x] Same list as "best value" or "premium", inside the budget
## Phase 3 — AR proof of concept
- [x] 3 products (side table, coffee table, planter) at exact size, page in EN/AR, simulated phone checks
- [ ] Test on a real iPhone and a real Android phone (`Test on my phone.cmd`, no hosting needed)
## Phase 4 — One asset library
- [x] 12 products in 14 sizes with checked GLB + USDZ (`AR.md`), automatic size and outline checks, refused ones listed
- [x] 3-D/AR button in the catalog, on the product, in a design and in the replace dialog, only when the chosen size has a checked model
- [x] QR code to the phone (needs an address: the phone test sets one while it runs)
- [ ] Studio and 3-D planner use the same checked models
## Phase 5 — Competition-ready prototype
- [ ] Workspace polish, saved demo project, exports, quotation; hosted web version; evidence pack for grants

## AR after the prototype
1. **Several products at once:** one file per design made on our server from approved models only, in the arrangement of the design (Quick Look and
   Scene Viewer show one file). First step without an app; the pieces cannot be moved one by one.
2. **Move single pieces:** a small native ARKit/ARCore app, or WebXR on Android.
3. **Room scanning:** Apple RoomPlan on iPhone Pro (LiDAR) in that app; measurements arrive as `device` in the existing room record.

## Later (do not build yet)
Checkout/payments, shipping, automated store sync, merchant conversion tracking, designer approvals, smart fit check, more merchants, native apps, Supabase migration, white-label.

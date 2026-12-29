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
- [ ] Test on a real Android phone and a real iPhone (needs a public https address: founder decision)
## Phase 4 — One asset library
- [x] 3-D/AR button in a design and in the catalog, only when the chosen size has a checked model
- [ ] Studio, 3-D planner and AR share products, variants, assets; QR handoff
## Phase 5 — Competition-ready prototype
- [ ] Workspace polish, saved demo project, exports, quotation; hosted web version; evidence pack for grants

## Later (do not build yet)
Checkout/payments, shipping, automated store sync, merchant conversion tracking, designer approvals, room scanning,
multi-product AR, smart fit check, more merchants, native apps, Supabase migration, white-label.

# Handoff

Branch `claude/happy-shannon-qkd6l6`. Rules: `../AGENTS.md`. State: `STATUS.md`. Plan: `ROADMAP.md`. Older notes:
`archive/handoff-history-2026-12.md`.

## Where the main code is
Request → `server/ai/orchestration/pipeline.ts` (`runDesignJob`, `renderAiPhoto`) → `budget-optimizer.ts` →
`room-geometry.ts` → `placement.ts` → `plan-render.ts` → `guided-render.ts` → `verify-render.ts`.
Chat commands: `services/editing.ts` + `ai/rules.ts`. Workspace: `components/workspace/workspace.tsx`.

## Run and check
- App: `pnpm install`, `pnpm dev` (database, web, worker). Free online AI: `HF_TOKEN` as an environment variable of
  the server only, never in Git, docs or the zip.
- Tests: `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm lint`.
- Picture quality without quota: `scripts/bench/` (how-to in `BENCHMARKS.md`).
- 3-D/AR page: `node scripts/ar/check-page.mjs`.
- Demo zip: `pnpm zip:demo` (from the last commit), try it with `node scripts/demo-zip-test.mjs <address> <room.jpg> <folder>`.
- More products in designs: add a line to `catalog-data/shaheen-farouk-designs/refs-picked.json` (a merchant photo that shows one
  piece alone), `pnpm catalog:picked-refs --only <page name>`, look at the cut-out, commit `refs/`. Doubtful ones stay out.

## Next task
1. Phase 4: more products with a checked 3-D model (look at each from all sides; the automatic check misses holes), one asset
   list for Studio, 3-D planner and AR, then the QR code. The 3-D/AR button in a design exists (`lib/view3d.ts`).
2. More rooms and products in the benchmark; a second seed per case.
3. New Windows installer with this work, tested on Windows, next to 0.3.0 (keep the old one).

## Waiting for the founder
- Free public https address for the 3-D/AR page (needed to open it on a phone).
- Which AI to pay for later (quota above): not needed for the prototype.

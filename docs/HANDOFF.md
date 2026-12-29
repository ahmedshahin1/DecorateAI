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

- Phone page: `pnpm ar:phone-page`; private test from a Windows computer: `Test on my phone.cmd` (`scripts/phone-test.mjs`).

## Next task
1. **Colour and material on unknown products** (the weak point, 22/31; 25/31 on the same scenes after the last fixes): (a) the check must notice a changed tone or a lost rough surface on small pieces;
   (b) compare a second free or later a paid model with the same plan and check: the provider is one file in `src/server/ai/providers/`.
2. **Third hold-out** with new products and new rooms after that: new salt in the rule of `scripts/bench/build.ts` (used so far: "holdout-1", "holdout-2"),
   engine frozen first, labels by eye with enlarged pieces, reported as it is. Never report the second set as independent again.
3. Crowded rooms: more free places in the plan (lamp among toys, planter in front of drawers), small doors in deep rooms.
4. After the founder's iPhone test: fix what it shows, then the arrangement of a whole design as one AR file (`ROADMAP.md`).

## Waiting for the founder
- Test on a real iPhone (`Test on my phone.cmd`, checklist in `AR.md`).
- GitHub repository public or private.
- Which AI to pay for later (quota above): not needed for the prototype.

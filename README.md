# Decorate AI (working name)

AI interior design where every recommended piece is a **real, purchasable product**.
Upload a room photo, describe the look and budget (Arabic or English), get a design built from the
merchant catalog with real prices, then refine it by chatting. By X Tech Agency. First merchant:
Shaheen Farouk Designs.

**Status:** working development prototype — see [docs/STATUS.md](docs/STATUS.md).

## Run it (Windows, macOS, Linux) — no Docker, no paid services

Requirements: Node.js 20.18+ (22 LTS recommended) and pnpm (`npm i -g pnpm` or `corepack enable`).

```bash
pnpm install
```

```bash
copy .env.example .env.local
```

(macOS/Linux: `cp .env.example .env.local`). Put your email in `ADMIN_EMAILS` to get the admin pages.

```bash
pnpm dev
```

Open http://localhost:3000. The first run creates the local database and imports the real catalog
(~1 minute). Sign up, create a project, upload a room photo, and describe your design.

### Turn on real AI for free (recommended)

Without keys the app uses its rules-based planner and a keyless text-to-image preview that does **not**
use your room photo (and is limited to ~1 image / 45 s per IP). For room-preserving renders with the real
product photos, create a **free** account key at https://enter.pollinations.ai and set in `.env.local`:

```
IMAGE_PROVIDER=pollinations
POLLINATIONS_API_KEY=your_key
LLM_BASE_URL=https://gen.pollinations.ai/v1
LLM_API_KEY=your_key
LLM_MODEL=openai
```

Or use a free Gemini key (https://aistudio.google.com) for the planner/vision:
`LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai`, `LLM_MODEL=gemini-2.5-flash`.
Never enable billing on these accounts — the app has no paid fallback.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | DB + migrations + first-run import + web (3000) + worker |
| `pnpm db:start` / `pnpm db:migrate` / `pnpm db:reset` | Local Postgres (PGlite) control |
| `pnpm worker:dev` | Generation worker only |
| `pnpm catalog:import:sfd` | Re-sync the Shaheen Farouk Designs catalog |
| `pnpm typecheck` / `pnpm lint` / `pnpm test` | Checks and unit + integration tests |
| `pnpm test:e2e` | Browser test of the full customer flow (mock image provider) |
| `pnpm build` / `pnpm start` | Production build / serve |

Docs: [setup](docs/SETUP.md) · [architecture](docs/ARCHITECTURE.md) · [AI pipeline](docs/AI_PIPELINE.md) ·
[database](docs/DATABASE.md) · [API](docs/API.md) · [testing](docs/TESTING.md) · [deployment](docs/DEPLOYMENT.md) ·
[roadmap](docs/ROADMAP.md) · [decisions](docs/DECISIONS.md) · [handoff](docs/HANDOFF.md)

# Decorate AI (working name)

AI interior design where every recommended piece is a **real, purchasable product**.
Upload a room photo, describe the look and budget (Arabic or English), get a design built from the
merchant catalog with real prices, then refine it by chatting. By X Tech Agency. First merchant:
Shaheen Farouk Designs.

**Status:** working development prototype — see [docs/STATUS.md](docs/STATUS.md).

## Get the app

- **Desktop app (Windows / macOS / Linux):** download the installer from the latest
  [GitHub Release](https://github.com/ahmedshahin1/DecorateAI/releases/latest) — built automatically by
  `.github/workflows/desktop.yml`. Double-click, sign up, design. Everything runs on your computer.
  Optional: menu **AI → Install free local AI engine** (needs Python 3.10–3.13) for unlimited offline renders.
  The app is not code-signed yet: Windows SmartScreen → "More info" → "Run anyway"; macOS → right-click → Open.
- **Website:** published automatically to a free Hugging Face Space once the repository secret `HF_TOKEN`
  (a Hugging Face "write" token) is added under GitHub → Settings → Secrets and variables → Actions.
  The address will be `https://<your-hf-username>-decorate-ai.hf.space`. The `Dockerfile` also runs on any Docker host.
- **From source** (developers): below.

## Run from source (Windows, macOS, Linux) — no Docker, no paid services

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

### Real AI — free, already on

Out of the box (`IMAGE_PROVIDER=auto`, `LLM_MODE=auto`) the app uses only free services, in this order:

| Step | Free provider | Needs |
| --- | --- | --- |
| Planner / chat | Pollinations text API | nothing (keyless) — rules engine as backup |
| Image 1 | FLUX.1 Kontext on Hugging Face (edits your room photo) | nothing; a free HF token adds daily quota |
| Image 2 | Qwen-Image-Edit on Hugging Face | same |
| Image 3 | **Local engine on your PC** (LCM-Dreamshaper + ControlNet, keeps walls/windows/doors) | one-time `pnpm ai:setup` (Python 3.10–3.13, ~5 GB) |
| Image 4 | Pollinations keyless text-to-image (room photo not used; labelled) | nothing |

If one service is busy or out of free quota, the next one is used automatically. **Recommended:** run
`pnpm ai:setup` once — the local engine has no limits and works offline (≈1 min per image on CPU,
a few seconds on an NVIDIA GPU). Optional free keys (never enable billing): `HF_TOKEN`
(huggingface.co/settings/tokens, "read"), `POLLINATIONS_API_KEY` (enter.pollinations.ai), or a Gemini
key as `LLM_*` (aistudio.google.com) — see `.env.example`.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | DB + migrations + first-run import + web (3000) + worker |
| `pnpm db:start` / `pnpm db:migrate` / `pnpm db:reset` | Local Postgres (PGlite) control |
| `pnpm worker:dev` | Generation worker only |
| `pnpm ai:setup` / `pnpm ai:local` | One-time install / start of the free local image engine |
| `pnpm catalog:import:sfd` | Re-sync the Shaheen Farouk Designs catalog (USD, from the store) |
| `pnpm catalog:import:sfd-egp` | Apply the official EGP price list (`catalog-data/…/price-list-egp.csv`) |
| `pnpm catalog:import:prices <file.csv> --currency EGP` | Import any merchant price-list CSV |
| `pnpm typecheck` / `pnpm lint` / `pnpm test` | Checks and unit + integration tests |
| `pnpm test:e2e` | Browser test of the full customer flow (mock image provider) |
| `pnpm build` / `pnpm start` | Production build / serve |
| `pnpm desktop:dist` | Build the desktop installer for this OS into `desktop/release/` |
| `pnpm start:site` | Run the staged production bundle as a website (after `pnpm stage`) |

Docs: [setup](docs/SETUP.md) · [architecture](docs/ARCHITECTURE.md) · [AI pipeline](docs/AI_PIPELINE.md) ·
[database](docs/DATABASE.md) · [API](docs/API.md) · [testing](docs/TESTING.md) · [deployment](docs/DEPLOYMENT.md) ·
[roadmap](docs/ROADMAP.md) · [decisions](docs/DECISIONS.md) · [handoff](docs/HANDOFF.md)

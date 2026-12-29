# Decorate AI (working name)

AI interior design where every recommended piece is a **real, purchasable product**.
Upload a room photo, describe the look and budget (Arabic or English), get a design built from the
merchant catalog with real prices, then refine it by chatting. By X Tech Agency. First merchant:
Shaheen Farouk Designs.

**Status:** working development prototype — see [docs/STATUS.md](docs/STATUS.md).

## Quick start (zip)

1. Install **Node.js 22 LTS** (free) from https://nodejs.org/en/download, with the default options.
2. Unzip the folder anywhere (not inside OneDrive if possible) and double-click **Start Decorate AI**
   (macOS / Linux: `start.sh`). The first start installs everything (5–10 minutes, once).
3. The browser opens http://localhost:3000. Sign up (the first account is the owner), create a project, upload a
   room photo and describe what you want.
4. The first time, press **Allow and create the photo**: the room photo and the products' catalog photos
   are sent to a free AI (FLUX.2-klein on Hugging Face) that renders the real SFD products into your room at their real
   size. The app checks every picture against the plan and corrects the wrong part only. **Try another look** makes a
   new variation.
5. Then just write what to change: "replace the side table", "remove the lamp", "move the planter next to the window",
   "use two side tables" (English or Arabic). Only that part of the picture is redrawn.

Update: unzip the new version into a new folder (or over the old one; your projects are kept in its `.data` and `storage`
folders).

Free limits: without a token, a few photos a day per internet connection. For more (about 7 a day per free
account), the owner adds a free Hugging Face **Read** token once in **Settings → Online AI**. Measured quality and known
limits: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Get the app

- **Desktop app (Windows / macOS / Linux):** download the installer from the latest
  [GitHub Release](https://github.com/ahmedshahin1/DecorateAI/releases/latest) — built automatically by
  `.github/workflows/desktop.yml`. Double-click, sign up, design. Everything runs on your computer.
  Optional: menu **AI → Install free local AI engine** (needs Python 3.10–3.13) for unlimited offline renders.
  The app is not code-signed yet: Windows SmartScreen → "More info" → "Run anyway"; macOS → right-click → Open.
- **On the phone (3-D and AR):** double-click **Test on my phone** on the Windows computer. Only the product viewer and the approved
  3-D models are shared, only with the e-mail addresses you type, and only while the window is open. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **Website:** not published. A closed online copy (invitation codes, daily limits) is prepared as a Docker image; it needs a host.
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

### Local AI engine — set up inside the app (no terminal)

The first account you create on this computer becomes the owner. Open **Setup** (or **Settings → Local AI
engine**) and press **Install**: the app downloads a pinned Python runtime, locked packages and the free models,
checks every file's SHA-256, and starts the engine on 127.0.0.1 only. Next time, `pnpm dev` starts it by itself.
If a 3-D render cannot run, the workspace says exactly why and offers **Start local engine**, **Restart engine**,
**Repair AI installation** and **Retry render**, plus a copyable **Render diagnostics** panel (no photos or paths).

The 3-D renderer uses a Chromium already on the computer — Microsoft Edge (built into Windows) or Google Chrome —
so nothing else has to be installed.

### Online AI — off by default

Nothing is sent to an online AI service until you allow it for your account (asked before the first picture, or in Settings). Until then the planner
uses rules plus the local engine only. When enabled, only free services are used (Pollinations text API, FLUX.1
Kontext / Qwen-Image-Edit / FLUX.2 on Hugging Face Spaces). `ONLINE_AI=on` lets a hosted website use
the text planner for everyone; room photos always need the person's own yes. Optional free keys (never enable billing): `HF_TOKEN`, `POLLINATIONS_API_KEY`, or a Gemini key as
`LLM_*` — see `.env.example`.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | DB + migrations + first-run import + web (3000) + worker |
| `pnpm db:start` / `pnpm db:migrate` / `pnpm db:reset` | Local Postgres (PGlite) control |
| `pnpm worker:dev` | Generation worker only |
| `pnpm ai:setup` / `pnpm ai:local` | Older terminal install / start of the engine (the in-app Setup replaces it) |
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

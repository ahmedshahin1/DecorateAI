# Setup (Windows-first)

1. Install Node.js 22 LTS from nodejs.org, then `corepack enable` (or `npm i -g pnpm`).
2. In the project folder: `pnpm install`, then copy `.env.example` to `.env.local` and set `ADMIN_EMAILS` to your email.
3. `pnpm dev` → http://localhost:3000 (first run imports the real catalog; needs internet).
4. Optional free AI keys: see README "Turn on real AI for free". Restart `pnpm dev` after editing `.env.local`.

Data lives in `.data/` (database) and `storage/` (private photos/renders). Delete both to start fresh.
Behind a corporate proxy on Node 22: set `NODE_USE_ENV_PROXY=1` so server-side fetches use `HTTPS_PROXY`.

Local GPU image generation (ComfyUI + SDXL/FLUX) was not evaluated: the founder's PC was not reachable from the
build session. If the PC has an NVIDIA GPU with ≥8 GB VRAM, a ComfyUI provider can be added behind `ImageProvider`.

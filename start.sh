#!/usr/bin/env bash
# Decorate AI - start on macOS / Linux: double-click (macOS: right-click > Open) or run ./start.sh
cd "$(dirname "$0")"
if ! command -v node >/dev/null; then echo "Decorate AI needs Node.js 22 LTS: https://nodejs.org/en/download"; exit 1; fi
[ -f .env.local ] || cp .env.example .env.local
# Installs on the first start and after an update; otherwise it is done in a few seconds.
npx -y pnpm@10.28.0 install --frozen-lockfile --prefer-offline --config.confirmModulesPurge=false || [ -f node_modules/.modules.yaml ] || exit 1
( sleep 40; (command -v open >/dev/null && open http://localhost:3000) || (command -v xdg-open >/dev/null && xdg-open http://localhost:3000) ) &
exec npx -y pnpm@10.28.0 dev

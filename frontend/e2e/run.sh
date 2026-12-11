#!/usr/bin/env bash
# Browser tests against a running devnet: seed it, build the app for it,
# serve the build, run Playwright (Chromium desktop, WebKit iPhone 13,
# Chromium at 320 px). Start the devnet first: just -f ../devnet/Justfile dev
#
#   INDEXER_URL   the devnet's Yaci Store (default: from ../.env)
#   E2E_PORT      where the build is served (default 4317)
#   E2E_SHOTS     folder for screenshots (optional)
#   E2E_SKIP_SEED / E2E_SKIP_BUILD   reuse the last seed / build
set -eu
cd "$(dirname "$0")/.."

if [ -z "${INDEXER_URL:-}" ] && [ -f ../.env ]; then
  INDEXER_URL="$(sed -n 's/^INDEXER_URL=//p' ../.env | head -n 1)"
fi
if [ -z "${INDEXER_URL:-}" ]; then
  echo "Start a devnet first (just -f ../devnet/Justfile dev), or set INDEXER_URL." >&2
  exit 1
fi
export INDEXER_URL
PORT="${E2E_PORT:-4317}"

if [ -z "${E2E_SKIP_SEED:-}" ]; then
  echo "Seeding the devnet (Settings, holder, listings) ..."
  (cd ../off-chain && npx tsx scripts/devnet-demo.ts)
fi

if [ -z "${E2E_SKIP_BUILD:-}" ]; then
  echo "Building the off-chain library and the app for the devnet ..."
  npm run --silent off-chain
  VITE_CARDANO_NETWORK=devnet VITE_YACI_URL="$INDEXER_URL" npx vite build --outDir dist-e2e --emptyOutDir >/dev/null 2>&1
fi

if grep -rq "vestrytest\|__vestryTestWallet" dist-e2e; then
  echo "The test wallet leaked into the build." >&2
  exit 1
fi

node_modules/.bin/vite preview --outDir dist-e2e --port "$PORT" --strictPort >/dev/null 2>&1 &
PREVIEW=$!
trap 'kill "$PREVIEW" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for _ in $(seq 1 30); do
  curl -fsS "http://localhost:$PORT/" >/dev/null 2>&1 && break
  sleep 1
done

E2E_BASE_URL="http://localhost:$PORT/" npx playwright test "$@"

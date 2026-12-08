#!/usr/bin/env bash
# Regenerates http_parity.json from the TypeScript SDK (needs `cd ts && npm ci`
# and `scripts/sdk-assets.sh`, which builds the dashboard bundle).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$here/../../ts/packages/zaehlwerk"
npm run --silent copy-dashboard --prefix "$pkg"
cp "$here/gen-http-parity.test.ts" "$pkg/src/core/"
trap 'rm -f "$pkg/src/core/gen-http-parity.test.ts"' EXIT
cd "$here/../../ts"
ZW_HTTP_FIXTURE="$here/http_parity.json" npx vitest run gen-http-parity

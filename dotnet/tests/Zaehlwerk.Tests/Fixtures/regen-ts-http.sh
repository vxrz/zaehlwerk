#!/usr/bin/env bash
# Regenerates ts_http.json from the TypeScript SDK (needs `cd ts && npm ci`).
# This fixture must stay identical to python/tests/fixtures/ts_http.json (the Python
# port uses the same events and requests); regenerate both together.
# The handler serves the dashboard bundle, so it is built and copied first.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ts="$here/../../../../ts"
pkg="$ts/packages/zaehlwerk/src/core"
npm run --silent build --prefix "$ts/packages/dashboard" >/dev/null
npm run --silent copy-dashboard --prefix "$ts/packages/zaehlwerk"
cp "$here/gen-ts-http.test.ts" "$pkg/"
trap 'rm -f "$pkg/gen-ts-http.test.ts"' EXIT
cd "$ts"
ZW_HTTP_FIXTURE="$here/ts_http.json" npx vitest run gen-ts-http

#!/usr/bin/env bash
# Regenerates query_parity.json from the TypeScript SDK (needs `cd ts && npm ci`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$here/../../ts/packages/zaehlwerk/src/query"
cp "$here/gen-query-parity.test.ts" "$pkg/"
trap 'rm -f "$pkg/gen-query-parity.test.ts"' EXIT
cd "$here/../../ts"
ZW_QUERY_FIXTURE="$here/query_parity.json" npx vitest run gen-query-parity

#!/usr/bin/env bash
# Regenerates ts_query.json from the TypeScript SDK (needs `cd ts && npm ci`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$here/../../../ts/packages/zaehlwerk/src/query"
cp "$here/gen-ts-query.test.ts" "$pkg/"
trap 'rm -f "$pkg/gen-ts-query.test.ts"' EXIT
cd "$here/../../../ts"
ZW_QUERY_FIXTURE="$here/ts_query.json" npx vitest run gen-ts-query

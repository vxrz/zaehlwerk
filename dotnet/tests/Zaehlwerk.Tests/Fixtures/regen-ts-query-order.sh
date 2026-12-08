#!/usr/bin/env bash
# Regenerates ts_query_order.json from the TypeScript SDK (needs `cd ts && npm ci`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$here/../../../../ts/packages/zaehlwerk/src/query"
cp "$here/gen-ts-query-order.test.ts" "$pkg/"
trap 'rm -f "$pkg/gen-ts-query-order.test.ts"' EXIT
cd "$here/../../../../ts"
ZW_QUERY_ORDER_FIXTURE="$here/ts_query_order.json" npx vitest run gen-ts-query-order

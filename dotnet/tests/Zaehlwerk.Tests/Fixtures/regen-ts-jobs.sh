#!/usr/bin/env bash
# Regenerates ts_jobs.json from the TypeScript SDK (needs `cd ts && npm ci`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$here/../../../../ts/packages/zaehlwerk/src/jobs"
cp "$here/gen-ts-jobs.test.ts" "$pkg/"
trap 'rm -f "$pkg/gen-ts-jobs.test.ts"' EXIT
cd "$here/../../../../ts"
ZW_JOBS_FIXTURE="$here/ts_jobs.json" npx vitest run gen-ts-jobs

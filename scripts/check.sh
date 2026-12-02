#!/usr/bin/env bash
# The one quality gate. Agents, humans and CI all run this.
set -euo pipefail
cd "$(dirname "$0")/.."
ran=0

if [ -f ts/package.json ]; then
  ran=1
  (
    cd ts
    [ -d node_modules ] || npm ci --no-audit --no-fund
    npm run lint
    npm run typecheck
    npm test
  )
fi

if [ "$ran" = 0 ]; then
  echo "check: no SDK code yet (ts/ is empty); nothing to check."
fi

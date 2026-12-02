#!/usr/bin/env bash
# The one quality gate. Agents, humans and CI all run this.
set -euo pipefail
cd "$(dirname "$0")/.."
ran=0

if [ -f ts/package.json ]; then
  ran=1
  # ts/ depends on Laufzettel through a file: link to a sibling checkout
  # (docs/decisions/0003-storage-and-laufzettel-dependency.md).
  lz=../laufzettel/ts
  if [ ! -d "$lz" ]; then
    echo "check: needs a Laufzettel checkout at $(cd .. && pwd)/laufzettel" >&2
    echo "check: clone vxrz/laufzettel next to this repository." >&2
    exit 1
  fi
  if [ ! -d "$lz/dist" ]; then
    (cd "$lz" && npm ci --no-audit --no-fund && npm run build)
  fi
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

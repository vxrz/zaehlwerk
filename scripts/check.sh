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
    echo "check: clone vxrz/laufzettel next to this repository. In a" >&2
    echo "check: worktree (<repo>-wt/<id>), scripts/worktree.sh links it" >&2
    echo "check: as <repo>-wt/laufzettel; create that link by hand if missing." >&2
    exit 1
  fi
  stale=0
  if [ ! -d "$lz/dist" ]; then
    stale=1
  elif [ -n "$(find "$lz/src" "$lz/../spec/schema" -newer "$lz/dist" -print -quit)" ]; then
    stale=1
  fi
  if [ "$stale" = 1 ]; then
    (cd "$lz" && npm ci --no-audit --no-fund && npm run build)
  fi
  (
    cd ts
    if [ ! -d node_modules ] || [ ! -f node_modules/.package-lock.json ] ||
      [ package-lock.json -nt node_modules/.package-lock.json ]; then
      npm ci --no-audit --no-fund
    fi
    npm run lint
    npm run typecheck
    npm test
  )
fi

if [ "$ran" = 0 ]; then
  echo "check: no SDK code yet (ts/ is empty); nothing to check."
fi

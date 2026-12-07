#!/usr/bin/env bash
# The one quality gate. Agents, humans and CI all run this.
set -euo pipefail
cd "$(dirname "$0")/.."
ran=0

if [ -f ts/package.json ]; then
  ran=1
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

# The Python and Go SDKs (decision 0010). Each runs when its project and
# toolchain are present; CI has both, so CI never skips them.
if [ -f python/pyproject.toml ] || [ -f go/go.mod ]; then
  if [ -d ts/node_modules ]; then
    ./scripts/sdk-assets.sh
  else
    echo "check: skipping python/ and go/ (ts/node_modules missing for scripts/sdk-assets.sh)"
  fi
fi

if [ -f python/pyproject.toml ] && [ -d ts/node_modules ]; then
  if command -v uv >/dev/null 2>&1; then
    ran=1
    (
      cd python
      uv sync --locked --quiet
      uv run --locked ruff check
      uv run --locked ruff format --check
      uv run --locked mypy
      uv run --locked pytest -q
    )
  else
    echo "check: skipping python/ (uv not found)"
  fi
fi

if [ -f go/go.mod ] && [ -d ts/node_modules ]; then
  if command -v go >/dev/null 2>&1; then
    ran=1
    (
      cd go
      unformatted="$("$(go env GOROOT)/bin/gofmt" -l .)"
      if [ -n "$unformatted" ]; then
        echo "check: gofmt would change:" >&2
        echo "$unformatted" >&2
        exit 1
      fi
      go vet ./...
      go test ./...
    )
  else
    echo "check: skipping go/ (go not found)"
  fi
fi

if [ "$ran" = 0 ]; then
  echo "check: no SDK code yet (ts/ is empty); nothing to check."
fi

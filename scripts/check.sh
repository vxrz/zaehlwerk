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

# The Python, Go and .NET SDKs (decision 0010). Each runs when its project
# and toolchain are present; CI has all three, so CI never skips them. Their
# generated files come from the TypeScript tooling, built once on demand.
assets=0
sdk_assets() {
  if [ "$assets" = 0 ]; then
    ./scripts/sdk-assets.sh
    assets=1
  fi
}

if [ -f python/pyproject.toml ]; then
  if ! command -v uv >/dev/null 2>&1; then
    echo "check: skipping python/ (uv not found)"
  elif [ ! -d ts/node_modules ]; then
    echo "check: skipping python/ (ts/node_modules missing for scripts/sdk-assets.sh)"
  else
    ran=1
    sdk_assets
    (
      cd python
      uv sync --locked --quiet
      uv run --locked ruff check
      uv run --locked ruff format --check
      uv run --locked mypy
      uv run --locked pytest -q
    )
  fi
fi

if [ -f go/go.mod ]; then
  if ! command -v go >/dev/null 2>&1; then
    echo "check: skipping go/ (go not found)"
  elif [ ! -d ts/node_modules ]; then
    echo "check: skipping go/ (ts/node_modules missing for scripts/sdk-assets.sh)"
  else
    ran=1
    sdk_assets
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
  fi
fi

if [ -f dotnet/Zaehlwerk.slnx ]; then
  if ! command -v dotnet >/dev/null 2>&1; then
    echo "check: skipping dotnet/ (dotnet not found)"
  elif [ ! -d ts/node_modules ]; then
    echo "check: skipping dotnet/ (ts/node_modules missing for scripts/sdk-assets.sh)"
  else
    ran=1
    sdk_assets
    (
      cd dotnet
      # No telemetry from the SDK or the test platform.
      export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 TESTINGPLATFORM_TELEMETRY_OPTOUT=1
      dotnet restore --locked-mode
      dotnet format --verify-no-changes --no-restore
      dotnet build --no-restore
      dotnet test --no-build
    )
    # Both NuGet packages build and hold what decision 0010 says they hold.
    packed="$(mktemp -d)"
    trap 'rm -rf "$packed"' EXIT
    ./scripts/dotnet-pack.sh "$packed"
  fi
fi

if [ "$ran" = 0 ]; then
  echo "check: no SDK code yet (ts/ is empty); nothing to check."
fi

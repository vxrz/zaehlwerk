#!/usr/bin/env bash
# Builds the Python sdist and wheel and checks them (docs/RELEASING.md).
# make check runs it; the release workflow runs it and publishes what it
# built. Needs uv and the generated files (scripts/sdk-assets.sh).
#
#   scripts/python-dist.sh [output-dir]
#
# Without an output directory the files go to a temporary one that is
# removed afterwards. Nothing is uploaded.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f python/src/zaehlwerk/_assets/profiles.json ]; then
  echo "python-dist: run scripts/sdk-assets.sh first" >&2
  exit 1
fi

if [ "$#" -ge 1 ]; then
  out="$(cd "$1" 2>/dev/null && pwd || { mkdir -p "$1" && cd "$1" && pwd; })"
else
  out="$(mktemp -d)"
  trap 'rm -rf "$out"' EXIT
fi

# The licence lives at the repository root; the build reads it from python/
# (gitignored, like the other generated files).
cp LICENSE python/LICENSE
(
  cd python
  rm -f "$out"/*.whl "$out"/*.tar.gz
  # The isolated build environment needs the pinned backend from the index
  # or from uv's cache; say so when it cannot get it.
  if ! log="$(uv build --quiet --out-dir "$out" 2>&1)"; then
    echo "python-dist: the build failed." >&2
    echo "$log" >&2
    echo "python-dist: if you are offline, the build backend pinned in" >&2
    echo "python-dist: python/pyproject.toml (build-system.requires) is not in" >&2
    echo "python-dist: uv's cache. Run once with network access, or skip this" >&2
    echo "python-dist: step; CI always runs it." >&2
    exit 1
  fi
)
uv run --quiet --no-project python -I scripts/python-dist-check.py "$out"

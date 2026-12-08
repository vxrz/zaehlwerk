#!/usr/bin/env bash
# Builds the generated files the Python, Go and .NET SDKs ship (decision 0010):
# profiles.json parsed from spec/profiles.yaml, the SQL migrations from
# spec/schema/ and the dashboard bundle. It uses the TypeScript tooling,
# so ts/node_modules must be installed. The output is gitignored.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -d ts/node_modules ]; then
  echo "sdk-assets: run 'npm ci' in ts/ first" >&2
  exit 1
fi
npm run --silent copy-spec --prefix ts/packages/zaehlwerk
npm run --silent build --prefix ts/packages/dashboard >/dev/null

for dest in python/src/zaehlwerk/_assets go/internal/assets/files dotnet/src/Zaehlwerk/_assets; do
  [ -d "$dest" ] || continue
  find "$dest" -mindepth 1 ! -name .gitkeep -delete
  cp -R ts/packages/zaehlwerk/spec/. "$dest/"
  cp ts/packages/dashboard/dist/zaehlwerk-dashboard.js "$dest/"
done

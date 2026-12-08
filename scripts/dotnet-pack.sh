#!/usr/bin/env bash
# Builds the two NuGet packages into a directory and checks them, so a broken
# package fails `make check` and the release workflow, not a user's restore.
# Needs the generated files (scripts/sdk-assets.sh). Usage: scripts/dotnet-pack.sh [outdir]
set -euo pipefail
cd "$(dirname "$0")/../dotnet"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
out="$(mkdir -p "${1:-../dist/nuget}" && cd "${1:-../dist/nuget}" && pwd)"
rm -f "$out"/*.nupkg
dotnet pack src/Zaehlwerk/Zaehlwerk.csproj -c Release --no-restore -o "$out" >/dev/null
dotnet pack src/Zaehlwerk.AspNetCore/Zaehlwerk.AspNetCore.csproj -c Release --no-restore -o "$out" >/dev/null

fail() {
  echo "dotnet-pack: $*" >&2
  exit 1
}

core=$(ls "$out"/Zaehlwerk.[0-9]*.nupkg)
adapter=$(ls "$out"/Zaehlwerk.AspNetCore.[0-9]*.nupkg)
core_spec=$(unzip -p "$core" Zaehlwerk.nuspec)
adapter_spec=$(unzip -p "$adapter" Zaehlwerk.AspNetCore.nuspec)
version=$(sed -n 's|.*<version>\(.*\)</version>.*|\1|p' <<<"$core_spec")

# The core has no dependency of any kind (decision 0010).
grep -q '<dependency ' <<<"$core_spec" && fail "Zaehlwerk declares a dependency"
grep -q '<frameworkReference ' <<<"$core_spec" && fail "Zaehlwerk declares a framework reference"
# The generated files are embedded in the assembly, so they travel with the package.
unzip -p "$core" lib/net10.0/Zaehlwerk.dll >"$out/.core.dll"
for resource in zaehlwerk-dashboard.js schema/sqlite/0001_zw_init.sql schema/postgres/0001_zw_init.sql profiles.json; do
  grep -aq "$resource" "$out/.core.dll" || fail "Zaehlwerk.dll lacks the resource $resource (run scripts/sdk-assets.sh)"
done
rm -f "$out/.core.dll"

# The adapter needs the core at least at the same version (NuGet reads a version as "or newer") and the shared framework, nothing else.
[ "$(grep -c '<dependency ' <<<"$adapter_spec")" = 1 ] || fail "Zaehlwerk.AspNetCore must depend on Zaehlwerk only"
grep -q "<dependency id=\"Zaehlwerk\" version=\"$version\"" <<<"$adapter_spec" ||
  fail "Zaehlwerk.AspNetCore must require Zaehlwerk $version or newer"
grep -q '<frameworkReference name="Microsoft.AspNetCore.App"' <<<"$adapter_spec" ||
  fail "Zaehlwerk.AspNetCore lacks the Microsoft.AspNetCore.App framework reference"
adapter_files=$(unzip -l "$adapter")
grep -q 'lib/net10.0/Zaehlwerk.AspNetCore.dll' <<<"$adapter_files" || fail "Zaehlwerk.AspNetCore.dll is not in its package"

echo "dotnet-pack: $(basename "$core") and $(basename "$adapter") are in order"

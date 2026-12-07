# Zaehlwerk (.NET)

The C#/.NET SDK of Zählwerk: NuGet package `Zaehlwerk`, namespace
`Zaehlwerk`, for .NET 10. It is being ported from the TypeScript SDK
and has no usable API yet. The ground rules are in
[decision 0010](../docs/decisions/0010-sdk-ground-rules.md) (addendum
C#/.NET), and the status is in [SDKs and conformance](../docs/guide/sdks.md).

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
export DOTNET_CLI_TELEMETRY_OPTOUT=1 TESTINGPLATFORM_TELEMETRY_OPTOUT=1
dotnet restore --locked-mode
dotnet format --verify-no-changes
dotnet build
dotnet test
```

`make check` at the repository root runs these steps when `dotnet` is
installed. `global.json` names the SDK release; any later patch of it
works. A new package reference needs a release at least 14 days old and
an updated `packages.lock.json` (`dotnet restore --force-evaluate`) in
its own commit.

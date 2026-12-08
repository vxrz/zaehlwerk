# Zaehlwerk (.NET)

The C#/.NET SDK of Zählwerk: NuGet package `Zaehlwerk`, namespace
`Zaehlwerk`, for .NET 10. It is being ported from the TypeScript SDK.
Today it validates a configuration and describes it: profiles,
configuration and the compliance description. It has no ingestion,
storage, query layer or adapter yet. The ground rules are in
[decision 0010](../docs/decisions/0010-sdk-ground-rules.md) (addendum
C#/.NET), and the status is in [SDKs and conformance](../docs/guide/sdks.md).

## API

```csharp
using Zaehlwerk;

var options = new ZaehlwerkOptions
{
    Profile = "product",              // or CustomProfile = new CustomProfile { ... }
    App = "shop",
    K = 10,
    Collector = new CollectorOptions { Routes = ["/", "/items/:id"] },
};

ComplianceDescription description = Compliance.DescribeConfiguration(options);
string json = description.ToJson();   // as the TypeScript SDK's JSON.stringify
string annex = Compliance.RenderCompliance(description, Locale.De);
```

- `ZaehlwerkOptions` has the spec's settings as PascalCase properties
  (`TablePrefix` for `tablePrefix`). A property left `null` is not set
  and takes the spec's default.
- `Compliance.DescribeConfiguration` validates like start-up does and
  returns the description. It opens nothing and calls no callback.
  `ComplianceDescription.ToJson()` writes it exactly as JavaScript's
  `JSON.stringify` does (key order, number forms, escapes), so the
  fingerprint and the bytes equal TypeScript's.
- `Compliance.RenderCompliance` renders the annex as Markdown, in
  `Locale.En` or `Locale.De`.
- `ProfileCatalog.Load()` returns the profiles in the shipped
  `profiles.json`; `ProfileCatalog.Parse(json)` checks another document.
  A document may omit `aliases`.
- Errors derive from `ZaehlwerkException`: `ZaehlwerkConfigException`
  has `Setting`, the spec's camelCase name such as `collector.routes` or
  `profile.k.min`; `ProfileException` has `Path` and `Expected`. Checks
  run in the TypeScript order, and dictionary keys in UTF-16 order, so
  the first error is the same on every run.

## Differences from TypeScript

- A choice of a name or a function is two properties: `Profile` or
  `CustomProfile`, `Views` or `ViewsRule`, `Jobs` or `JobsDriver`,
  `Collector.Routes` or `Collector.RoutesRule`. Giving both is an error.
  `Collector` is `null` for off, and `new CollectorOptions()` for `true`.
- Settings with a fixed set of values are enums, so a wrong value cannot
  be written; `bots: 'separate'` is still refused as not available yet.
- A custom profile's `query.suppressed_rows`, `events_without_person.allowed`
  and `collector.routes_required` are flat properties (`SuppressedRows`,
  `EventsWithoutPersonAllowed`, `CollectorRoutesRequired`), and the rollups
  are `RollupHour` and `RollupDay`. Typos in field names cannot occur, but
  a profile document read by `ProfileCatalog.Parse` still refuses unknown
  fields.
- Not ported yet, because they need a database or the query layer:
  `database`, `authorize`, `onAccess`, `onWarning` and the collector's
  `rateLimitKey`. `routes.exclude` takes strings only, no regular
  expressions. Numbers are `int`, so a profile or setting above
  2,147,483,647 is refused.
- `Identify`, `Country`, `Now`, `ViewsRule` and `RoutesRule` are plain
  delegates. The description only records that they are set; it never calls them.
- `ComplianceDescription` is a record; `with { SoftwareVersion = ... }`
  pins the version, for tests.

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

The tests compare every case in `spec/compliance` byte for byte and the
annex with the snapshots under
`ts/packages/zaehlwerk/src/compliance/__snapshots__/`.

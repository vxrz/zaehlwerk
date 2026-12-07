# zaehlwerk (Go)

The Go SDK of Zählwerk, module `github.com/vxrz/zaehlwerk/go`. It is
being ported from the TypeScript SDK. Today it validates configuration
and produces the compliance description; it does not yet ingest, store
or query events. The ground rules are in
[decision 0010](../docs/decisions/0010-sdk-ground-rules.md), and the
status is in [SDKs and conformance](../docs/guide/sdks.md).

The package name is `zaehlwerk`, so import it with a name:

```go
import zaehlwerk "github.com/vxrz/zaehlwerk/go"
```

## What is there

```go
cfg := zaehlwerk.Config{
    Profile: "internal-betrvg",
    App:     "steward",
    Events:  []string{"setup.vault_unlocked"},
    Collector: &zaehlwerk.CollectorConfig{
        Routes: []string{"/", "/processes/:id"},
    },
}

if err := cfg.Validate(); err != nil {
    // *zaehlwerk.ConfigError names the setting, like "collector.routes";
    // a bad custom profile names the field, like "profile.k.min".
}

d, err := zaehlwerk.DescribeConfiguration(cfg)
js, _ := d.JSON()                                      // as JSON.stringify writes it
annex := zaehlwerk.RenderCompliance(d, zaehlwerk.German) // Markdown; English or German
```

- `LoadProfiles()` reads the `profiles.json` embedded from
  `spec/profiles.yaml`. `ParseProfiles(data)` validates any document of
  that shape, with an optional top-level `aliases` object (alias to
  built-in id). The key is optional: the code works with today's file,
  which has none, and with the `aliases: { internal-betrvg: workforce }`
  that spec PR #156 (J1) adds to `spec/profiles.yaml`. An alias is accepted wherever a built-in id is, and the
  description shows the name the host wrote.
- `Config.CustomProfile` takes a `CustomProfile`: its `Extends` field and
  every field left nil are filled in from a built-in profile, and the
  consistency rules of decision 0009 apply. Errors are `*ProfileError`
  (`Path`, `Expected`) from `ResolveCustomProfile`, and `*ConfigError`
  from `Config.Validate`.
- `DescribeConfiguration` opens nothing and calls no function of the
  host. The fingerprint is the SHA-256 of the canonical JSON (keys sorted,
  no white space) of the description without `software`.
- The JSON is written to match `JSON.stringify` (no escaping of `<`, `>`,
  `&`; control characters as JavaScript writes them), so every case in
  `spec/compliance/` matches byte for byte.

### Differences from TypeScript

- A zero value means "not set": `K: 0`, `MaxPeriodDays: 0`, `App: ""`.
  Settings where zero is valid use a pointer (`Retention`, `ModulesDepth`,
  `AccessLog`).
- Types rule out errors TypeScript checks at runtime (a function that is
  not a function, a list that is not a list), so those errors do not
  exist.
- `RoutesExclude` takes strings (templates and prefixes ending in `*`),
  not regular expressions. Only the description reads it today; the
  ingestion task decides how matching works.
- `database`, `onAccess`, `onWarning` and `authorize` arrive with the
  ingestion and query tasks.

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
gofmt -l .
go vet ./...
go test ./...
```

`make check` at the repository root runs these steps when `go` is installed.

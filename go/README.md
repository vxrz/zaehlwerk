# zaehlwerk (Go)

The Go SDK of Zählwerk, module `github.com/vxrz/zaehlwerk/go`. It is
being ported from the TypeScript SDK. Today it validates configuration,
produces the compliance description and records views and events into
SQLite or PostgreSQL; it does not yet run jobs, answer queries or serve
HTTP. The ground rules are in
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
  not regular expressions.
- The host passes its `*sql.DB` and the `Dialect` in `Config.Database`
  and `Config.Dialect`. Request context is a `Request` carried by
  `WithRequest(ctx, ...)` instead of AsyncLocalStorage.
- `onAccess` and `authorize` arrive with the query task.
- A referrer's host is read with `net/url` plus punycode for non-ASCII
  names and follows the URL standard for IPv4 numbers, IPv6, percent
  escapes and ports; of UTS #46 only lower case, full-width ASCII and
  ideographic full stops are mapped.

## Recording

```go
db, _ := sql.Open("pgx", url) // or "sqlite"; any database/sql driver
z, err := zaehlwerk.New(ctx, zaehlwerk.Config{
    Profile: "product", App: "steward",
    Database: db, Dialect: zaehlwerk.Postgres, // or zaehlwerk.SQLite
    Props:   map[string][]string{"report.exported": {"format"}},
})
// New validates the configuration and applies pending migrations.

res, err := z.Record(ctx, zaehlwerk.RecordInput{
    Method: "GET", Route: "/processes/:id", Status: 200,
    ContentType: "text/html", Headers: r.Header, RemoteAddress: r.RemoteAddr,
})
// res.Recorded, or res.Reason: not_a_view, no_route, catch_all,
// excluded, bot, day_closed.

ctx = zaehlwerk.WithRequest(ctx, zaehlwerk.Request{Headers: r.Header, RemoteAddress: r.RemoteAddr})
err = z.Track(ctx, "report.exported", map[string]any{"format": "pdf"})
```

- `Record` and `Track` read the IP address, user agent and user id only
  to compute the daily visitor hash (spec "Visitor hash") and the
  device class; the stored row holds none of them and no raw path.
  `Ingest`, `VisitorHash`, `FilterProps` and `ReferrerHost` are the
  building blocks.
- Salts live in the database (`Store.SaltFor`), are created only for a
  day that is not closed, and are shared by every process.
- `NewExecutor` wraps a `*sql.DB` (a pool: it does not join a
  transaction of the host, as in TypeScript); for PostgreSQL it rewrites
  `?` to `$1…$n`. The drivers are the host's choice: the module imports none,
  and its tests use `modernc.org/sqlite` and pgx's `stdlib`.
- `Migrate` and `Store` work with a table prefix (`[a-z0-9_]{1,16}`).
- The scenario runner (`scenarios_test.go`) runs `spec/scenarios` on
  SQLite, and on PostgreSQL when `ZW_TEST_PG_URL` is set. Scenarios that
  need jobs (#142), queries (#143) or HTTP (#144) are on its pending
  list; a listed scenario that passes fails the run.

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
gofmt -l .
go vet ./...
go test ./...                                   # SQLite only
ZW_TEST_PG_URL=postgres://… go test ./...       # and PostgreSQL
```

`make check` at the repository root runs these steps when `go` is installed.

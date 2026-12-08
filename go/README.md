# zaehlwerk (Go)

The Go SDK of Zählwerk, module `github.com/vxrz/zaehlwerk/go`. It is
being ported from the TypeScript SDK. Today it validates configuration,
produces the compliance description, records views and events into
SQLite or PostgreSQL, runs the jobs (rollup, day close, retention) and
answers questions through the query layer, and serves the HTTP API, the
collector and the dashboard as one `http.Handler`, and has a `net/http`
middleware that records views (chi and echo run through it). The ground rules are in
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
- `OnAccess` takes the request's `context.Context` and returns an error
  instead of throwing. `Config.Authorize(r *http.Request, action Action)`
  is `authorize` (`ActionView`, `ActionAdmin`, `ActionAudit`).
- `Ask` returns the refusal as its error, a `*Refusal` (`Code`,
  `Detail`), instead of a `{ error, detail }` value, and a nil `*Answer`.
- A `Question` decoded with `encoding/json` reads its JSON as
  `JSON.parse` does: keys match exactly, the last of a repeated key
  wins, filters are checked in JavaScript object order (integer-like
  keys first, ascending, then the others as written), values of the
  wrong type get TypeScript's refusals, and the access log records the
  question as asked. A `Question` built in Go has no key order: its
  filters are checked in byte order of the dimension (integer-like keys
  first), so with several bad filters it can be refused for another one
  than the same object in TypeScript. It is logged with nil lists and
  maps left out and empty ones written (`[]`, `{}`); an empty
  `Granularity` means unset, so `granularity: ""`, which TypeScript
  refuses, cannot be expressed. A decoded question changed before `Ask`
  counts as built in Go.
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
- The scenario runner (`scenarios_test.go`) runs all of `spec/scenarios`
  on SQLite, and on PostgreSQL when `ZW_TEST_PG_URL` is set, with the
  custom profiles of Z16 and the `run` steps; its pending list is empty.
  Collector and meta steps go through `Handler`.

## Jobs

```go
rep, err := z.RunJobs(ctx) // rollup, day close, retention, in this order
// rep.Rollup.Ran, rep.DayClose.Report.Days, rep.Retention.Report.Events ...
// A job whose lease another process holds: Ran false, Reason "leased".

st, err := z.Status(ctx) // LastDayClose (*string) and DayCloseOverdue
defer z.Close()          // stops the scheduler, waits for background work
```

- **Same rows as TypeScript.** Rollup (`rollup_hour`, with the watermark
  `job/rollup_hour/last` and the five-minute grace), day close (every
  grouping of up to four members with the profile's dimensions, module
  cells at `ModulesDepth`, prop keys from `Props` and the events, events
  without a person, exact distinct visitors, salt deletion and the purge
  the profile asks for, one transaction per day) and retention
  (`Config.Retention`, only shortening) are ports of
  `ts/packages/zaehlwerk/src/jobs`. `jobs_test.go` replays one set of raw
  events for `product` (module depth 1 and 2), `public-site` and
  `workforce` against row counts, SHA-256 digests and listed rows made by
  the TypeScript SDK (`testdata/jobs_parity.json`).
- **Leases.** Each job runs under its own lease row in `<prefix>meta`,
  taken with one statement, so normally two processes or goroutines do
  not run the same job at once. The lease lasts ten minutes and is not
  renewed: a job that runs longer can be taken over. Day close stays safe
  then, because a day is claimed by moving `job/day_close/last` forward
  inside the day's transaction; rollup writes absolute counts, so a
  second run gives the same rows.
- **Scheduler.** With `Jobs: "auto"` (the default) `New` starts one
  goroutine: it catches up at once and then wakes at five minutes past
  every hour. It stops on `Close` or when the context passed to `New` is
  cancelled; pass a context that lives as long as the instance, not a
  request's. It uses no dependency beyond the standard library. With
  `Jobs: "manual"` the host calls `RunJobs` at least once a day.
- **Overdue check.** `Record`, `Track` and `Ask` check, at most once a
  minute per instance, whether a UTC day ended more than two hours ago
  and is not closed. If so they call `OnWarning` once per overdue day
  (`day_close_overdue`, with `LastDayClose`) and start `RunJobs` in the
  background; the call itself does not wait. A failing background run
  is reported as `job_failed`. After `Close`, `Record`, `Track`, `Ask`
  and `RunJobs` return `ErrClosed`.
- **Job drivers.** Go has no hand-over to a `Config.JobsDriver` yet. With
  one set the instance runs no scheduler of its own, but `RunJobs` and the
  overdue check still run the jobs in-process, under the same leases.

## Questions

```go
a, err := z.Ask(ctx, "admin-1", zaehlwerk.Question{
    Metrics:    []string{"events", "visitors"},
    Dimensions: []string{"route"},
    Period:     zaehlwerk.Period{From: "2026-12-01", To: "2026-12-01"},
})
var ref *zaehlwerk.Refusal
if errors.As(err, &ref) {
    // ref.Code is "not_allowed_by_profile" or "invalid_question".
}
for _, row := range a.Rows {
    route, _ := row.Get("route")   // string
    events, _ := row.Get("events") // int64, or nil when suppressed
    fmt.Println(route, events)
}
```

- **Same answers as TypeScript.** `Ask` is a port of
  `ts/packages/zaehlwerk/src/query`: the plan with the same checks and
  refusal texts (in the same order for a question decoded from JSON;
  see the differences above), day-cells of every grouped
  member read from `rollup_day`, suppression below k with complementary
  cells along every line and module line, cells with no person behind
  them, `suppressed_rows: hide`, hour buckets from `rollup_hour` checked
  against their day-cells, and multi-day cells with `Partial`. An answer
  encodes as JSON in the key order `JSON.stringify` gives (a `Cell` is
  an ordered list of `Field`s). `query_test.go` replays one set of raw
  events through five configurations (`product` with k 5 and with k 3
  and module depth 2, `workforce`, `public-site` with k 1 and k 2) and
  compares 71 answers and refusals each (among them questions with
  filters out of order, values of the wrong type, and non-ASCII names,
  props and referrers) with the text the TypeScript SDK wrote, and the
  access log with its SHA-256
  (`testdata/query_parity.json`; `testdata/regen-query-parity.sh`
  regenerates it from `testdata/gen-query-parity.test.ts`).
- **Access log and `OnAccess`.** Every question, refused ones too, is
  written to `<prefix>access_log` when the access log is on (actor,
  time, outcome and the question as JSON, never the answer) and handed
  to `Config.OnAccess` before it is answered. An error from either stops
  the question and `Ask` returns it. `OnAccess` gets a copy of the
  question; it runs on the caller's goroutine, so it must be safe for
  concurrent use, and a panic in it is not recovered.
- `Dimensions()` lists the dimensions a question may use and `K()` the
  k every answer applies. `Ask` with an empty actor returns
  `ErrNoActor`; after `Close` it returns `ErrClosed`.
- `MaxPeriodDays` bounds the period only in the HTTP API, as in
  TypeScript today; `Ask` itself takes any period.

## HTTP

```go
z, _ := zaehlwerk.New(ctx, zaehlwerk.Config{
    /* ... */
    BasePath:  "/zw", // default
    Authorize: func(r *http.Request, a zaehlwerk.Action) bool { return isAdmin(r) },
    Identify:  func(request any) string { return userOf(request.(*http.Request)) },
})
mux.Handle("/zw/", z.Handler())
```

`Handler()` serves, with the default `BasePath` `/zw`: `GET /zw/api/v1/meta`,
`GET /zw/api/v1/stats` and `GET /zw/api/v1/access-log` (CSV for
`format=csv`, with the formula prefix), `POST /zw/collect` (when
`Config.Collector` is set) and the dashboard: the page at `/zw/`
(`/zw` redirects to it), `/zw/dashboard.js` and, with a theme,
`/zw/theme.css` (ETag, CSP). Status codes, error
bodies and headers are those of the TypeScript handler; a test replays
the requests of `testdata/http_parity.json`, which the TypeScript SDK
answered (`testdata/regen-http-parity.sh` rewrites it), on both
backends. The handler's routing is exact: a trailing slash, `//`, `..`
and `%2F` give 404.

**ServeMux cleans paths.** `http.ServeMux` cleans the path before it
picks a handler: for `//`, `..` and `/./` it answers with a redirect
(301, or 307 in newer Go releases) and the handler never sees the
request; only `%2F` still reaches it and gives 404. So a handler
mounted with `mux.Handle("/zw/", z.Handler())` is exact only for the
requests the mux lets through. For exact routing use `z.Middleware()`
around the mux (next section), which decides the mount on the path as
sent, or pass `Handler()` to an `http.Server` directly. `WithActor(ctx, actor)` names the actor of a request for the
access log when `Identify` is not set.

Differences from TypeScript:

- Dot segments in the path (`/zw/./api/v1/meta`) answer 404 when they
  reach the handler; the URL standard cleans them in TypeScript.
- The dashboard theme is written with its keys sorted.
- The collector's same-origin check compares the Origin with the
  request's `Host` (lower-case, default port dropped) and the scheme
  (TLS, or the trusted forwarded protocol), not with a URL built by the
  framework.
- `AccessEntry.Read` (`AccessRead`) carries what `OnAccess` learns of a
  read of the access log: format, limit, before, actor and outcome.

## net/http adapter

```go
z, _ := zaehlwerk.New(ctx, zaehlwerk.Config{ /* ... */ })

mux := http.NewServeMux()
mux.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
    _ = z.Track(r.Context(), "order.viewed", nil) // finds this request
    // ...
})
log.Fatal(http.ListenAndServe(":8080", z.Middleware()(mux)))
```

`Middleware(opts...)` returns a `func(http.Handler) http.Handler`. It is
the adapter of decision 0005 and holds no behaviour of its own:

- A request to `BasePath` or below goes to `Handler()`, so there is no
  separate mount. The decision is made on the path as sent, before the
  mux cleans it (see "ServeMux cleans paths" above): `//`, `..`, `/./`
  and `/zw/api/v1/meta/` reach `Handler()` and answer 404
  instead of a redirect. `/zwx` is not under `/zw`. With `BasePath`
  `"/"` only the paths `Handler()` serves are mounted (the dashboard owns
  `/`, `/dashboard.js` and `/theme.css`, the API `/api/v1/*`, the collector
  `/collect`).
- Any other request goes to your handler with the request stored in its
  context, so `Track(r.Context(), ...)` finds the visitor, and
  `Config.Identify` gets the `*http.Request` your handler sees. When the
  handler has returned, `Record` gets the method, the route template, the
  status, the response's `Content-Type` (sniffed from the first write
  when you set none, as `net/http` does), the headers and `RemoteAddr`;
  the raw path is never passed. Whether it is a view is `Record`'s rule.
  It runs on the request's goroutine, one insert, and a request whose
  handler panicked is not recorded.
- A failed `Record` does not touch the response: a `record_failed`
  warning goes to `OnWarning` (nothing once the instance is closed).
- The response writer passed down offers `http.Flusher`, `http.Hijacker`
  and `Unwrap()` for `http.ResponseController`; `ReadFrom` is not
  forwarded.

**Route template.** In this order: `SetRoute(ctx, template)` called by
your handler or an inner middleware; the function given to
`WithRoute(func(*http.Request) string)`; the request's `Pattern`, which
`http.ServeMux` sets, run through `RouteFromPattern`. A request with no
template is not recorded. `RouteFromPattern` writes `GET /orders/{id}` as
`/orders/:id`, `/files/{path...}` and the subtree `/files/` as
`/files/*`, `/{$}` as `/` and `/a/{$}` as `/a/` (a template the
collector accepts, and not `/a`), and drops the method and host. A
ServeMux pattern that is only `/` is a subtree and gives `/*`, which
`Record` does not record, like any route that is only a catch-all.
`RouteFromChi` is the conversion for chi, which matches exactly: `/` stays
`/`, `/files/` stays `/files/`, `{id}` and `{id:[0-9]+}` become `:id`
(the expression may contain `/` and braces) and a last `*` stays.

**chi.** chi is plain `net/http`; the core imports no router. Use the
middleware as the first `Use`, so that chi's route context is the one
your template is read from:

```go
r := chi.NewRouter()
r.Use(z.Middleware(zaehlwerk.WithRoute(func(r *http.Request) string {
    return zaehlwerk.RouteFromChi(chi.RouteContext(r.Context()).RoutePattern())
})))
```

chi writes `/files/*` and `/orders/{id}`, which `RouteFromChi` turns into
`/files/*` and `/orders/:id`; the home route `/` stays `/`, so the home
page is counted. (chi itself drops the trailing slash of a route, so it
reports `/files/` as `/files`.) `RouteFromChi` is tested with chi's
patterns as strings, as the module does not depend on chi.

**echo.** echo keeps its route in its own context, so an echo middleware
names it with `SetRoute`:

```go
e := echo.New()
e.Use(echo.WrapMiddleware(z.Middleware()))
e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
    return func(c echo.Context) error {
        err := next(c)
        zaehlwerk.SetRoute(c.Request().Context(), c.Path()) // "/orders/:id"
        return err
    }
})
```

The chi and echo snippets were run against chi v5.5.0 and echo v4.16.6
when they were written, in a module outside this repository: this module
has no dependency on either, and its tests cover `WithRoute` and
`SetRoute` with plain `net/http`. gin is not covered; its route
(`c.FullPath()`) would be passed to `SetRoute` the same way.

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
gofmt -l .
go vet ./...
go test ./...                                   # SQLite only
ZW_TEST_PG_URL=postgres://… go test ./...       # and PostgreSQL
```

`make check` at the repository root runs these steps when `go` is installed.
Run `go test -race ./...` before a release too.

## Release

`go/go.mod` declares `module github.com/vxrz/zaehlwerk/go`, a module in
the subdirectory `go/` of the repository, so its version tags carry that
prefix: `go/v0.1.0` (and `go/v0.2.0-rc.1`). `Version` in `zaehlwerk.go`
is the number without the prefix. A tag is the release: the Go module
proxy serves the module from it. The tag marks a commit that carries the
generated files (`scripts/go-release.sh`), because `go get` cannot run
`scripts/sdk-assets.sh`. The steps are in
[Releasing](../docs/RELEASING.md#go-module).

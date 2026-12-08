# Using the Go SDK

> **Status.** The Go SDK has the same core as TypeScript (ingestion,
> jobs, the query layer, the HTTP API, the collector and the dashboard)
> and a `net/http` middleware, which chi and echo use too. It passes
> every scenario and compliance case on SQLite and PostgreSQL
> ([SDKs and conformance](sdks.md)). The release workflow exists, but no
> version has been tagged yet: until one is, use a checkout (see
> [Install](#install)). The API can still change between `0.x` versions.

The reference for every function and setting is
[`go/README.md`](../../go/README.md). This page is the way in: install,
wire up a router, and see what the adapter does. The concepts (profiles,
the visitor hash, k-anonymity) are the same as in TypeScript; see
[How it works](how-it-works.md).

## Install

```sh
go get github.com/vxrz/zaehlwerk/go
```

The module path ends in `/go` and the package is named `zaehlwerk`, so
import it with a name:

```go
import zaehlwerk "github.com/vxrz/zaehlwerk/go"
```

Needs Go 1.26 or newer ([decision 0010](../decisions/0010-sdk-ground-rules.md)).
The module has no dependency on a router or a database driver: you
open the `*sql.DB` with the driver you like. A release is a tag
`go/vX.Y.Z` ([Releasing](../RELEASING.md#go-module)).

Before the first release, use a checkout, because the generated files
(profiles, migrations, dashboard bundle) are not committed to `main`:

```sh
git clone https://github.com/vxrz/zaehlwerk.git
cd zaehlwerk
(cd ts && npm ci)
./scripts/sdk-assets.sh
```

then, in your module, `go mod edit -replace
github.com/vxrz/zaehlwerk/go=/path/to/zaehlwerk/go`.

## Set up the core

One `*Zaehlwerk` per process, created once, with the host's own
database:

```go
db, err := sql.Open("pgx", os.Getenv("DATABASE_URL")) // or "sqlite"
// ...
z, err := zaehlwerk.New(ctx, zaehlwerk.Config{
    Profile:  "product",
    App:      "shop",
    Database: db, Dialect: zaehlwerk.Postgres, // or zaehlwerk.SQLite
    // r is the *http.Request of the request being served:
    Authorize: func(r *http.Request, a zaehlwerk.Action) bool { return isAdmin(r) },
    Identify:  func(request any) string { return userOf(request.(*http.Request)) },
    Events:    []string{"report.exported"},
    Props:     map[string][]string{"report.exported": {"format"}},
})
defer z.Close()
```

`Authorize` decides who may read statistics; without it nothing is
allowed. `Identify` names the user behind a view or an event; under the
`workforce` profile it is never stored raw. Pass the context of the
application to `New`, not a request's: it stops the job scheduler
when it ends. `Jobs` defaults to `"auto"`; with `"manual"` call
`z.RunJobs(ctx)` at least once a day.

## What the adapter does

`z.Middleware()` does these things and nothing else
([decision 0005](../decisions/0005-framework-agnostic-core.md)):

1. **Mounts** the HTTP API, the collector and the dashboard under
   `BasePath` (default `/zw`): a request to it goes to `z.Handler()`.
2. **Records views.** After your handler has answered, it calls
   `z.Record` with the method, status, content type, headers, the
   connection's address and **the route template from the router**, for
   example `/orders/:id`. The raw path is never passed on. What counts
   as a view (a `GET`, a 2xx page, HTML by default) is decided by the
   core, as in TypeScript.
3. **Makes `Track` find its request.** Inside a handler,
   `z.Track(r.Context(), name, props)` reads the visitor from that
   request.

An unmatched route has no template, so it is not recorded. A route that
is only a catch-all is not recorded either (`/files/*` is, a bare `/*`
is not). If recording fails, the request is not affected: a
`record_failed` warning goes to `OnWarning`.

### net/http

```go
mux := http.NewServeMux()
mux.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
    _ = z.Track(r.Context(), "report.exported", map[string]any{"format": "pdf"})
    // ...
})
log.Fatal(http.ListenAndServe(":8080", z.Middleware()(mux)))
```

The route template is `Request.Pattern`, which `http.ServeMux` sets
(Go 1.23 and later): `GET /orders/{id}` is `/orders/:id`,
`/files/{path...}` and a subtree such as `/files/` are `/files/*`.
`zaehlwerk.RouteFromPattern` is that conversion.

**Wrap the mux, do not mount in it.** `http.ServeMux` cleans a path
before it picks a handler: for `//`, `..` and `/./` it answers with a
redirect and your handler never sees the request. The middleware sees
the path as sent and gives everything under `BasePath` to the handler,
which routes exactly and answers 404 for such paths. If you mount
`z.Handler()` in the mux instead
(`mux.Handle("/zw/", z.Handler())`), those paths are redirected by the
mux (the status is 301 or 307, depending on the Go release), and views
are not recorded, because only the middleware records them.

### chi

chi is plain `net/http`, and the module imports no router, so tell the
middleware where chi keeps the pattern. Make it the first `Use`:

```go
r := chi.NewRouter()
r.Use(z.Middleware(zaehlwerk.WithRoute(func(r *http.Request) string {
    return zaehlwerk.RouteFromChi(chi.RouteContext(r.Context()).RoutePattern())
})))
r.Get("/orders/{id}", orderHandler)
```

`/orders/{id}` is `/orders/:id`, `/api/runs/{n:[0-9]+}` (also under
`r.Route`) is `/api/runs/:n`, `/files/*` stays `/files/*`, and the home
route `/` stays `/`, so the home page is counted. Use `RouteFromChi`, not
`RouteFromPattern`: chi matches exactly, while a ServeMux pattern ending in
`/` is a subtree.

### echo

echo keeps its route in its own context, so a small echo middleware hands
it over with `SetRoute`:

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

Both snippets were run against chi v5.5.0 and echo v4.16.6 when they
were written. gin has no adapter yet; the same `SetRoute` call with
`c.FullPath()` would do, but it is not tested.

## Behind a proxy

Without `TrustProxy` the core never reads `X-Forwarded-For`: the client
address is the connection's, which behind a reverse proxy is the proxy.
Set `TrustProxy` to the number of proxies in front of the app (or their
addresses), and let the proxy pass the header on. The adapter only hands
over the connection's address and the headers; the rules are the core's,
so they are the same as for TypeScript.

## Differences from TypeScript

- There is no `<Pageview />` component and no browser script in the Go
  module: a separate single-page frontend sends the beacon of the spec's
  "Collector" section itself (or uses the TypeScript package's
  `zaehlwerk/browser`), and the backend sets `Views: "none"`.
- Types rule out some errors TypeScript checks at runtime, and a zero
  value means "not set"; see
  [Differences from TypeScript](../../go/README.md#differences-from-typescript).
- `RoutesExclude` takes strings (templates and prefixes ending in `*`),
  not regular expressions.

## Releases

A maintainer releases the module by pushing the tag `go/v<version>`; the
workflow checks and verifies it and publishes nothing, because the Go
module proxy serves the module from the tag. The steps, and why the tag
points to a commit with the generated files, are in
[Releasing](../RELEASING.md#go-module).

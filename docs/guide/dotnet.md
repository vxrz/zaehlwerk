# Using the C# SDK

> **Status.** The C#/.NET SDK has the same core as TypeScript (ingestion,
> jobs, the query layer, the HTTP API, the collector and the dashboard) and
> an ASP.NET Core middleware. It passes every scenario and compliance case
> on SQLite and PostgreSQL ([SDKs and conformance](sdks.md)). The release
> workflow exists, but no version has been published to NuGet yet: until the
> first one is, build from a checkout (see [Install](#install)). The API can
> still change between `0.x` versions.

The reference for every type and setting is
[`dotnet/README.md`](../../dotnet/README.md). This page is the way in:
install, wire up ASP.NET Core, and see what the adapter does. The concepts
(profiles, the visitor hash, k-anonymity) are the same as in TypeScript; see
[How it works](how-it-works.md).

## Install

```sh
dotnet add package Zaehlwerk              # the core, no dependencies
dotnet add package Zaehlwerk.AspNetCore   # the ASP.NET Core middleware
```

Needs .NET 10. `Zaehlwerk` has no package dependencies
([decision 0010](../decisions/0010-sdk-ground-rules.md)): storage goes through
ADO.NET, so you bring the provider (`Microsoft.Data.Sqlite`, Npgsql, ...).
`Zaehlwerk.AspNetCore` depends on `Zaehlwerk` and on the shared framework
`Microsoft.AspNetCore.App` that your web application already references; the
core never references ASP.NET.

Before the first release, build the packages from a checkout:

```sh
git clone https://github.com/vxrz/zaehlwerk.git
cd zaehlwerk
(cd ts && npm ci)
./scripts/sdk-assets.sh                  # the dashboard bundle, profiles and migrations
./scripts/dotnet-pack.sh /tmp/zw-nuget   # then add /tmp/zw-nuget as a package source
```

## Set up

```csharp
using Zaehlwerk;
using Zaehlwerk.AspNetCore;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddZaehlwerk(sp => new ZaehlwerkOptions
{
    Profile = "product",
    App = "shop",
    Database = new DatabaseOptions { Connection = new SqliteConnection("Data Source=zw.db") },
    Authorize = (request, action) =>
        ValueTask.FromResult(request is HttpContext c && c.User.IsInRole("Admin")),
    Identify = request => (request as HttpContext)?.User.Identity?.Name,
    Props = new Dictionary<string, IReadOnlyList<string>> { ["order.placed"] = ["channel"] },
});

var app = builder.Build();
app.UseZaehlwerk();
app.MapGet("/orders/{id:int}", async (int id, ZaehlwerkService zw) =>
{
    await zw.TrackAsync("order.placed", new Dictionary<string, object?> { ["channel"] = "web" });
    return Results.Content("<p>order</p>", "text/html");
});
app.Run();
```

`Authorize(request, action)` decides who may read statistics; without it
nothing is allowed. `request` is **the `HttpContext`**, so the rule can use
the host's login, claims and `IAuthorizationService`. `Identify` names the
user behind a view or an event; under the `workforce` profile it is never
stored raw. Give Zählwerk a database connection of its own: it runs one
statement at a time on it.

## What the adapter does

It does three things, and nothing else
([decision 0005](../decisions/0005-framework-agnostic-core.md)):

1. **Mounts** the HTTP API, the collector and the dashboard under
   `BasePath` (default `/zw`) by passing those requests to
   `ZaehlwerkService.HandleAsync` and writing its answer.
2. **Records views.** Once the response to any other request has completed,
   so recording never delays it, it calls `RecordAsync` with the method, status, content type,
   headers, the connection's address and **the route template from endpoint
   routing**, for example `/orders/:id`. The raw path is never passed on. What
   counts as a view (a `GET`, a 2xx page, HTML by default) is the core's
   decision, as in TypeScript.
3. **Makes `TrackAsync` find its request**, so `zw.TrackAsync(name, props)`
   reads the visitor from the current request with no argument.

An unmatched route has no template, so it is not recorded; a route that is
only a catch-all is not recorded either (`/files/{**path}` is recorded as
`/files/*`). If recording fails, the answer is unaffected and a
`record_failed` warning goes to `OnWarning`.

## Paths, `//` and `..`

The middleware matches the target **as the client sent it**. Kestrel keeps
`//` and `%2F` in `Request.Path` but removes dot segments, so the app's own
routing would see `/x/../zw/api/v1/meta` as `/zw/api/v1/meta`. Zählwerk does
not: under the base path, `//`, a trailing slash, `..`, `.` and `%2F` are a
404 from the handler, and a target that is not the base path as sent is an
ordinary request for your app. If your server or proxy normalises paths before
Kestrel, set `BasePath` to the path the app receives. A target that is not in
origin form (`GET http://host/...`) falls back to the path the server parsed
and normalised. With `UsePathBase`, `BasePath` includes it (`/app/zw`) and
`UseZaehlwerk` comes after `UsePathBase` (and after the `UseRouting()` that
follows it), or the recorded templates lack the path base. A proxy that strips
a prefix in front of the base path is not supported: the dashboard hands
`BasePath` to the browser. Details are in the
[README](../../dotnet/README.md#aspnet-core).

## Behind a proxy

Without `TrustProxy` the core never reads `X-Forwarded-For`: the client
address is the connection's, which behind a reverse proxy is the proxy. Set
`TrustProxy` to the number of proxies in front of the app (or their
addresses). If you use ASP.NET's forwarded-headers middleware, which
rewrites the connection's address, leave `TrustProxy` off, or the header is
read twice.

## Differences from TypeScript

- The adapter is middleware, not a plugin. There is no `<Pageview />`
  component: a separate single-page frontend sends the beacon of the spec's
  "Collector" section itself (or uses the TypeScript package's
  `zaehlwerk/browser`), and the backend sets `Views = ViewsMode.None`.
- `Authorize` may be asynchronous and gets a `ZaehlwerkAction`; the path
  rules differ as described above and in the README.

## Releases

A maintainer publishes both packages by pushing the tag
`dotnet/v<version>`; the workflow checks, builds and uploads them. The steps
are in [Releasing](../RELEASING.md#nuget-packages).

# Zaehlwerk (.NET)

The C#/.NET SDK of Zählwerk: NuGet package `Zaehlwerk`, namespace
`Zaehlwerk`, for .NET 10. It is being ported from the TypeScript SDK.
Today it validates a configuration and describes it (profiles,
configuration, the compliance description), it records page views and
events into the host's database, it runs the jobs (rollup, day close,
retention) and it answers questions through the query layer, and it serves the HTTP
API, the collector and the dashboard through a framework-neutral handler. It
has no framework in it; the ASP.NET Core adapter is the separate package
`Zaehlwerk.AspNetCore` ([below](#aspnet-core)). The ground rules are in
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

## Recording

```csharp
var db = new SqliteConnection("Data Source=app.db");   // or an NpgsqlConnection
var options = new ZaehlwerkOptions
{
    Profile = "product",
    App = "shop",
    Database = new DatabaseOptions { Connection = db },  // Dialect follows the provider
    Props = new Dictionary<string, IReadOnlyList<string>> { ["report.exported"] = ["format"] },
    Identify = request => (request as MyRequest)?.UserId,
};
await using var zw = ZaehlwerkService.Create(options);  // validates, then migrates in the background

// An adapter calls this for each finished request:
RecordResult result = await zw.RecordAsync(new RecordRequest
{
    Method = "GET", Route = "/items/:id", Status = 200, ContentType = "text/html",
    Headers = headers, RemoteAddress = "203.0.113.7", Request = myRequest,
});

// The host's own events; props are cut down to the allow-list:
using (zw.WithRequest(new RequestContext { Headers = headers, RemoteAddress = ip, Request = myRequest }))
{
    await zw.TrackAsync("report.exported", new Dictionary<string, object?> { ["format"] = "pdf" });
}
```

- `ZaehlwerkService.Create` validates like `Compliance.DescribeConfiguration`
  and also needs `Database`. `Ready` completes when the migrations ran;
  every call waits for it, and a failed migration surfaces there.
- **Storage** goes through ADO.NET `System.Data.Common.DbConnection`; the
  library has no package references. `?` in the SDK's SQL is rewritten to
  `$1` for PostgreSQL and a named parameter for SQLite, never inside a
  quoted literal, identifier, comment or dollar-quoted string. Migrations
  are the `schema/<dialect>/*.sql` files of `spec/schema`, embedded in the
  assembly, run in name order, each in one transaction; the table prefix
  (`TablePrefix`, default `zw_`) replaces `{{prefix}}`. Times are integer
  milliseconds UTC.
- A failed migration is permanent for that instance: `Ready` stays faulted
  and every call throws that error. Fix the cause and create a new service.
- The connection is the host's: the service opens it if it is closed, runs
  one statement or transaction at a time on it, and never closes it.
  Concurrent requests queue on an internal semaphore, so one shared
  connection serialises all recording; the cost is one statement at a time.
  `DisposeAsync` refuses new calls, waits for the running ones, then returns. Give
  Zählwerk a connection of its own. `Dialect` is read from the provider's
  type name (`Npgsql`, `Sqlite`); set it for any other provider.
- `RecordAsync` returns why a request was not recorded (`RecordSkip`):
  not a view under `Views` (method, status, prefetch, content type), no
  route, a catch-all route, `Routes.Exclude`, a known bot, or a closed day.
  A route with a catch-all after a prefix is stored as the prefix and `*`.
  The client address behind proxies follows `TrustProxy`; a header sent
  on several lines is read as all of them joined with ", ", as Node does.
- `TrackAsync` reads the request of its `request` argument or of
  `WithRequest`; an event named in `EventsWithoutPerson` reads none. The key
  `__proto__` is never stored, as in TypeScript.
- The visitor hash, props JSON, device class, bot list, route rules and
  referrer host give the same bytes as the TypeScript SDK. The referrer
  host is the WHATWG URL parser's `hostname` (IPv4 number forms,
  percent-decoding, IDNA, IPv6, refusal of ports above 65535); its IDNA
  step uses .NET's `IdnMapping`, which needs ICU, so run with
  globalization not set to invariant when referrers carry non-ASCII hosts.
  A difference: `IdnMapping` refuses a non-ASCII label whose encoded form is
  over 63 characters, which the URL standard accepts. Such a referrer has no
  host, and such an `Origin` matches nothing (the collector answers 403).
- Salts are in the database, shared by every process on it. Day close
  deletes them; a day that was closed has no salt, and an event of that
  day with a person is not recorded.

## Jobs

```csharp
RunReport report = await zw.RunJobsAsync();          // or RunJobsAsync(nowMs)
JobStatus status = await zw.StatusAsync();           // LastDayClose, DayCloseOverdue
```

- `RunJobsAsync` runs rollup, day close and retention in this order. Each
  takes its own lease, the `meta` row `lease/rollup`, `lease/day_close` or
  `lease/retention`, for ten minutes and clears it in a `finally`, so
  several processes never run the same job at once; a job whose lease
  another process holds is reported as not run (`JobResult.Ran` is false).
  A lease whose release fails stays until it expires; the failure never
  hides the job's result or error. A job that throws does not stop the
  following ones; the first error is thrown after all three.
- Rollup writes `rollup_hour` for every closed hour (its end plus five
  minutes has passed) and moves the watermark `job/rollup_hour/last`.
  Day close does the same for days: in one transaction per day it writes
  `rollup_day` for every grouping of up to four members (module cells at
  `Modules.Depth`, views only; events without a person count as events and
  add no visitor), deletes the salts of that day and earlier, and purges
  the day's raw events (`raw_retention: day_close`) or only their visitor
  hashes (`hash_kept: until_day_close`), then moves `job/day_close/last`.
  Salts and raw rows that arrive for a closed day are deleted by the next
  run and are not counted.
- Retention deletes rollups older than their months and raw events older
  than `RawDays`, but keeps raw events that are not rolled up or not
  closed yet: with a missing rollup watermark, or a missing or empty day
  close marker, it deletes no raw event. Overrides of `Retention` can
  only shorten the profile's values.
- With `Jobs = JobsMode.Auto` (the default) the service runs the jobs once
  when it is ready, then every hour five minutes after the hour, on a
  `PeriodicTimer`. `DisposeAsync` stops the timer and waits for a run in
  progress before it releases the connection lock. With `Jobs = Manual`
  the host calls `RunJobsAsync` at least once a day, for example from a
  hosted service's timer. A host that wants the `IHostedService` shape
  starts the service in `StartAsync` and disposes it in `StopAsync`; the
  library has no dependency on the hosting package.
- Whatever `Jobs` says, `RecordAsync` and `TrackAsync` check `meta` at
  most once a minute, and when day close is overdue (a UTC day ended more
  than two hours ago and is not closed; before the first day close only if
  an event of such a day exists) they warn once per overdue day with the
  code `day_close_overdue` and start the jobs in the background, without
  delaying the request. A background run that fails warns with
  `job_failed`; `ZaehlwerkWarning.Error` holds the exception.
- A warning goes to `OnWarning`, or to standard error when none is set.
- With a `JobsDriver` the SDK starts no scheduler and no catch-up; the
  interface has no members to hand jobs over yet, so the host calls
  `RunJobsAsync` itself.
- Background jobs share the one connection with recording, through the
  same semaphore, so a host that reads the connection itself at the same
  moment gets a "command in progress" error: give Zählwerk a connection
  of its own, as before.

## Questions

```csharp
AskResult result = await zw.AskAsync("admin@shop.example", new Question
{
    Metrics = ["events", "visitors"],
    Dimensions = ["route"],
    Filters = [new("device", ["mobile"])],   // pairs, in the order they are checked
    Period = new QuestionPeriod("2026-12-01", "2026-12-01"),
});
if (result is Answer answer) { /* answer.Rows, answer.Suppressed, answer.Partial */ }
else if (result is Refusal refusal) { /* refusal.Error, refusal.Detail */ }
string json = result.ToJson();   // as the TypeScript SDK's JSON.stringify
```

- `AskAsync` is the TypeScript `ask`: the same checks in the same order
  with the same messages, day cells from `rollup_day`, k-anonymity with
  complementary and module-line suppression, rows without a person, `hide`,
  hours from `rollup_hour` checked against their day cells, and partial
  cells. Members and rows sort by UTF-8 bytes, as TypeScript does.
- A question the format or the profile does not allow returns a `Refusal`
  (`invalid_question` or `not_allowed_by_profile`); an empty actor throws
  `ArgumentException`.
- Every question, a refused one too, is written to the access log when the
  log is on (its shape and outcome, never the answer) and then handed to
  `OnAccess` (a `Func<AccessEntry, Task>`), also when the log is off. If
  either throws, the exception propagates and nothing is answered.
- `AskAsync` has no cap on the period: `MaxPeriodDays` belongs to the HTTP
  API and the handler enforces it.
- Questions run on the service's semaphore like recording does, so they
  wait for each other and for writes on the shared connection.

## HTTP

```csharp
var options = new ZaehlwerkOptions
{
    Profile = "product",
    Database = new DatabaseOptions { Connection = db },
    Authorize = async (request, action) => await HostRights.AllowsAsync(request, action),   // View, Audit, Admin
    Identify = request => (request as MyRequest)?.UserId,
    TrustProxy = TrustProxyOptions.FromHops(1),
    Collector = new CollectorOptions { Routes = ["/", "/items/:id"], Origins = ["https://app.example"] },
    Dashboard = new DashboardOptions { Title = "Shop analytics", Locale = Locale.De },
};
await using var zw = ZaehlwerkService.Create(options);

// An adapter turns the server's request into this and writes the answer back:
HttpResponse res = await zw.HandleAsync(
    new HttpRequest
    {
        Method = "GET", Path = "/zw/api/v1/stats", Query = "metrics=events&period=7d",
        Headers = headers, Body = bodyStream,
    },
    new HandlerContext { Request = myRequest, RemoteAddress = "203.0.113.7" });
// res.Status, res.Headers (lower-case names, in the order set), res.Body
```

- `HandleAsync` is the TypeScript `handler` with no web `Request` and no
  ASP.NET dependency. `Path` is the path as sent, `BasePath` included,
  percent-encoded and without the query; the handler matches it exactly, so
  `//`, a trailing slash, `..` and `%2F` find nothing (404), and the only
  file it ever reads is the bundle, by its own fixed name. It never throws
  for a failure of the request: that is a 500, and a disposed service answers
  503 where it would have answered. Only a cancelled token throws.
- **Endpoints** under `BasePath`: `api/v1/meta`, `api/v1/stats` (parameters
  `metrics`, `dimension`, `granularity`, `period` or `from` and `to`,
  `filter.<dimension>`), `api/v1/access-log` (`limit`, `before`, `format`
  `json` or `csv`, `actor`, `outcome`; a CSV cell that starts with
  `= + - @` tab or CR gets a `'` in front), `collect`, and the dashboard's
  page, `dashboard.js`, `theme.css` (only with a theme) and the redirect from
  `BasePath` to `BasePath/`. Status, error bodies and headers are
  TypeScript's, down to `Retry-After`, the CSP, `nosniff` and the ETag with
  `If-None-Match` for the bundle and the theme. `MaxPeriodDays` is enforced
  here with the same message.
- **`Authorize`** gets the framework's request (`HandlerContext.Request`), or
  the `HttpRequest`, and `View` for `meta` and `stats`, `Audit` or then `Admin`
  for the access log; `meta` also reports the `Admin` and `Audit` rights. Only
  `true` allows; without `Authorize` everything is refused (403). The
  collector and the dashboard's files are public. An exception is a 500.
  The actor of the access log is `HandlerContext.Actor`, else what `Identify`
  returns, else `anonymous`.
- **Collector** (`POST BasePath/collect`): the answers and their order are
  the spec's (405, 403 `forbidden_origin`, 429 with `Retry-After`, 415, 413,
  400 `invalid_beacon` with its reason, 204). A browser request is the page's
  own when `Sec-Fetch-Site` says `same-origin`, or when its `Origin` has the
  host of the request: the `Host` header and, behind `TrustProxy`,
  `X-Forwarded-Host`, each read as a URL host (lower case, the scheme's
  default port dropped, ports in ASCII digits only), so a proxy that ends TLS
  does not make the page look foreign. `Origins` allows others and sets CORS.
  A request with neither header is not from a browser and passes. The body is
  read up to the limit and one byte more, never further: a longer body, or a
  `Content-Length` above the limit, is a 413 at once. The rate limit is one
  minute per client address, in memory and per process; with a
  `RateLimitKey` the key has its own bucket and the address a higher ceiling
  (`RateLimitPerAddress`). A beacon is recorded like a server view, with the
  beacon's own `referrer` and never the page's `Referer`. A dropped beacon is
  counted in `collector_rejected` without its content.
- **Forwarded headers** are read only with `TrustProxy`: the client address
  from `X-Forwarded-For` (lines joined with ", ", as Node does), and the page's
  host from `X-Forwarded-Host`.
- **No header carries a line break.** The 308 redirect of the dashboard puts
  the query in `Location` with tab, CR and LF removed, the fragment cut off,
  and space, control characters, non-ASCII bytes and `"`, `<`, `>` and `'`
  percent-encoded (the URL standard's query set; existing `%XX` escapes and
  other ASCII stay), and the handler refuses to send any header
  with a line break in its name or value (500).
- **Dashboard files** come from the bundle embedded in the assembly
  (`_assets/zaehlwerk-dashboard.js`, by `scripts/sdk-assets.sh`); a package
  built without it answers 500 `dashboard_missing` for `dashboard.js`.
- Every statement of the handler (the questions, the access log, the status,
  the beacons and their count) runs on the service's semaphore like recording
  does, so a request waits for a write on the shared connection.

## ASP.NET Core

`Zaehlwerk.AspNetCore` is a second NuGet package for .NET 10. It depends on
`Zaehlwerk` (at least the same version) and on the shared framework
`Microsoft.AspNetCore.App`, which the host already has; it adds no package.

```csharp
using Zaehlwerk;
using Zaehlwerk.AspNetCore;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddZaehlwerk(sp => new ZaehlwerkOptions
{
    Profile = "product",
    Database = new DatabaseOptions { Connection = new SqliteConnection("Data Source=zw.db") },
    // `request` is the HttpContext:
    Authorize = (request, action) =>
        ValueTask.FromResult(request is HttpContext c && c.User.IsInRole("Admin")),
    Identify = request => (request as HttpContext)?.User.Identity?.Name,
    TrustProxy = TrustProxyOptions.FromHops(1),
});

var app = builder.Build();
app.UseZaehlwerk();                       // or app.UseZaehlwerk(zw) for a service you created
app.MapGet("/orders/{id:int}", async (int id, ZaehlwerkService zw) =>
{
    await zw.TrackAsync("order.viewed");  // finds the request, no argument
    return Results.Content("...", "text/html");
});
app.Run();
```

- `AddZaehlwerk` registers one `ZaehlwerkService` as a singleton, from
  options or from a function of the service provider. It is created when
  `UseZaehlwerk()` resolves it, at start-up, so a wrong setting stops the
  application there; the host disposes it on shutdown. A service you made
  with `ZaehlwerkService.Create` goes to `UseZaehlwerk(zw)` and you dispose it.
- The middleware does two things and nothing else (decision 0005). A
  request at or below `BasePath` goes to `HandleAsync`, and its answer is
  written back. Any other request runs the rest of the pipeline inside
  `WithRequest`, so `TrackAsync` reads the visitor from it with no
  argument, also in a background task started from the request. Once the
  response has completed (`HttpContext.Response.OnCompleted`), `RecordAsync`
  gets the method, status, content type, header lines, the connection's
  address and the route template, so recording never delays the response; the
  service's dispose waits for a record that is running. The template and the
  status are read when the pipeline returns, before `UsePathBase` restores the
  path base.
- **The route template** comes from endpoint routing: the matched
  `RouteEndpoint`'s `RoutePattern`, with `PathBase` in front. A parameter
  is `:name`, a literal colon is `::` (as in the Fastify adapter; a literal `*`
  stays), a catch-all (`{*path}`, `{**path}`) is `*`, and constraints,
  defaults and `?` are dropped: `/orders/{id:int}` is `/orders/:id`,
  `/files/{**path}` is `/files/*`. It is built from the parsed pattern
  rather than from `RawText`, so `{{`, and regular expressions with braces
  inside a constraint, need no parsing of our own. A request that no route
  matched has no template and is not recorded; neither is one whose pattern
  is only a catch-all. The raw path is never recorded.
- `Authorize`, `Identify` and `RateLimitKey` receive the `HttpContext`
  (`HandlerContext.Request`, `RequestContext.Request`), so the host's
  login, claims and policies are available. For policies, call
  `IAuthorizationService` from `Authorize`; the package ships no helper
  for it.
- **The path the handler sees.** The middleware matches the request target
  as the client sent it (`IHttpRequestFeature.RawTarget`, path part), not
  `Request.Path`. Checked on Kestrel: `Request.Path` keeps `//` and `%2F`
  but removes dot segments (also `%2e%2e`) and decodes other escapes, so
  `/x/../zw/api/v1/meta` reaches the app as `/zw/api/v1/meta`. The handler
  never sees that: a target that is not `BasePath` or below it, as sent, is
  an ordinary request for the app (`/ZW/...`, `//zw/...`, `/zw%2Fapi/...`
  and `/x/../zw/...` serve nothing of Zählwerk), and one below it that has
  `//`, a trailing slash, `..`, `.` or `%2F` is the handler's 404. A target
  that is not in origin form (`GET http://host/...`) falls back to `PathBase`
  and `Path`, which the server has parsed and normalised. Another server may
  pre-normalise the target too.
- **`BasePath` is matched against the target the app receives, and the
  dashboard hands the same path to the browser** (its page, bundle, API calls
  and the 308 `Location`). So it must be the path the client uses: a
  `UsePathBase("/app")` prefix is part of it (`BasePath = "/app/zw"`), and a
  reverse proxy must not strip a prefix in front of it. A proxy that strips
  one (the client asks `/public/zw/`, the app receives `/zw/`) is not
  supported: with `BasePath = "/zw"` the dashboard would ask for `/zw/...`
  and miss the prefix, and with `BasePath = "/public/zw"` the app would never
  match it. Keep the prefix on the way in and use `UsePathBase`.
- **Order.** `UseZaehlwerk` comes after `UsePathBase`, and after an explicit
  `UseRouting()` that follows it (ASP.NET needs routing after `UsePathBase`;
  `WebApplication` otherwise puts routing first, where a path base cannot
  apply). In the wrong order, before `UsePathBase`, serving still works, as it
  matches the raw target, but recorded templates lack the path base
  (`/orders/:id`, not `/app/orders/:id`); a test pins this.
- The answer's headers are appended one per line, the body is written with
  its `Content-Length`; a request aborted by the client ends quietly.
  Header lines and the address are copied when the request starts, and
  `Request` on the contexts is the live `HttpContext`, which the server
  reuses after the request: read it inside the request.
- A view that cannot be stored never fails the response: it warns with the
  code `record_failed` (to `OnWarning`) and the answer is already sent. A
  request that throws is not recorded.
- Put the middleware after what must change the request first (forwarded
  headers, if you use ASP.NET's own instead of `TrustProxy`; then leave
  `TrustProxy` off, or the header is read twice) and before the endpoints.
  It works before or after an explicit `UseRouting()`.
- The package's tests run a real Kestrel server in the test process (no
  `TestHost` or `Mvc.Testing` package) and check recording, `Track`, serving,
  odd paths, `UsePathBase`, registration and a failing record, on SQLite and,
  with `ZW_TEST_PG_URL`, PostgreSQL.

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
- `Authorize` and the collector's `RateLimitKey` may be asynchronous, as in
  TypeScript: they return a `ValueTask` (`ValueTask.FromResult(true)` for a
  plain answer), and an exception or a faulted task is a 500
  `{"error":"internal"}` for `Authorize`, and no key (the address alone
  limits) for `RateLimitKey`. `Identify` is synchronous. `Authorize` gets a `ZaehlwerkAction` (`View`,
  `Audit`, `Admin`) where TypeScript passes a string. `HandleAsync` takes an
  `HttpRequest` with the path as sent and no URL, so the page's own host is
  the `Host` header, not the request URL's; and where TypeScript's `URL`
  resolves `..` and `.` in a path before matching, the handler matches the
  raw path and answers 404.
- Nothing in the core depends on ASP.NET; the adapter is `Zaehlwerk.AspNetCore`.
- The Laufzettel integration (`zaehlwerk/laufzettel`) is not ported.
- `database` is `Database` (a `DbConnection` and a dialect), not a driver
  object; `onWarning` is `OnWarning` and has `forwarded_for_ignored`,
  `day_close_overdue` and `job_failed` today; without it warnings go to
  standard error, as `console.warn` is TypeScript's default. `Identify` is synchronous.
- `Headers` is any sequence of name and value pairs, so a repeated header
  is passed once per line; a dictionary works too. `RequestContext.Request`
  is the host's own object, which `Identify` receives. `routes.exclude` takes strings only, no regular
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
`ts/packages/zaehlwerk/src/compliance/__snapshots__/`. Ingestion has fixed
hash, props, route, bot, device and referrer-host values that were computed
with the TypeScript SDK's own functions. The jobs test replays the events
and job runs of `tests/Zaehlwerk.Tests/Fixtures/ts_jobs.json`, written by
the TypeScript SDK, and compares the tables after every run: rows in full
for `workforce`, their count and SHA-256 for the other cases.
`Fixtures/regen-ts-jobs.sh` regenerates it (needs `npm ci` in `ts/`).
The query test replays `Fixtures/ts_query.json`, a byte-identical copy of
the Python port's fixture (31 questions for four configurations), and
`Fixtures/ts_query_order.json`, whose questions are JSON text with
filters written out of order, so the first bad filter in JavaScript object
order decides the refusal. Every answer must be the same JSON, key order
included, and so must the access log. `Fixtures/regen-ts-query.sh` and
`Fixtures/regen-ts-query-order.sh` regenerate them.

The HTTP test replays `Fixtures/ts_http.json`, a byte-identical copy of the
Python port's fixture: 63 events, a job run and about 220 requests for three
configurations, with status, headers and body of every answer written by the
TypeScript handler (the bundle by its SHA-256). `Fixtures/regen-ts-http.sh`
regenerates it; keep it equal to `python/tests/fixtures/ts_http.json`.
`HttpTests.cs` adds what the fixture cannot: exact routing, the redirect's
`Location`, the origin check, a body that never ends, `Authorize`, and a
closed service.

`scripts/dotnet-pack.sh` (also run by `make check`) builds both packages and
fails unless the core has no dependency and carries the embedded files, and
the adapter depends only on `Zaehlwerk` at least at the same version and on the
framework reference. Releases are described in
[RELEASING.md](../docs/RELEASING.md#nuget-packages).

The tests run on SQLite in memory, and on PostgreSQL when `ZW_TEST_PG_URL`
is set to a `postgres://user:password@host:port/database` URL (each test
uses a schema of its own, dropped afterwards):

```sh
ZW_TEST_PG_URL=postgres://postgres:postgres@localhost:5432/postgres dotnet test
```

### Conformance scenarios

`tests/Zaehlwerk.Tests/Scenarios/` runs every file of `spec/scenarios`
for each of its profiles and backends: `view`, `track`, `run` and `query`
steps go through `ZaehlwerkService` (a `run` step calls `RunJobsAsync`,
which runs all three jobs), `expect` tables, `scan` and `configure` as the
README of the scenarios defines them. A query step compares a refusal by
its code, and an answer by the scalars it names and its rows, suppressed
and partial cells as multisets. After each step the runner waits for the
background work a request started. All 29 files pass in full. A `collect` step
posts the beacon to `/zw/collect` through `HandleAsync`, from the page's own
origin or the one the step names; the `meta` check reads `/zw/api/v1/meta`.
In `configure` steps, a setting
the C# options cannot express (`trackEverything`) is reported as the
invalid setting it names, since no such property can be written.

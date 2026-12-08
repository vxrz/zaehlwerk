# Zaehlwerk (.NET)

The C#/.NET SDK of Zählwerk: NuGet package `Zaehlwerk`, namespace
`Zaehlwerk`, for .NET 10. It is being ported from the TypeScript SDK.
Today it validates a configuration and describes it (profiles,
configuration, the compliance description), it records page views and
events into the host's database, it runs the jobs (rollup, day close,
retention) and it answers questions through the query layer. It has no
HTTP handler, collector or adapter yet. The ground rules are in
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
    Filters = new Dictionary<string, IReadOnlyList<string>> { ["device"] = ["mobile"] },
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
- There is no cap on the period yet: `maxPeriodDays` belongs to the HTTP
  API and arrives with the HTTP handler (#167).
- Questions run on the service's semaphore like recording does, so they
  wait for each other and for writes on the shared connection.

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
- Not ported yet, because they need HTTP: `authorize`, `maxPeriodDays`
  and the collector's `rateLimitKey`. The
  collector, `basePath` and `dashboard` are validated but do nothing yet.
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
background work a request started. 25 of the 29 files pass in full. The
other four need the HTTP handler (#167) and are on a named pending list in
`ScenarioTests.cs` with the step they stop at: the first `collect` step
(`Z10-collector.workforce`, `Z11-views-none`, `Z14`), or for `Z13` the
check of the meta endpoint, which the overdue day close before it already
passes through. A pending file runs
up to that step with every earlier step checked in full (a failure there
fails the run), and a pending file that passes completely fails the run,
so the list shrinks as the issues land. In `configure` steps, a setting
the C# options cannot express (`trackEverything`) is reported as the
invalid setting it names, since no such property can be written.

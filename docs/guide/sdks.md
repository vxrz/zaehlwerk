# SDKs and conformance

## Which SDKs exist

| SDK | Status | Hooks into | Dashboard | Milestone |
|---|---|---|---|---|
| TypeScript | **Available**, the only SDK today: `zaehlwerk` on npm | One core with Fastify, Express, Hono, Next.js, React Router, Node and web adapters, and a cookieless page-view beacon | Web component under `basePath` | M1 |
| Python | **In progress** for v0.3: `python/` holds a scaffold with no API yet | ASGI middleware for NiceGUI and FastAPI; `track()` and a page hook for Streamlit | Native NiceGUI charts and a Streamlit component | M2 |
| Go | **In progress** for v0.3: `go/` holds a scaffold with no API yet | `net/http` middleware; chi, echo and gin adapters | Web component | M3 |
| C#/.NET | **In progress** for v0.3: `dotnet/` has profiles, configuration, the compliance description, ingestion, storage, the jobs, the query layer, the HTTP handler with the collector and the dashboard, and the ASP.NET Core middleware in the separate package `Zaehlwerk.AspNetCore`; no version published to NuGet yet | ASP.NET Core middleware | Web component | M3 |

The planned order and the gate between milestones are in the spec,
"Milestones and open questions". Steward is the first user and the
acceptance case for TypeScript. For the TypeScript SDK see
[Using the TypeScript SDK](typescript.md). The Python and Go ports
follow [Python and Go](#python-and-go) below; issues #134 to #145 track
them. The C# port follows [C#/.NET](#cnet) below; issues #163 to #168
(CS1 to CS6 in the v0.3 plan) track it. No other SDKs are planned.

## How SDKs behave the same

Three things are shared, and an SDK defines no behaviour outside them.

```mermaid
flowchart LR
    subgraph shared["Shared, in spec/"]
        spec["SPEC.md<br/>behaviour"]
        prof["profiles.yaml<br/>privacy rules as data"]
        schema["schema/<br/>SQL per dialect"]
        sc["scenarios/<br/>conformance cases"]
    end
    subgraph sdks["SDKs"]
        ts["TypeScript<br/>(available)"]
        py["Python (planned)"]
        go["Go (planned)"]
        cs["C#/.NET (planned)"]
    end
    shared -->|"implement and must pass"| sdks
```

1. **The spec is the source of truth** ([`spec/SPEC.md`](../../spec/SPEC.md)).
   A change in behaviour starts as a change to the spec and a scenario,
   then code. This includes details that decide the numbers, such as the
   byte layout of the visitor hash and the order in which complementary
   suppression picks cells, so every SDK computes the same values.
2. **Privacy rules are data** ([`spec/profiles.yaml`](../../spec/profiles.yaml)).
   Every SDK loads this file (or a copy generated from it) and enforces
   it in ingestion, the jobs and the query layer. Rules are never
   hard-coded per SDK. The TypeScript SDK validates the file when it
   loads it.
3. **The scenarios prove it** ([`spec/scenarios/`](../../spec/scenarios/)).
   Every SDK runs every scenario file and must produce the expected
   stored rows and query answers. Names follow each language; behaviour
   does not.

The schema (`spec/schema/`) is shared too, so an SDK in another language
reads and writes the same tables.

## Conformance scenarios

A scenario is a YAML file that feeds fixed requests and `track()` calls
in at fixed times, runs jobs, asks questions and checks what is stored
and what comes back. It runs once per profile it lists, on an empty
database. Privacy scenarios also scan every table, including migration
and job tables, for values that must not be there (IP addresses, user
agents, user ids, raw URLs). A failing privacy scenario is a blocking
finding.

| Scenario | What it checks | Written |
|---|---|---|
| Z01 | Same events through each SDK give identical rollups and answers | Yes |
| Z02 | A request to `/processes/4711` is stored as `/processes/:id` | Yes |
| Z03 | Under `workforce`, no IP, user agent, user id or raw URL in any table | Yes |
| Z04 | An hourly question under `workforce` is refused | Yes |
| Z05 | A group below k is suppressed, and so is the next smallest | Yes |
| Z06 | The same visitor on two days counts as 2 visitor-days | Yes |
| Z07 | Day close deletes the salt and purges raw events as the profile says | Yes |
| Z08 | A crashed rollup job repeats with the same rows, no double counts | Yes |
| Z09 | A prop not on the allow-list is dropped at ingestion | Yes |
| Z10 | Under `workforce`, the collector drops beacons with a raw path, an id, an email or an unknown route and stores nothing of them | Yes |
| Z11 | Only HTML pages are views; with `views: 'none'` the beacon of a single-page app records them | Yes |
| Z12 | Configuration that weakens a profile stops start-up, naming the setting | Yes |
| Z13 | A missed day close runs on the next request, warns and shows in meta | Yes |
| Z14 | A beacon that carries a time is dropped; the collector dates views by its own clock | Yes |
| Z15 | An event with no person behind it is counted without the minimum of k; rows with people still follow k | Yes |
| Z16 | A custom profile sets its own k and rules, and no setting can go below it | Yes |

The format is documented in [`spec/scenarios/README.md`](../../spec/scenarios/README.md)
and defined by `scenario.schema.json`.

**What runs today.** The scenario files for Z01 to Z16 exist in
`spec/scenarios/`. The TypeScript harness (`ts/packages/zaehlwerk/src/scenarios/`)
runs every file once per listed profile on SQLite and, when
`ZW_TEST_PG_URL` is set, on PostgreSQL. Known failures are listed by
name in `scenarios.test.ts`; that list is empty. The gate for M1 is
Z01 to Z13 green in TypeScript; Z14 to Z16 came with 0.2.1 and 0.2.2
and pass too.

## Python and Go

[Decision 0010](../decisions/0010-sdk-ground-rules.md) sets the ground
rules for both ports. Most of this table is the plan; the scaffolds
below are what exists so far.

| | Python | Go |
|---|---|---|
| Directory | `python/` | `go/` |
| Package | `zaehlwerk` on PyPI | module `github.com/vxrz/zaehlwerk/go`, package `zaehlwerk`, tags `go/vX.Y.Z` |
| Minimum | Python 3.11 | Go 1.26 |
| Database (planned) | DB-API 2: `sqlite3`, psycopg 3 (extra `zaehlwerk[postgres]`) | `database/sql` with any driver |
| Runtime dependencies | None; psycopg only through the optional extra | None |
| Version | Its own number; now `0.1.0.dev0`, first release 0.1.0 | Its own number; now `0.1.0-dev`, first release 0.1.0 |

Both are to ship the same generated files: `profiles.json`, the
migrations and the dashboard bundle. [`scripts/sdk-assets.sh`](../../scripts/sdk-assets.sh)
builds them from `spec/` and `ts/packages/dashboard` and copies them
into `python/src/zaehlwerk/_assets/` and `go/internal/assets/files/`.
They are not committed. The Python wheel includes them; a Go release
will tag a commit that carries them (decision 0010). A port is complete
when it passes every scenario and every compliance case in
`spec/compliance/`; until then its runner names the scenarios still
pending.

**What is there today.** Each directory holds a scaffold: a version,
access to the generated files and a test that they are present. `make
check` builds the generated files and runs ruff, mypy and pytest for
`python/` and gofmt, `go vet` and `go test` for `go/` when `uv` and `go`
are installed; CI installs both. The minimum versions are declared
(`requires-python`, the `go` line in `go.mod`) but CI tests the newer
releases that `uv` and the Go toolchain line pick.

| SDK | Scenarios passing | Compliance cases passing |
|---|---|---|
| Python | None yet | None yet |
| Go | None yet | None yet |

## C#/.NET

The addendum to [decision 0010](../decisions/0010-sdk-ground-rules.md)
applies the same rules to .NET. [Using the C# SDK](dotnet.md) is the way
in; this section is the status.

| | C#/.NET |
|---|---|
| Directory | `dotnet/`, solution `Zaehlwerk.slnx` |
| Package | `Zaehlwerk` on NuGet; the ASP.NET Core adapter as `Zaehlwerk.AspNetCore`; tags `dotnet/vX.Y.Z` |
| Minimum | .NET 10 (`net10.0`), the only target framework |
| Database | ADO.NET `DbConnection` with any provider; tested with `Microsoft.Data.Sqlite` and Npgsql |
| Runtime dependencies | None |
| Version | Its own number; now `0.1.0-dev`, first release 0.1.0 |

`scripts/sdk-assets.sh` also copies the generated files into
`dotnet/src/Zaehlwerk/_assets/`, and the build embeds them in the
assembly, so the NuGet package carries them.

**What is there today.** The profiles (the shipped `profiles.json`,
custom profiles and the consistency rules of decision 0009), the
validation of the configuration with the TypeScript SDK's setting names
in its errors, `Compliance.DescribeConfiguration` and
`Compliance.RenderCompliance`. All 8 `spec/compliance` cases match byte
for byte, except `software`, and the annex matches the TypeScript
snapshots in English and German.

Since CS2 `ZaehlwerkService` records views and events (`RecordAsync`,
`TrackAsync`) over any ADO.NET `DbConnection`: the ingestion rules, the
daily visitor hash and salts with the closed-day rule, the migrations
from the embedded `schema/` and the table prefix. The rows are the same
as TypeScript's; the test project checks fixed hash, props, route, bot
and referrer-host values computed with the TypeScript SDK, on SQLite and
(with `ZW_TEST_PG_URL`) PostgreSQL.

Since CS3 the jobs run: rollup, day close (every grouping, module cells,
events without a person) and retention under leases in `meta`, through
`RunJobsAsync` and an hourly in-process scheduler, with the overdue check
that a request makes (`StatusAsync` reports the last closed day). The test
project replays one list of events and job runs, generated by the
TypeScript SDK, and compares every table after every run, on both
backends. A test of the leases, of a failing job and of the retention
markers adds to it.

Since CS4 `AskAsync` answers questions: the planner with TypeScript's
checks, order and messages, day cells, complementary and module-line
suppression, rows without a person, `hide`, hours and partial cells, and
the access log for every question, refusals included, before
`OnAccess`. The test project replays two fixtures generated by the
TypeScript SDK (the Python port's, and one whose filters are written out
of order) and compares every answer as JSON text, and the access log, on
both backends. `AskAsync` itself has no period cap: `maxPeriodDays`
belongs to the HTTP API.

Since CS5 `ZaehlwerkService.HandleAsync` is the framework-neutral HTTP
handler: a request (method, path as sent, query, headers, body stream) in,
status, headers and body out, with no ASP.NET dependency. It serves the
API (`meta`, `stats`, `access-log` as JSON or CSV, every endpoint behind
`Authorize` with `View`, `Audit` and `Admin`, `MaxPeriodDays` enforced), the
collector (`POST <basePath>/collect` with its origin check, media types,
body limit, route templates and rate limits) and the dashboard's files
from the assembly's embedded resources (page, bundle, theme, redirect, with
the same CSP, ETag and caching). The test project replays one fixture of
about 220 requests, written by the TypeScript SDK (a byte-identical copy of
the Python port's), and compares status, headers and body of every answer on
both backends.

Since CS6 `Zaehlwerk.AspNetCore` is the ASP.NET Core adapter, a second
package that depends on `Zaehlwerk` at least at the same version and on the shared
framework `Microsoft.AspNetCore.App` (a framework reference, no NuGet
package). `app.UseZaehlwerk(zw)` serves the base path through
`HandleAsync` and records every other request with the route template of
the matched endpoint; `Track` finds its request through `WithRequest`. The
adapter holds no behaviour (decision 0005). Tests run a real Kestrel server
on both backends. The release is `.github/workflows/release-dotnet.yml`, on
a `dotnet/v<version>` tag ([Releasing](../RELEASING.md#nuget-packages)).

All 29 scenario files pass on both backends, `Z10`, `Z11-views-none`,
`Z13` and `Z14` among them through the handler. The API and the
differences from TypeScript are in
[`dotnet/README.md`](../../dotnet/README.md).

`make check` restores in locked mode and runs
`dotnet format --verify-no-changes`, the build (warnings are errors), the
tests and `scripts/dotnet-pack.sh`, which builds both packages and checks
their contents, when `dotnet` is installed, with the SDK's and the test
platform's telemetry off. CI installs the SDK named in
`dotnet/global.json`.

## Adding an SDK

An SDK for another language needs, in order: the migrations from
`spec/schema/` run through that language's executors; ingestion with the
same hash layout; the query layer with the same suppression rules; a
scenario runner; then the framework adapter and dashboard. It is done
when every scenario passes. Design decisions are recorded in
[`docs/decisions/`](../decisions/).

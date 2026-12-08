# SDKs and conformance

## Which SDKs exist

| SDK | Status | Hooks into | Dashboard | Milestone |
|---|---|---|---|---|
| TypeScript | **Available**, the only SDK today: `zaehlwerk` on npm | One core with Fastify, Express, Hono, Next.js, React Router, Node and web adapters, and a cookieless page-view beacon | Web component under `basePath` | M1 |
| Python | **In progress** for v0.3: `python/` validates configuration, writes the compliance description and records views and events into SQLite and PostgreSQL, runs the jobs (rollup, day close, retention) and answers questions through `ask`, and serves the HTTP API, the collector and the dashboard through a framework-neutral handler (`handle`, with tiny WSGI and ASGI wrappers); adapters for FastAPI and Starlette, Django and Flask; release workflow, nothing published yet | ASGI middleware for FastAPI and Starlette, Django middleware and Flask hooks (available); NiceGUI, `track()` and a page hook for Streamlit (planned) | Native NiceGUI charts and a Streamlit component | M2 |
| Go | **In progress** for v0.3: `go/` holds a scaffold with no API yet | `net/http` middleware; chi, echo and gin adapters | Web component | M3 |
| Rust | Planned. No code yet | `tower` layer for Axum and Loco | Web component | M3 |

The planned order and the gate between milestones are in the spec,
"Milestones and open questions". Steward is the first user and the
acceptance case for TypeScript. For the TypeScript SDK see
[Using the TypeScript SDK](typescript.md), for Python
[Using the Python SDK](python.md). The Python and Go ports
follow [Python and Go](#python-and-go) below; issues #134 to #145 track
them. Rust is described only in the spec; `rust/` does not exist yet.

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
        py["Python (in progress)"]
        go["Go (planned)"]
        rs["Rust (planned)"]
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
rules for both ports. Most of this table is the plan; "What is there
today" below says what exists so far.

| | Python | Go |
|---|---|---|
| Directory | `python/` | `go/` |
| Package | `zaehlwerk` on PyPI (not yet published), tags `python/vX.Y.Z` | module `github.com/vxrz/zaehlwerk/go`, package `zaehlwerk`, tags `go/vX.Y.Z` |
| Minimum | Python 3.11 | Go 1.26 |
| Database | DB-API 2: `sqlite3`, psycopg 3 (extra `zaehlwerk[postgres]`) | `database/sql` with any driver |
| Runtime dependencies | None; psycopg only through the optional extra | None |
| Version | Its own number; now `0.1.0.dev0`, first release 0.1.0 | Its own number; now `0.1.0-dev`, first release 0.1.0 |

Both are to ship the same generated files: `profiles.json`, the
migrations and the dashboard bundle. [`scripts/sdk-assets.sh`](../../scripts/sdk-assets.sh)
builds them from `spec/` and `ts/packages/dashboard` and copies them
into `python/src/zaehlwerk/_assets/` and `go/internal/assets/files/`.
They are not committed. The Python wheel includes them; a Go release
will tag a commit that carries them (decision 0010). A port is complete
when it passes every scenario and every compliance case in
`spec/compliance/`.

**What is there today.** Go holds a scaffold: a version, access to the
generated files and a test that they are present. Python also has
profiles, configuration validation, the compliance description,
ingestion (views, `track()`, the visitor hash and daily salts) and the
store with the migrator for `sqlite3` and psycopg 3, and the jobs:
rollup, day close and retention, each under a lease, with `run_jobs()`, a
background thread as the in-process scheduler and the overdue check on
`record`, `track` and `ask`, and the query layer: `ask` with day-cell
suppression and the access log, and the HTTP handler: `meta`, `stats`,
`access-log` (JSON and CSV), the collector with its validation and rate
limits and the bundled dashboard, behind `authorize` and as a plain
function with WSGI and ASGI wrappers (see
[`python/README.md`](../../python/README.md)), and the adapters for
FastAPI and Starlette, Django and Flask, each tested through its framework's
test client. `make check` builds the generated files and runs ruff,
mypy and pytest for `python/` and gofmt, `go vet` and `go test` for `go/`
when `uv` and `go` are installed; CI installs both. The
minimum versions are declared (`requires-python`, the `go` line in `go.mod`) but
CI tests the newer releases that `uv` and the Go toolchain line pick.
`make check` also builds the Python sdist and wheel and checks their
contents; a tag `python/vX.Y.Z` publishes to PyPI by trusted publishing
([Releasing](../RELEASING.md#python-package)), and no version has been
published yet.

| SDK | Scenarios passing | Compliance cases passing |
|---|---|---|
| Python | All of them on SQLite and PostgreSQL | All 7, byte for byte; the annex in English and German matches the TypeScript text |
| Go | None yet | None yet |

## Adding an SDK

An SDK for another language needs, in order: the migrations from
`spec/schema/` run through that language's executors; ingestion with the
same hash layout; the query layer with the same suppression rules; a
scenario runner; then the framework adapter and dashboard. It is done
when every scenario passes. Design decisions are recorded in
[`docs/decisions/`](../decisions/).

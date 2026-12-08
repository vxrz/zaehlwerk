# SDKs and conformance

## Which SDKs exist

| SDK | Status | Hooks into | Dashboard | Milestone |
|---|---|---|---|---|
| TypeScript | **Available**, the only SDK today: `zaehlwerk` on npm | One core with Fastify, Express, Hono, Next.js, React Router, Node and web adapters, and a cookieless page-view beacon | Web component under `basePath` | M1 |
| Python | Planned. No code yet | ASGI middleware for NiceGUI and FastAPI; `track()` and a page hook for Streamlit | Native NiceGUI charts and a Streamlit component | M2 |
| Go | Planned. No code yet | `net/http` middleware; chi, echo and gin adapters | Web component | M3 |
| Rust | Planned. No code yet | `tower` layer for Axum and Loco | Web component | M3 |

The planned order and the gate between milestones are in the spec,
"Milestones and open questions". Steward is the first user and the
acceptance case for TypeScript. For the TypeScript SDK see
[Using the TypeScript SDK](typescript.md). Python, Go and Rust are
described only in the spec and in [AGENTS.md](../../AGENTS.md); their
directories (`python/`, `go/`, `rust/`) do not exist yet.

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
| Z03 | Under `internal-betrvg`, no IP, user agent, user id or raw URL in any table | Yes |
| Z04 | An hourly question under `internal-betrvg` is refused | Yes |
| Z05 | A group below k is suppressed, and so is the next smallest | Yes |
| Z06 | The same visitor on two days counts as 2 visitor-days | Yes |
| Z07 | Day close deletes the salt and purges raw events as the profile says | Yes |
| Z08 | A crashed rollup job repeats with the same rows, no double counts | Yes |
| Z09 | A prop not on the allow-list is dropped at ingestion | Yes |
| Z10 | Under `internal-betrvg`, the collector drops beacons with a raw path, an id, an email or an unknown route and stores nothing of them | Yes |
| Z11 | Only HTML pages are views; with `views: 'none'` the beacon of a single-page app records them | Yes |
| Z12 | Configuration that weakens a profile stops start-up, naming the setting | Yes |
| Z13 | A missed day close runs on the next request, warns and shows in meta | Yes |
| Z31 | An event with no person, and a beacon, dated on a closed day are not recorded | Yes |

The format is documented in [`spec/scenarios/README.md`](../../spec/scenarios/README.md)
and defined by `scenario.schema.json`.

**What runs today.** The scenario files for Z01 to Z13 exist in
`spec/scenarios/`. The TypeScript harness (`ts/packages/zaehlwerk/src/scenarios/`)
runs every file once per listed profile on SQLite and, when
`ZW_TEST_PG_URL` is set, on PostgreSQL. Known failures are listed by
name in `scenarios.test.ts`; that list is empty. The gate for M1 is
Z01 to Z13 green in TypeScript.

## Adding an SDK

An SDK for another language needs, in order: the migrations from
`spec/schema/` run through that language's executors; ingestion with the
same hash layout; the query layer with the same suppression rules; a
scenario runner; then the framework adapter and dashboard. It is done
when every scenario passes. Design decisions are recorded in
[`docs/decisions/`](../decisions/).

# SDKs and conformance

## Which SDKs exist

| SDK | Status | Hooks into (planned) | Dashboard (planned) | Milestone |
|---|---|---|---|---|
| TypeScript | **In progress**, the only SDK today. Ingestion, storage and query layer exist; plugin, jobs and dashboard do not | Fastify plugin; Express and Hono adapters later | Web component at a mounted path | M1 |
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
flowchart TB
    spec["spec/SPEC.md<br/>behaviour: what is stored, what is answered"]
    prof["spec/profiles.yaml<br/>privacy rules as data"]
    sc["spec/scenarios/<br/>conformance scenarios"]
    schema["spec/schema/<br/>SQL migrations per dialect"]
    spec --> prof
    spec --> sc
    spec --> schema
    prof --> ts["TypeScript SDK"]
    prof --> py["Python SDK (planned)"]
    prof --> go["Go SDK (planned)"]
    prof --> rs["Rust SDK (planned)"]
    schema --> ts
    schema --> py
    schema --> go
    schema --> rs
    sc -.->|"must pass"| ts
    sc -.->|"must pass"| py
    sc -.->|"must pass"| go
    sc -.->|"must pass"| rs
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

| Id | What it checks | Written |
|---|---|---|
| Z01 | Same events through each SDK give identical rollups and answers | No |
| Z02 | A request to `/processes/4711` is stored as `/processes/:id` | Yes |
| Z03 | Under `internal-betrvg`, no IP, user agent, user id or raw URL in any table | Yes |
| Z04 | An hourly question under `internal-betrvg` is refused | No |
| Z05 | A group below k is suppressed, and so is the next smallest | Yes |
| Z06 | The same visitor on two days counts as 2 visitor-days | No |
| Z07 | Day close deletes the salt and purges raw events as the profile says | No |
| Z08 | A crashed rollup job repeats with the same rows, no double counts | No |
| Z09 | A prop not on the allow-list is dropped at ingestion | No |

The format is documented in [`spec/scenarios/README.md`](../../spec/scenarios/README.md)
and defined by `scenario.schema.json`.

**What runs today.** Three scenario files exist (Z02, Z03, Z05). The
harness that runs scenario files against an SDK is part of Z09 and is not
built; the TypeScript tests currently cover the same behaviour with unit
tests (for example the Z05 case in `ts/packages/zaehlwerk/src/query/`).
Until the harness exists, "passes the scenarios" is not yet an
automated check. The gate for M1 is Z01 to Z09 green in TypeScript.

## Adding an SDK

An SDK for another language needs, in order: the migrations from
`spec/schema/` run through that language's executors; ingestion with the
same hash layout; the query layer with the same suppression rules; a
scenario runner; then the framework adapter and dashboard. It is done
when every scenario passes. Design decisions are recorded in
[`docs/decisions/`](../decisions/).

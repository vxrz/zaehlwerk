# Zählwerk

Privacy-first usage analytics as a library. Events stay in your
application's own database, a privacy profile decides what is collected
and what can be seen, including a profile designed for works-council
agreements in Germany, and administrators will get a built-in dashboard
(planned). What exists today is listed under [Status](#status).

- **Embedded.** Events go into the host application's SQLite or
  PostgreSQL database. No separate service.
- **Server-side.** Events are recorded on the server by route template,
  not URL: today through the `ingest` function, later through framework
  adapters (planned). Single-page apps can add a cookieless beacon
  (planned). No cookies, nothing stored on the user's device.
- **Privacy by profile.** `public-site`, `product` and `internal-betrvg`
  are data (`spec/profiles.yaml`), enforced in ingestion and in one query
  layer that every consumer goes through.
- **Same numbers everywhere.** One spec and shared conformance scenarios
  keep every SDK's behaviour alike. TypeScript comes first (Steward is
  the acceptance case), then Python, Go and Rust.

## Status

Specification v0; implementation in milestone M1 (TypeScript). **The
pieces are not yet connected end to end: nothing rolls events up yet, so
a dashboard has nothing to show.** The table says what runs today.

| Component | Status | Where |
|---|---|---|
| Spec, three profiles as data | Done | `spec/SPEC.md`, `spec/profiles.yaml` |
| Conformance scenarios | Scenario files for Z02, Z03, Z05 to Z08; no runner yet (task Z09) | `spec/scenarios/` |
| Ingestion (route template, allow-listed props, daily visitor hash, truncated time) | Done (Z03) | `ts/packages/zaehlwerk/src/ingest/` |
| Storage (migrations, event inserts, day salts) on SQLite and PostgreSQL | Done (Z04) | `ts/packages/zaehlwerk/src/store/` |
| Query layer (profile rules, k-anonymity, access log) | Done (Z05) | `ts/packages/zaehlwerk/src/query/` |
| Jobs: rollup, day close, retention | Available as functions and as a job runner with a timer, leases and overdue catch-up (Z06, #27, Z13, #28); created by `createZaehlwerk`; in-process, Laufzettel optional | `ts/packages/zaehlwerk/src/jobs/` |
| `createZaehlwerk()`: validated configuration, `record()`, `track()`, `ask()` | Available (#29) | `ts/packages/zaehlwerk/src/core/` |
| HTTP API, framework adapters, page-view beacon | HTTP API, page-view beacon, `zaehlwerk/fastify`, `zaehlwerk/react-router`, `zaehlwerk/node`, `zaehlwerk/web`, `zaehlwerk/express`, `zaehlwerk/hono` and `zaehlwerk/next` exist | `src/fastify/`, `src/react-router/`, `src/node/`, `src/web/`, `src/express/`, `src/hono/`, `src/next/` |
| Dashboard web component | In progress (Z08): build, tests, API client and the page frame exist, screens are planned | `ts/packages/dashboard/` |
| MCP server, compliance documents | Planned, after M1 | `spec/SPEC.md` |

| SDK | Status |
|---|---|
| TypeScript | In progress, the only SDK today (M1) |
| Python | Planned (M2) |
| Go | Planned (M3) |
| Rust | Planned (M3) |

The Z numbers in this table are milestone tasks. Conformance scenarios
are numbered separately (scenario Z05 is the k-anonymity case, task Z05
the query layer). Details and the task list: [docs/plan/m1.md](docs/plan/m1.md).

## How the data flows

Solid boxes exist in code today. Dashed boxes are planned.

```mermaid
flowchart LR
    req["HTTP request, beacon<br/>or track call"] --> hook["Framework adapter<br/>or collector<br/>(Fastify, React Router, Next.js, node, web, Express and Hono)"]
    hook -.-> ing["Ingestion<br/>route template, allow-listed props,<br/>daily visitor hash"]
    req --> ing
    ing -->|"store.insertEvent"| ev[("zw_events")]
    ev --> jobs["Hourly rollup, day close,<br/>retention"]
    jobs -.-> ro[("zw_rollup_hour<br/>zw_rollup_day")]
    ro --> q["Query layer<br/>profile rules, k-anonymity,<br/>access log"]
    q --> api["HTTP API and dashboard<br/>(planned, Z07, Z08)"]
    q --> mcp["MCP server<br/>(planned, after M1)"]
    q --> lib["Your code:<br/>createQuery(...).ask()"]
    style hook stroke-dasharray: 5 5
    style jobs stroke-dasharray: 5 5
    style api stroke-dasharray: 5 5
    style mcp stroke-dasharray: 5 5
```

IP address, user agent, user id and raw path are read once inside
ingestion and never stored. A consumer that asks through the query layer
cannot see more than the profile allows. The store's raw read methods and
the tables themselves are not limited, so the dashboard, API and MCP
server are built on the query layer, and host code should be too.

**Privacy guarantees that depend on the jobs running.** The job runner
runs `dayClose()` after midnight UTC and when a request finds it overdue
(with `jobs: 'manual'` the host calls `runJobs()` at least daily);
until day close has run, raw events with their daily visitor
hashes and the daily salts stay in the database. While they are there, a
person with database access can follow one visitor's events within a day
and, knowing a user id or IP address and user agent, recompute their
hashes. See [Known limits](docs/guide/how-it-works.md#known-limits).

## Documentation

- [Guide index](docs/guide/README.md)
  - [How it works](docs/guide/how-it-works.md): ingestion, visitor hash,
    profiles, storage, rollups, k-anonymity, access log, known limits
  - [Using the TypeScript SDK](docs/guide/typescript.md): what you can
    call today, and what is planned
  - [SDKs and conformance](docs/guide/sdks.md)
- [Specification](spec/SPEC.md) (source of truth) and
  [profiles](spec/profiles.yaml)
- [Architecture](docs/ARCHITECTURE.md), [decisions](docs/decisions/),
  [M1 plan](docs/plan/m1.md)
- [Local setup](docs/SETUP-LOCAL.md), [cloud setup](docs/SETUP-CLOUD.md)

Licensed under the Apache License 2.0.

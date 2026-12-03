# Zählwerk

Privacy-first usage analytics as a library. Events stay in your
application's own database, administrators get a built-in dashboard, and
a privacy profile decides what is collected and what can be seen,
including a profile designed for works-council agreements in Germany.

- **Embedded.** Events go into the host application's SQLite or
  PostgreSQL database. No separate service.
- **Server-side.** The middleware sees the route template, not the URL.
  No cookies, no browser script, nothing stored on the user's device.
- **Privacy by profile.** `public-site`, `product` and `internal-betrvg`
  are data (`spec/profiles.yaml`), enforced in ingestion and in one query
  layer that every reader goes through.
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
| Conformance scenarios | 3 of 9 written (Z02, Z03, Z05); no runner yet (Z09) | `spec/scenarios/` |
| Ingestion (route template, allow-listed props, daily visitor hash, truncated time) | Done (Z03) | `ts/packages/zaehlwerk/src/ingest/` |
| Storage (migrations, event inserts, day salts) on SQLite and PostgreSQL | Done (Z04) | `ts/packages/zaehlwerk/src/store/` |
| Query layer (profile rules, k-anonymity, access log) | In review (Z05, PR #16) | `ts/packages/zaehlwerk/src/query/` |
| Jobs: rollup, day close, retention | Planned (Z06, needs Laufzettel L06) | `src/jobs/` (does not exist yet) |
| Fastify plugin and HTTP API | Planned (Z07); `zaehlwerk/fastify` is an empty stub | `src/fastify/` |
| Dashboard web component | Planned (Z08); package is an empty stub | `ts/packages/dashboard/` |
| MCP server, compliance documents, browser script | Planned, after M1 | `spec/SPEC.md` |

| SDK | Status |
|---|---|
| TypeScript | In progress, the only SDK today (M1) |
| Python | Planned (M2) |
| Go | Planned (M3) |
| Rust | Planned (M3) |

Details and the task list: [docs/plan/m1.md](docs/plan/m1.md).

## How the data flows

Solid boxes exist in code today. Dashed boxes are planned.

```mermaid
flowchart LR
    req["HTTP request<br/>or track call"] --> hook["Fastify hook<br/>(planned, Z07)"]
    hook -.-> ing["Ingestion<br/>route template, allow-listed props,<br/>daily visitor hash"]
    req --> ing
    ing --> ev[("zw_events")]
    ev --> jobs["Rollup, day close, retention<br/>(planned, Z06)"]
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
ingestion and never stored. Every reader asks the query layer, so no
consumer can see more than the profile allows.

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

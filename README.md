# Zählwerk

Privacy-first usage analytics as a library. Events stay in your
application's own database, a privacy profile decides what is collected
and what can be seen, including a profile designed for works-council
agreements in Germany, and administrators get a built-in dashboard.

- **Embedded.** Events go into the host application's SQLite or
  PostgreSQL database. No separate service, nothing sent elsewhere.
- **Server-side.** Framework adapters record page views on the server
  by route template, not URL. Single-page apps can add a cookieless
  beacon. No cookies, nothing stored on the user's device.
- **Privacy by profile.** `public-site`, `product` and `workforce`
  (earlier name `internal-betrvg`, still accepted) are data
  (`spec/profiles.yaml`), enforced in ingestion and in one query layer
  that every consumer goes through.
- **Same numbers everywhere.** One spec and shared conformance scenarios
  keep every SDK's behaviour alike. TypeScript comes first (Steward is
  the acceptance case), then Python, Go and Rust.

## Install

```sh
npm install zaehlwerk
```

Node.js 24 or newer. Start with the
[TypeScript guide](docs/guide/typescript.md); the package's
[README](ts/packages/zaehlwerk/README.md) has a short example. The API
can still change between minor versions until 1.0.

## Status

Specification v0; the TypeScript SDK is complete for milestone M1 and
released as `0.x`.

| Component                                                                          | Status                                                                                                             | Where                                                                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Spec, three profiles as data                                                       | Done                                                                                                               | `spec/SPEC.md`, `spec/profiles.yaml`                                                                   |
| Conformance scenarios Z01 to Z13                                                   | Done; the TypeScript runner runs them on SQLite and PostgreSQL                                                     | `spec/scenarios/`, `src/scenarios/`                                                                    |
| Ingestion (route template, allow-listed props, daily visitor hash, truncated time) | Done                                                                                                               | `ts/packages/zaehlwerk/src/ingest/`                                                                    |
| Storage (migrations, event inserts, day salts) on SQLite and PostgreSQL            | Done                                                                                                               | `ts/packages/zaehlwerk/src/store/`                                                                     |
| Query layer (profile rules, k-anonymity, module grouping, access log)              | Done                                                                                                               | `ts/packages/zaehlwerk/src/query/`                                                                     |
| Jobs: rollup, day close, retention                                                 | Done: an in-process runner with a timer, leases and overdue catch-up; or `jobs: 'manual'`, or Laufzettel workflows | `ts/packages/zaehlwerk/src/jobs/`                                                                      |
| `createZaehlwerk()`: validated configuration, `record()`, `track()`, `ask()`       | Done                                                                                                               | `ts/packages/zaehlwerk/src/core/`                                                                      |
| HTTP API, collector and page-view beacon                                           | Done                                                                                                               | `src/core/`, `src/browser/`                                                                            |
| Framework adapters                                                                 | Fastify, Express, Hono, Next.js, React Router, plain Node.js and web-standard handlers                             | `src/fastify/`, `src/express/`, `src/hono/`, `src/next/`, `src/react-router/`, `src/node/`, `src/web/` |
| Dashboard web component                                                            | Done: overview, pages, events, sources, devices, countries, unused and access log, served at `<basePath>/`         | `ts/packages/dashboard/`                                                                               |
| Compliance description and works-agreement annex (English, German)                 | Done                                                                                                               | `ts/packages/zaehlwerk/src/compliance/`                                                                |
| MCP server, other compliance documents                                             | Planned, after M1                                                                                                  | `spec/SPEC.md`                                                                                         |

| SDK        | Status                         |
| ---------- | ------------------------------ |
| TypeScript | Available (`zaehlwerk` on npm) |
| Python     | Planned (M2)                   |
| Go         | Planned (M3)                   |
| Rust       | Planned (M3)                   |

Details and the task list: [docs/plan/m1.md](docs/plan/m1.md).

## How the data flows

Solid boxes exist in code today. Dashed boxes are planned.

```mermaid
flowchart LR
    req["HTTP request, beacon<br/>or track call"] --> hook["Framework adapter<br/>or collector"]
    hook --> ing["Ingestion<br/>route template, allow-listed props,<br/>daily visitor hash"]
    ing -->|"store.insertEvent"| ev[("zw_events")]
    ev --> jobs["Hourly rollup, day close,<br/>retention"]
    jobs --> ro[("zw_rollup_hour<br/>zw_rollup_day")]
    ro --> q["Query layer<br/>profile rules, k-anonymity,<br/>access log"]
    q --> api["HTTP API and dashboard"]
    q --> mcp["MCP server<br/>(planned, after M1)"]
    q --> lib["Your code:<br/>zw.ask()"]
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
  - [Using the TypeScript SDK](docs/guide/typescript.md)
  - [SDKs and conformance](docs/guide/sdks.md)
- [Specification](spec/SPEC.md) (source of truth) and
  [profiles](spec/profiles.yaml)
- [Architecture](docs/ARCHITECTURE.md), [decisions](docs/decisions/),
  [M1 plan](docs/plan/m1.md)
- [Contributing](CONTRIBUTING.md), [security](SECURITY.md),
  [releasing](docs/RELEASING.md),
  [local setup](docs/SETUP-LOCAL.md), [cloud setup](docs/SETUP-CLOUD.md)

Licensed under the Apache License 2.0.

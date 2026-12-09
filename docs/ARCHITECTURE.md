# Architecture

Keep this file short and current. It is read at the start of most tasks.
Behaviour is defined in `spec/SPEC.md`; this file says where it lives.

## Overview
A library that records server-side usage events into the host's
database, rolls them up into hourly and daily aggregates, and answers
questions through one query layer that enforces the active privacy
profile. A web component dashboard, an HTTP API and later an MCP server
all read through that layer.

## Components
| Component | Path | Responsibility |
|---|---|---|
| Spec | `spec/SPEC.md`, `spec/profiles.yaml` | Behaviour and privacy rules |
| Scenarios | `spec/scenarios/` | Conformance cases Z01-Z13 |
| Schema | `spec/schema/` | Migrations per dialect |
| Ingestion | `ts/packages/zaehlwerk/src/ingest/` | Normalise, hash, filter, truncate |
| Store | `ts/packages/zaehlwerk/src/store/` | Executor interface and built-in drivers, migrator, event inserts, daily salt |
| Query layer | `ts/packages/zaehlwerk/src/query/` | Profile enforcement, k-anonymity, access log |
| Jobs | `ts/packages/zaehlwerk/src/jobs/` | Rollup, day close, retention as idempotent functions; in-process scheduler |
| Core | `ts/packages/zaehlwerk/src/` (`createZaehlwerk`) | Configuration, `track()`, web-standard handler for API, collector and dashboard |
| Adapters | `zaehlwerk/fastify`, `/express`, `/hono`, `/next`, `/node`, `/web`, `/browser`, `/laufzettel` | Thin: request mapping, route template, authorization |
| Dashboard | `ts/packages/dashboard/` | `<zaehlwerk-dashboard>` web component |

Decisions 0004 and 0005 explain why the core has its own executors,
migrator and job runner, and why adapters hold no behaviour.

## Data flow
Request through a framework adapter, a browser beacon to the collector,
or `track()` → ingestion (route template, allow-listed props, daily
visitor hash, truncated time) →
`zw_events` → hourly and daily rollup jobs → `zw_rollup_*` → query layer
(profile rules, k-anonymity, access log) → API, dashboard, MCP.

How the spec files reach the package (TypeScript): `spec/` stays the single
source. `ts/packages/zaehlwerk/scripts/generate.js` turns `spec/profiles.yaml`,
every `spec/schema/<dialect>/*.sql` (found by listing the directories) and the
built dashboard script into modules under `src/generated/`. They are build
output, ignored by git, and compiled into `dist/` with the rest. At run time
the package reads none of its own files, so a host can bundle it into one
file. The dashboard script is its own module, imported only when it is first
served.

## Boundaries
- Nothing reads `zw_*` tables except the query layer and the jobs.
- IP address and user agent never leave the ingestion function.
- No required runtime dependencies or services (decision 0004). The store uses Zählwerk's own executors and migrator (`src/db/`). Laufzettel stays available as an optional integration.
- Adapters hold no behaviour; every privacy rule lives in the core (decision 0005).

## Known issues
- Distinct visitors are exact per day only (by design: daily salt).

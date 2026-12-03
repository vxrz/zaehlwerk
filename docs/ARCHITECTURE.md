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
| Scenarios | `spec/scenarios/` | Conformance cases Z01-Z09 |
| Schema | `spec/schema/` | Migrations per dialect |
| Ingestion | `ts/packages/zaehlwerk/src/ingest/` | Normalise, hash, filter, truncate |
| Store | `ts/packages/zaehlwerk/src/store/` | Migrations, event inserts, daily salt, over Laufzettel's executors |
| Query layer | `ts/packages/zaehlwerk/src/query/` | Profile enforcement, k-anonymity, access log |
| Jobs | `ts/packages/zaehlwerk/src/jobs/` | Rollup, day close, retention as Laufzettel workflows |
| Fastify plugin | `ts/packages/zaehlwerk/src/fastify/` (export `zaehlwerk/fastify`) | Hook, `track()`, HTTP API, dashboard mount |
| Dashboard | `ts/packages/dashboard/` | `<zaehlwerk-dashboard>` web component |

## Data flow
Request → Fastify `onResponse` hook (or `track()`) → ingestion (route
template, allow-listed props, daily visitor hash, truncated time) →
`zw_events` → hourly and daily rollup jobs → `zw_rollup_*` → query layer
(profile rules, k-anonymity, access log) → API, dashboard, MCP.

## Boundaries
- Nothing reads `zw_*` tables except the query layer and the jobs.
- IP address and user agent never leave the ingestion function.
- Depends on Laufzettel for jobs and executors (`laufzettel/store`, linked from a sibling checkout until it is published, see decision 0003); no other runtime services.

## Known issues
- Distinct visitors are exact per day only (by design: daily salt).

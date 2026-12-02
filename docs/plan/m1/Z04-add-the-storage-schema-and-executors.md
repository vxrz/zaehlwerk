tier: mid
title: [Z04] Add the storage schema and executors

## Goal
Tables `zw_events`, `zw_salt`, `zw_rollup_hour`, `zw_rollup_day`, `zw_access_log` for SQLite and Postgres.

## Acceptance criteria
- [ ] Migrations in `spec/schema/{sqlite,postgres}/` with a table prefix placeholder
- [ ] Uses Laufzettel's store executors (sync and async), imported from `laufzettel/store`; extracting a shared `@werk/sql` package comes later
- [ ] Tests on SQLite in memory; Postgres when `ZW_TEST_PG_URL` is set

## Out of scope
Rollup logic.

## Depends on
Z02 (plan ids in `docs/plan/m1.md`)

## Spec
`spec/SPEC.md`

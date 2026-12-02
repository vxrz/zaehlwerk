tier: mid
title: [Z06] Run rollups, day close and retention as Laufzettel workflows

## Goal
The three jobs from the spec section "Storage, rollups and retention".

## Acceptance criteria
- [ ] `zw.rollup` per closed hour with upserts keyed by bucket; `zw.day-close` with distinct visitors, salt deletion and raw purge; `zw.retention`
- [ ] All steps policy `retry` and idempotent: repeating a job changes nothing (scenario Z08)
- [ ] A no-Laufzettel fallback for tests: jobs callable directly

## Out of scope
New Laufzettel features; report gaps as a Laufzettel task.

## Depends on
Z04, Laufzettel L08 (plan ids in `docs/plan/m1.md`)

## Spec
`spec/SPEC.md`

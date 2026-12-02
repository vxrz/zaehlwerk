tier: frontier
title: [Z01] Define profiles as data and the scenario format for Zählwerk

## Goal
Make the spec's privacy profiles and scenarios machine-readable so every SDK enforces and tests the same rules.

## Acceptance criteria
- [ ] `spec/profiles.yaml` encodes the three profiles from the spec table (identity, referrer, country, resolution, raw retention, k, access log)
- [ ] `spec/scenarios/README.md` and `scenario.schema.json`: fixed input events + clock, expected stored rows, expected query answers, forbidden values to scan for
- [ ] Z02, Z03 and Z05 written as scenario files
- [ ] Open question "k floor" in the spec decided or explicitly deferred

## Out of scope
SDK code.

## Depends on
none (plan ids in `docs/plan/m1.md`)

## Spec
`spec/SPEC.md`

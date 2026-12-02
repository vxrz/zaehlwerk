tier: frontier
title: [Z05] Build the query layer with profile enforcement and k-anonymity

## Goal
One query function that every consumer uses, applying the spec section "Query layer and API".

## Acceptance criteria
- [ ] Questions: metrics, up to two dimensions, filters, period, granularity
- [ ] Refuses what the profile forbids with `not_allowed_by_profile`; never widens silently
- [ ] k-anonymity with complementary suppression; answers list suppressed cells and the profile
- [ ] Every question goes to `zw_access_log` and the host `onAccess` hook (shape, not answer)

## Out of scope
HTTP routes and dashboard.

## Depends on
Z01, Z04 (plan ids in `docs/plan/m1.md`)

## Spec
`spec/SPEC.md`

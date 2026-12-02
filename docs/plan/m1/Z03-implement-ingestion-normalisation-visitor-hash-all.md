tier: mid
title: [Z03] Implement ingestion: normalisation, visitor hash, allow-lists

## Goal
The spec section "Event model" in TypeScript.

## Acceptance criteria
- [ ] Route templates only, never raw URLs; props filtered by allow-list; device classified into desktop/mobile/tablet
- [ ] Daily salt (random, per UTC day) and `visitor = sha256(salt ‖ app ‖ identity)` truncated to 16 bytes; identity per profile; nothing stored under `internal-betrvg`
- [ ] Timestamps truncated to the profile's resolution before storage
- [ ] Unit tests per profile; IP and user agent never leave the ingestion function

## Out of scope
Storage and queries.

## Depends on
Z01, Z02 (plan ids in `docs/plan/m1.md`)

## Spec
`spec/SPEC.md`

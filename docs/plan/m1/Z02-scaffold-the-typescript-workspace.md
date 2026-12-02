tier: bulk
title: [Z02] Scaffold the TypeScript workspace

## Goal
Create `ts/` as an npm workspace with packages `zaehlwerk` (core + query layer), `zaehlwerk-fastify` (or the `zaehlwerk/fastify` export, decide in the PR) and `dashboard/`.

## Acceptance criteria
- [ ] Node 24+, ESM, strict TypeScript, vitest, ESLint, Prettier
- [ ] `make check` runs lint, typecheck and tests and passes on stubs
- [ ] GitHub Actions `check.yml` sets up Node 24

## Out of scope
Library code.

## Depends on
none (plan ids in `docs/plan/m1.md`)

## Spec
`spec/SPEC.md`

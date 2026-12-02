tier: mid
title: [Z07] Write the Fastify plugin and HTTP API

## Goal
The TypeScript integration from the spec section "SDK integration".

## Acceptance criteria
- [ ] `onResponse` hook records `view` with the Fastify route template; `app.zw.track()` decorator
- [ ] `GET /zw/api/v1/meta`, `/stats`, `/access-log` behind `authorize(req, action)`
- [ ] Options exactly as in the spec example (profile, store, jobs, props, authorize, onAccess, dashboard)
- [ ] Integration tests with `fastify.inject`

## Out of scope
Express and Hono adapters.

## Depends on
Z03, Z05 (plan ids in `docs/plan/m1.md`)

## Spec
`spec/SPEC.md`

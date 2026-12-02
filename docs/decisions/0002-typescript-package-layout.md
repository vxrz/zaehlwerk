# 2. TypeScript package layout

- Date: 2026-12-02
- Issue: #2

## Context
Z02 asks whether the Fastify plugin is its own package
(`zaehlwerk-fastify`) or an export of the core package
(`zaehlwerk/fastify`). The spec's example imports `zaehlwerk/fastify`,
and Express and Hono adapters are planned.

## Decision
- `ts/` is an npm workspace with two packages: `packages/zaehlwerk`
  (core, query layer, framework adapters) and `packages/dashboard`
  (the web component, built into one bundle).
- Framework adapters are subpath exports of `zaehlwerk`:
  `zaehlwerk/fastify` now, `zaehlwerk/express` and `zaehlwerk/hono`
  later. Each framework is an optional peer dependency, so a host
  installs only the one it uses.

## Alternatives considered
- One package per adapter: more packages to version and publish, and
  the import would differ from the spec's example.

## Consequences
One version number for core and adapters, so they cannot drift apart.
An adapter must import its framework only inside its own subpath, so
that importing `zaehlwerk` alone never loads Fastify.

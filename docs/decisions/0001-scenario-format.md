# 1. Conformance scenario format

- Date: 2026-12-02
- Issue: #1

## Context
Every SDK must produce the same stored rows and answers (spec scenario
Z01), so the conformance cases have to be data that four languages can
read, and they must not depend on random salts or framework details.

## Decision
- Scenarios are YAML files in `spec/scenarios/`, limited to what JSON
  can express and validated by `scenario.schema.json`. Times, dates,
  paths and routes are always quoted.
- A scenario is an ordered list of steps (`view`, `track`, `run`,
  `query`, `expect`, `scan`) on a fixed clock, run once per listed
  profile on an empty database.
- Routes are given in canonical `:name` form; each SDK maps its
  framework's syntax to it.
- Visitor hashes are compared through placeholders (`~v1`), not exact
  values, so salts stay random and SDKs need no test-only salt hook.
- Tables are compared only on the columns a scenario lists, so the
  schema (Z04) can add columns without breaking scenarios.
- Privacy scans cover every table in the database, not only `zw_*`.

## Alternatives considered
- JSON files: parsable without a dependency everywhere, but no comments,
  and the reasons behind expected numbers belong next to them.
- Exact hash values with a fixed salt: would pin the hash byte layout
  across SDKs, but needs a salt injection path that must never exist in
  production code.
- One file per scenario and profile everywhere: repeats identical cases
  three times; files are split per profile only when results differ.

## Consequences
Each SDK needs a YAML parser in its test harness (it needs one for
`profiles.yaml` anyway). Runners must implement placeholder matching and
the full-database scan. Cross-SDK equality of hash bytes is not tested
here; if it becomes a requirement, Z03 adds a separate test vector.

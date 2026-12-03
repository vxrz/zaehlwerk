# 3. Storage schema and the Laufzettel dependency

- Date: 2026-12-02
- Issue: #4
- Superseded in part by [0004](0004-laufzettel-optional.md): Laufzettel becomes optional. The schema conventions here still hold.
- #26 removed the dependency: the store uses Zählwerk's own executors and migrator, and `LAUFZETTEL_TOKEN` and the sibling checkout are no longer needed.

## Context
Z04 must store events through Laufzettel's executors
(`laufzettel/store`). Laufzettel is a private repository, is not
published to a registry, and its npm package lives in `ts/`, which npm
cannot install from git. Separately, the query layer (Z05) needs exact
distinct visitors per breakdown cell for k-anonymity, and distinct
counts cannot be summed from finer cells.

## Decision
- `zaehlwerk` depends on `laufzettel` through a `file:` link to a
  Laufzettel checkout next to this repository (`../laufzettel/ts` from
  the repository root). `make check` builds that checkout first. CI
  checks out `vxrz/laufzettel` with a read-only token in the secret
  `LAUFZETTEL_TOKEN`. This holds until Laufzettel is published or the
  shared `@werk/sql` package exists; then only the dependency line
  changes.
- Zählwerk's migrations follow Laufzettel's conventions
  (`spec/schema/README.md` there): `{{prefix}}` placeholder, default
  prefix `zw_`, idempotent files, each recording itself in its own
  `{{prefix}}meta` table. Hosts must give Zählwerk and Laufzettel
  different prefixes.
- Rollup dimensions are `NOT NULL DEFAULT ''`: an empty string means
  "none", so the dimensions can form the primary key used for upserts.
  Allow-listed props are one dimension column holding canonical JSON
  (keys sorted).
- `rollup_day` has a `grouping` column: the names of the dimensions a
  row groups by (`''` for the day's total; see `spec/schema/README.md`,
  settled in #5). The day-close job (Z06)
  can then write exact distinct-visitor counts per breakdown, which the
  query layer (Z05) needs, without a schema change. Hourly rollups only
  count events, which add up, so they need no grouping.

## Alternatives considered
- Copying Laufzettel's store into Zählwerk: the code would drift apart.
- Publishing Laufzettel to npm or GitHub Packages first: the cleanest
  option, but it blocks Z04 on release work in another repository.
- One table per grouping set: many tables for one concept, and every new
  prop dimension would need a migration.

## Consequences
Building Zählwerk needs both repositories side by side, locally, in
cloud sessions and in CI, and CI needs the `LAUFZETTEL_TOKEN` secret. Pull requests from forks get no secret, so
their CI cannot check out Laufzettel.
Z06 decides which grouping sets to write; storage is ready for them.

# 4. Laufzettel becomes optional

- Date: 2026-12-03
- Issue: #23
- Supersedes: the dependency part of [0003](0003-storage-and-laufzettel-dependency.md). The schema conventions in 0003 stay.

## Context
Zählwerk should work as an independent library with as few dependencies as
possible. Today it cannot run without Laufzettel:
- the store uses `laufzettel/store` executors and migrator;
- the rollup, day-close and retention jobs are planned as Laufzettel
  workflows, so a host needs a running Laufzettel instance;
- Laufzettel is a private, unpublished package, linked from a sibling
  checkout.

Laufzettel is still the right choice where a host already runs it, or
wants durable workflows explicitly.

## Decision
- **Own database layer.** Zählwerk defines its executor interfaces
  (`SyncExecutor`, `AsyncExecutor`) with the same shape as Laufzettel's:
  - `run`, `get`, `all` and `tx`;
  - `?` placeholders.
  Laufzettel executors therefore plug in unchanged, and a host that runs
  both configures its database once.
- **Own migrator.** Zählwerk ships its own small migrator. It records
  migrations in `{{prefix}}meta`, as today, so existing databases keep
  working.
- **Built-in drivers, no runtime dependencies.** A host passes its database
  object and Zählwerk recognises it:
  - `node:sqlite` `DatabaseSync`, built into Node;
  - better-sqlite3;
  - a `pg` `Pool` or `Client`;
  - any object that already is an executor.
  The driver packages are the host's, so `zaehlwerk` declares none. The
  profiles ship as JSON generated from `spec/profiles.yaml` at build time,
  which removes the `yaml` dependency.
- **Jobs are plain idempotent functions.** `rollup`, `dayClose` and
  `retention` catch up on everything due, keyed by hour and day as before.
  Three ways to run them:
  - `jobs: 'auto'` (default): an in-process scheduler with one lease per
    job in `{{prefix}}meta`, so several processes do not run the same job
    at once.
  - `jobs: 'manual'`: the host calls `zw.runJobs()` from its own cron or a
    scheduled function. This suits serverless hosts.
  - `jobs: laufzettel(lz)` from `zaehlwerk/laufzettel`: the jobs run as
    Laufzettel workflows, as the spec described before.
- **Laufzettel as an optional peer dependency** of the `zaehlwerk/laufzettel`
  entry point only.

## Alternatives considered
- **Keep Laufzettel required:** every host pays for a workflow engine it may
  not need, and installing from npm stays impossible until Laufzettel is
  published.
- **Extract a shared `@werk/sql` package now:** it would be a third package
  to publish and version before either library needs it in a second
  language. Matching interfaces give the same interoperability.
- **Depend on an ORM or query builder (Kysely, Drizzle):** a heavy runtime
  dependency for about a dozen portable statements. Hosts that use one can
  still pass its underlying driver.

## Consequences
- `npm install zaehlwerk` works on its own, and the default install has no
  runtime dependencies.
- **Privacy depends on day close running.** Day close is overdue two hours
  after a UTC day ends. Whatever the `jobs` setting, ingestion and questions
  notice an overdue day close and start it in the background, so any
  traffic closes the day; `onWarning`, the meta endpoint and the dashboard
  report it. An app with no traffic and no scheduler keeps the last day's
  salt and raw events until it runs again, so with `jobs: 'manual'` the host
  must run the jobs at least daily.
- Zählwerk maintains its own small migrator and job runner (a few hundred
  lines), tested by the same scenarios.
- CI no longer needs the Laufzettel checkout or `LAUFZETTEL_TOKEN`, except
  for the optional integration's own tests.

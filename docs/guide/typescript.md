# Using the TypeScript SDK

> **Status.** The TypeScript SDK covers milestone M1 and is published as
> `zaehlwerk` on npm (`0.x`: the API can still change between minor
> versions). What is still planned is listed under [Planned](#planned).

| Part | Status |
|---|---|
| `createZaehlwerk(config)`: validated configuration, `record`, `track`, `withRequest`, `ask`, `runJobs`, `close` (#29) | Available |
| `handler(request, ctx?)`: `GET <basePath>/api/v1/meta`, `/stats`, `/access-log` (#7), the collector (#30) and the dashboard page (#54) | Available |
| `ingest`, `memorySaltSource` | Available |
| `sqliteStore`, `postgresStore`, `migrate`, `insertEvent` | Available |
| `loadProfiles` | Available |
| `createQuery(...).ask(actor, question)` | Available (Z05) |
| Jobs: `rollup`, `dayClose`, `retention` (Z06, #27); `createJobRunner` (Z13, #28) | Available; `createZaehlwerk` creates the runner |
| Jobs as Laufzettel workflows, `zaehlwerk/laufzettel` (#35) | Available; see [Jobs as Laufzettel workflows](#jobs-as-laufzettel-workflows) |
| Fastify plugin, `zaehlwerk/fastify` (Z11, #31) | Available; see [Fastify](#fastify) |
| React Router `<Pageview />`, `zaehlwerk/react-router` (#32) | Available; see [React Router](#react-router) |
| Next.js route handlers and `<Pageview />`, `zaehlwerk/next` (#33) | Available; see [Next.js](#nextjs) |
| Plain Node.js and web-standard handlers, `zaehlwerk/node` and `zaehlwerk/web` | Available; see [Plain Node and fetch runtimes](#plain-node-and-fetch-runtimes) |
| Express and Hono, `zaehlwerk/express` and `zaehlwerk/hono` (#34) | Available; see [Express](#express) and [Hono](#hono) |
| Koa and NestJS, `zaehlwerk/koa` and `zaehlwerk/nest` (#123) | Available; see [Koa](#koa) and [NestJS](#nestjs) |
| SvelteKit, Nuxt and Astro, `zaehlwerk/sveltekit`, `zaehlwerk/nuxt` and `zaehlwerk/astro` (#124) | Available; see [SvelteKit](#sveltekit), [Nuxt](#nuxt) and [Astro](#astro) |
| Dashboard web component (Z08) | Available; see [Dashboard page](#dashboard-page) and [Dashboard web component](#dashboard-web-component) |

`createZaehlwerk` is the way in for applications. The sections after
it describe the parts it is built from, for hosts and tests that need
them one by one.

## Install

```sh
npm install zaehlwerk
```

Needs Node.js 24 or newer. The package has no runtime dependencies and
needs no Laufzettel ([decision 0004](../decisions/0004-laufzettel-optional.md));
frameworks and `pg` are optional peer dependencies.

### Build from source

To work on Zählwerk itself:

```sh
git clone https://github.com/vxrz/zaehlwerk.git
cd zaehlwerk
make check            # runs lint, types, tests
```

`make check` runs the SQLite tests; set `ZW_TEST_PG_URL` to a
PostgreSQL connection string to run the PostgreSQL tests as well.

`npm test` (and so `make check`) builds the package first. To build it
alone, run `npm run build -w zaehlwerk` in `ts/`. That writes
`ts/packages/zaehlwerk/dist/` (ESM and `.d.ts`, for every entry point),
builds the dashboard bundle into the package, and writes `ts/packages/zaehlwerk/spec/profiles.json`
(`spec/profiles.yaml` parsed to JSON) and copies the SQL migrations from
`spec/` into the same folder. `spec/` stays
the single source; the copy is not committed. `npm pack` in the package
folder makes a tarball that holds `dist/` and that copy, and
`loadProfiles()` and the migrations read their own copy, so the installed
package does not need the checkout. A test installs the tarball into a
temporary project and runs migrate, ingest and a query. The package has no
runtime dependencies and no YAML parser at run time: `yaml` is a
build-time and test dependency only.

## Set up with createZaehlwerk

```ts
import { DatabaseSync } from 'node:sqlite';
import { createZaehlwerk } from 'zaehlwerk';

const zw = createZaehlwerk({
  profile: 'internal-betrvg',
  database: new DatabaseSync('app.db'), // or a pg Pool, better-sqlite3, { sync } / { async }
  app: 'steward',
  props: { 'process.run_started': ['trigger'] },
  identify: (req) => req.user?.id, // not under public-site
  trustProxy: 1, // one reverse proxy in front
  routes: { exclude: ['/health*'] },
  onWarning: (w) => log.warn(w.code, w.message),
});
await zw.ready; // migrations ran, the job runner started (jobs: 'auto')
```

- **Validation.** Every setting of the spec's configuration table is
  typed and checked at startup. A bad value, a value the profile does not
  allow (k below its floor, retention beyond it, `country` or `identify`
  where the profile has none, the access log off where it is required,
  the collector without `routes` under `internal-betrvg`) or an unknown
  setting throws `ZaehlwerkConfigError` with `code: 'invalid_config'`
  and `setting`, for example `retention.rawDays`. `bots: 'separate'` is
  refused until it exists.
- **Server views.** The framework adapters call
  `zw.record()` for every finished request:

  ```ts
  const result = await zw.record({
    method: 'GET',
    route: '/processes/:id', // the router's template, or null
    status: 200,
    contentType: 'text/html; charset=utf-8',
    headers: req.headers, // Headers or a Node-style record
    remoteAddress: req.socket.remoteAddress,
    request: req, // handed to identify()
  });
  // { recorded: true } or { recorded: false, reason: 'not_a_view' | 'no_route' | 'catch_all' | 'excluded' | 'bot' | 'day_closed' }
  ```

  A request is a view when it is a `GET`, not a prefetch, answered with
  a 2xx and, with the default `views: 'html'`, an HTML response. A route
  that is only a catch-all is not recorded; `/docs/:rest*` is recorded
  as `/docs/*`. Known bots and HTTP libraries are skipped.
- **Custom events.** `zw.track(name, props)` inside
  `zw.withRequest(ctx, fn)` uses that request for the visitor, as does
  `zw.track(name, props, { request: ctx })`; without one the event has
  no visitor and counts toward `events` only. `ctx` is
  `{ headers, remoteAddress, request }`.
- **Events with no person behind them.** Name the events that no person
  causes, such as a scheduled run or an incoming webhook, in
  `eventsWithoutPerson: ['monitor.check_ran']`. `track()` records them
  without a visitor and never reads the request, even inside
  `withRequest`: no address, user agent, `identify` or country. A row
  that groups by `name` (as a dimension or a filter) and counts only such
  an event and no visitor is shown with its numbers even below k; a row
  that mixes it with other events, for example grouped by `kind`, follows
  k as before. If such a row is the only one left that can hide a row
  below k, it is hidden as `complementary`. The names are listed in
  meta and in the compliance description, so the annex names every
  event k does not cover. Declare only events no person can cause: a
  name with a person behind it would be shown without k's protection.
- **Identity** is the same on every path: the client address (through
  `trustProxy`), the `User-Agent` header and `identify(request)` where
  the profile uses user ids. With `trustProxy: false` an
  `X-Forwarded-For` header is ignored and `onWarning` is called once
  (`forwarded_for_ignored`).
- **Questions and jobs.** `zw.ask(actor, question)` is the query layer
  with the configured `k`, `props`, access log and `onAccess`.
  `zw.runJobs()` runs the jobs now. `record`, `track` and `ask` start an
  overdue day close in the background.
- **Clock.** `now: () => number` replaces the system clock for a demo or
  test instance; see [Demo data](#demo-data). `record` answers
  `day_closed` for an event dated on a day that day close has already
  closed.
- `zw.close()` stops the job runner; the database stays open.
- `record` and `track` reject when they fail (for example a failed
  migration or a throwing `identify`); catch around them so an analytics
  failure never fails your request. Adapters will do this for you.
- The schema follows the database's **dialect**: a database given as
  `{ sync }` or as a SQLite driver is SQLite, `{ async }` or a `pg`
  driver is PostgreSQL. See "Database and dialect" below to say otherwise.

### Database and dialect

`database` is a driver object (`node:sqlite`, better-sqlite3, a `pg` Pool
or Client), which is detected, or your own executor. Whether an executor is
synchronous or asynchronous only says how it is called; the `dialect` says
which SQL it speaks. State it when it is not the default:

| `database` | Dialect |
| --- | --- |
| driver object | detected; do not pass `dialect` |
| `{ sync: e }` | `'sqlite'` |
| `{ async: e }` | `'postgres'` |
| `{ sync: e, dialect: 'postgres' }` | `'postgres'`, over a synchronous executor |
| `{ async: e, dialect: 'sqlite' }` | `'sqlite'`, over an asynchronous executor |

`dialect` is `'sqlite'` or `'postgres'`. Any other value, or a `dialect`
next to a driver object, is refused at startup (`invalid_config`,
`setting: 'database'`).

A synchronous PostgreSQL executor, for example a bridge over a blocking
client, looks like this:

```ts
const executor: SyncExecutor = {
  run: (sql, params) => ({ changes: bridge.exec(rewrite(sql), params).rowCount }),
  get: (sql, params) => bridge.exec(rewrite(sql), params).rows[0],
  all: (sql, params) => bridge.exec(rewrite(sql), params).rows,
  tx: (fn) => bridge.transaction(fn), // BEGIN/COMMIT, savepoints when nested
};

const zw = createZaehlwerk({
  profile: 'internal-betrvg',
  database: { sync: executor, dialect: 'postgres' },
});
```

It must behave like the `pg` executor:

- `?` placeholders in, `$1`…`$n` out (`rewrite` above; skip `?` inside
  quoted strings and comments);
- `run` returns `{ changes }` with the rows affected; `get` the first row
  or `undefined`; `all` the rows as objects keyed by column name;
- BIGINT columns as a number when safe and a bigint otherwise (the store
  also copes with numeric strings), `bytea` as `Uint8Array` or `Buffer`;
- `tx` is one transaction on one connection, nested calls are savepoints,
  and every statement inside `fn` uses that connection;
- a missing table throws an error whose `code` is `42P01`.
- parameters are numbers, strings, `null`, bigints and `Uint8Array`;
  pass a `Uint8Array` as `bytea` (node-postgres wants a `Buffer`).

Every statement blocks your thread until PostgreSQL answers, including
the rollup and day-close jobs that `jobs: 'auto'` runs in-process.

With this the migrations, ingestion, jobs and questions run over the
synchronous executor. The test suite does this against a real PostgreSQL
through a worker thread that holds the `pg` connection while the caller
waits on `Atomics.wait` (`src/db/pg-sync.fixture.ts`); that is a test
helper, not something Zählwerk ships.

## Store and migrate

> **Executors.** `toExecutor(database)` and the executor types
> (`SyncExecutor`, `AsyncExecutor`, `Param`, `RunResult`) are exported from
> `zaehlwerk`. It accepts a `node:sqlite` `DatabaseSync`, a better-sqlite3
> database, a `pg` Pool or Client, or a custom executor as `{ sync }` or
> `{ async }`. Statements use `?` placeholders. On PostgreSQL, BIGINT
> columns come back as a number when the value is a safe integer and as a
> bigint otherwise (plain `pg` returns strings); this is set per query and
> does not change your other queries. The store uses these executors and
> Zählwerk's own migrator; Laufzettel is not needed.

`sqliteStore` takes a synchronous executor and `postgresStore` an
asynchronous one (`syncStore(executor, dialect)` and
`asyncStore(executor, dialect)` take either dialect).
`toExecutor(database)` makes either from your database handle (`node:sqlite`, better-sqlite3 or a `pg` pool). Both stores return
the same `Store`.

```ts
import { DatabaseSync } from 'node:sqlite';
import { sqliteStore, toExecutor } from 'zaehlwerk';

const db = new DatabaseSync('app.db');
const executor = toExecutor(db);
const store = sqliteStore(executor);          // prefix defaults to 'zw_'

console.log(await store.migrate());           // [ '0001_zw_init' ]
console.log(await store.migrate());           // []  (idempotent)
```

PostgreSQL:

```ts
import pg from 'pg';
import { postgresStore, toExecutor } from 'zaehlwerk';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const store = postgresStore(toExecutor(pool), { prefix: 'zw_' });
await store.migrate();
```

Use a prefix different from Laufzettel's if both live in one database.
The prefix must match `[a-z0-9_]{1,16}`.

## Ingest and insert events

`ingest` turns one request or `track()` call into the row to store, or
`null` when nothing is recorded. It does not write; you call
`store.insertEvent`. Pass `store.salts` so every process shares the day's
salt, or `memorySaltSource()` for a process-local salt (tests, or a
single process that does not care about restarts).

```ts
import { ingest, loadProfiles } from 'zaehlwerk';

const profiles = loadProfiles();               // reads spec/profiles.json
const profile = profiles['internal-betrvg'];
const props = { 'process.run_started': ['trigger'] };   // allow-list per event

const ctx = { profile, app: 'steward', props, salts: store.salts };

// A page view: pass the route template your router matched.
const view = await ingest(
  {
    kind: 'view',
    route: '/processes/:id',                   // null: not recorded
    ip: '203.0.113.7',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    userId: 'u-anna',
    referrer: 'https://example.com/some/path', // optional
    at: Date.now(),
  },
  ctx,
);
if (view !== null) await store.insertEvent(view);

// A named action. Props not on the allow-list are dropped.
const run = await ingest(
  {
    kind: 'event',
    name: 'process.run_started',
    props: { trigger: 'schedule', secret: 'dropped' },
    userId: 'u-anna',
    at: Date.now(),
  },
  ctx,
);
if (run !== null) await store.insertEvent(run);
```

Under `internal-betrvg` the stored view row looks like this: no IP, no
user agent, no user id, no path, time cut to the day.

```ts
{
  ts: 1796256000000, app: 'steward', kind: 'view', name: '/processes/:id',
  props: null, visitor: 'bf8ff69dfbf0f1600495b4af61967a70', // differs: random salt
  referrer_host: null, country: null, device: 'desktop',
}
```

To enable the country, pass `country: { enabled: true, lookup: (ip) => 'DE' }`
in the context. It has an effect only where the profile allows it.

## Ask questions

`createQuery` returns the one function every reader should use. It
validates the question against the profile, reads daily rollups,
applies [k-anonymity](how-it-works.md#k-anonymity-with-complementary-suppression),
writes the access log and calls `onAccess`.

The example inserts the four day-cells of scenario Z05 by hand to stay
short; in an application `dayClose` writes them (see "Jobs" below). The
row shape is described in [`spec/schema/README.md`](../../spec/schema/README.md).

```ts
import { createQuery, type Question } from 'zaehlwerk';

const day = '2026-12-01';
const counts = { '/processes': 20, '/monitors': 12, '/settings': 8, '/audit': 3 };
for (const [route, n] of Object.entries(counts)) {
  executor.run(
    `INSERT INTO zw_rollup_day (day, app, grouping, kind, name, events, visitors)
     VALUES (?, ?, 'kind,name', 'view', ?, ?, ?)`,
    [day, 'steward', route, n, n],
  );
}

const query = createQuery({
  profileId: 'internal-betrvg',
  profile,
  app: 'steward',
  store,
  props,                                       // same allow-list as ingestion
  // k: 10,                                    // optional; at least the profile's minimum
  onAccess: (entry) => audit(entry),           // optional hook, see below
});

const answer = await query.ask('admin-1', {
  metrics: ['events', 'visitors'],
  dimensions: ['route'],
  period: { from: day, to: day },
});
```

### Answer

Asked under `product` (`suppressed_rows: show`), the same question gives:

```json
{
  "profile": "product",
  "suppressed_rows": "show",
  "k": 5,
  "rows": [
    { "route": "/audit", "events": null, "visitors": null },
    { "route": "/monitors", "events": 12, "visitors": 12 },
    { "route": "/processes", "events": 20, "visitors": 20 },
    { "route": "/settings", "events": null, "visitors": null }
  ],
  "suppressed": [
    { "cell": { "route": "/audit" }, "reason": "below_k" },
    { "cell": { "route": "/settings" }, "reason": "complementary" }
  ],
  "partial": []
}
```

- `rows` hold the dimension values, a `bucket` (ISO start of the day or
  hour) when a granularity was asked, and the metrics. A suppressed cell
  has `null` for every metric.
- `suppressed` names every hidden cell and why. `partial` names cells
  spanning several days whose numbers leave out hidden days.
- `suppressed_rows` is the profile's rule for rows below k (decision
  0007). Under `internal-betrvg` it is `hide`: the same question answers
  only `/monitors` and `/processes`, and `suppressed` and `partial` are
  always empty, so neither a hidden row nor how many there are can be
  read. Read a missing row or bucket there as "none, or fewer than k
  people", never as 0, and say once that groups and days with fewer than
  k people are left out.
- Narrow with `ask`'s `Answer | Refusal` type: a refusal has an `error`
  property.

### Question

| Field | Meaning |
|---|---|
| `metrics` | One or more of `events`, `visitors`, `visitor_days`. `visitors` needs one-day buckets |
| `dimensions` | Up to two of `kind` (`view` or `event`), `name`, `route`, `module`, `referrer_host`, `country`, `device`, `prop.<key>` (key on the allow-list). `module` is the route's leading segments at `modules.depth` (default 1: `/processes/:id/runs` is `/processes`), counted and checked for k on its own; it cannot be combined with `route`, `name` or `kind` |
| `filters` | Dimension to a list with exactly one value |
| `period` | `{ from, to }`, inclusive UTC dates `YYYY-MM-DD` |
| `granularity` | Optional `day` or `hour`. Without it, one row per cell over the whole period |

### Refusal

A question the profile does not allow, or a malformed one, is not
answered. It is returned, not thrown:

```ts
await query.ask('admin-1', {
  metrics: ['events'],
  period: { from: day, to: day },
  granularity: 'hour',            // internal-betrvg answers per day only
});
// { error: 'not_allowed_by_profile', detail: 'the profile answers per day at most' }

// Questions from HTTP or other untyped sources are checked at run time;
// the cast stands in for such input here.
await query.ask('admin-1', {
  metrics: ['nope'],
  period: { from: day, to: day },
} as unknown as Question);
// { error: 'invalid_question', detail: 'unknown metric "nope"' }
```

| Code | When |
|---|---|
| `not_allowed_by_profile` | A dimension or granularity the profile does not allow: `referrer_host` or `country` where not collected, hour buckets under `internal-betrvg`, a prop not on the allow-list |
| `invalid_question` | An unknown metric or dimension, more than two dimensions, more than four grouped dimensions once filters are counted, a filter without exactly one value, a bad period, `route` together with `kind` (route already means kind `view`), `visitors` over several days without day granularity, hour buckets with a metric other than `events` |

### Access log and onAccess

Every question, including refused ones, is written to `zw_access_log`
(where the profile enables the log) and passed to `onAccess` first. The
hook also gets the outcome:

```ts
// In createQuery's config:
onAccess: (entry) => { /* write entry to your own audit trail */ }
// entry = {
//   at: 1796285953659, app: 'steward', actor: 'admin-1', action: 'stats',
//   question: { metrics: [...], ... },       // the shape, not the answer
//   outcome: 'answered' | 'not_allowed_by_profile' | 'invalid_question',
// }
```

The same outcome is stored in the `outcome` column of `zw_access_log`
(migration `0002_zw_access_log_outcome`; rows written before it read as
`null`). `GET <basePath>/api/v1/access-log` returns it per entry and takes
the optional exact-match filters `actor` and `outcome` next to `limit`,
`before` and `format`; its CSV columns are `at,actor,action,outcome,question`.
`kind` is listed among the meta `dimensions`. Days closed before `kind`
became a grouping of its own have no `kind` cells, so a question that
groups by `kind` alone answers them as empty (and, asked by
hour, reports their hours as suppressed). Sums over a period that
starts before the upgrade therefore count only the newer days.

If writing the log or the hook throws, the error propagates and the
question is not answered. Pass `accessLog: false` to skip the table where
the profile does not require it (`public-site`); `product` and
`internal-betrvg` refuse to start without it. `createQuery` throws if `k`
is below the profile's minimum.

## Profiles

`loadProfiles(path?)` reads and validates `spec/profiles.json` and returns
`{ 'public-site': ..., product: ..., 'internal-betrvg': ... }`. Without a
path it reads the copy of the file shipped inside the package. The runtime
reads JSON only: a `.yaml` path throws, and `parseProfiles` takes the parsed
object or its JSON text. The values are
compared in [How it works](how-it-works.md#the-three-profiles).

### Custom profiles

The three profiles are examples for a quick start. Define your own when
none fits, as an object in place of the id:

```ts
const zw = createZaehlwerk({
  database,
  profile: {
    id: 'small-team',
    for: 'Tools used by a team of eight',
    extends: 'internal-betrvg',
    k: { default: 3, min: 3 },
    query: { suppressed_rows: 'show' },
  },
});
```

- `extends` fills in every field you do not give from a built-in profile.
  Nested fields merge key by key, so `k: { default: 3 }` keeps the
  extended `min`. Without `extends`, give every field of
  `spec/profiles.yaml` (`spec/profile.schema.json` describes them).
- `id` is lowercase letters, digits and `-`, and not a built-in id. It
  appears in meta, in every answer and in the compliance documents.
- You may set each field either way, lower or higher than the built-in
  profiles. What Zählwerk guarantees by construction cannot be changed:
  - nothing is stored on the device;
  - no IP address, user agent, raw URL or identity is stored;
  - the salt is daily and deleted at day close;
  - no view shows one person;
  - every request for data passes `authorize`;
  - k is at least 1.
- Fields must agree with each other: for example `k.default` of at
  least `k.min`, and hourly rollups only with `time_resolution: 'hour'`.
  A mistake stops startup with `ZaehlwerkConfigError` naming the field,
  for example `setting: 'profile.k.default'`.
- Settings still cannot go below the profile: with the profile above,
  `k: 2` is refused.
- `describeConfiguration` marks the profile with `custom: true` and
  `extends`, and the annex says that the operator defined it. The legal
  reasoning written for `internal-betrvg` does not carry over; the annex
  states your profile's rules as configured.

## Jobs

Three jobs are available as plain functions. On their own they start no
timer and take no lease: call them yourself, for example `rollup` once an
hour and `dayClose` and `retention` shortly after midnight UTC, or let
`createJobRunner` (below) do it. All are idempotent and catch up on
everything that is due, and running them in two processes at once is
safe.

```ts
import { dayClose, loadProfiles, rollup, retention } from 'zaehlwerk';

const profile = loadProfiles().product;

// Writes zw_rollup_hour for every closed hour not rolled up yet. An hour
// is closed 5 minutes after it ends (ROLLUP_GRACE_MS).
const r = await rollup(store, { now: Date.now(), profile });
// r = { skipped: false, hours: 3, from: 1796115600000, to: 1796122800000 }

// Closes every UTC day that ended (5 minutes ago or more) and is not
// closed yet. Pass the same props allow-list as to ingestion.
const c = await dayClose(store, { now: Date.now(), profile, props });
// c = { days: 1, from: '2026-12-01', to: '2026-12-01' }

// Deletes rollups and raw events older than their lifetime.
const d = await retention(store, {
  now: Date.now(),
  profile,
  retention: { rollupHourMonths: 6 }, // may only shorten the profile's lifetime
});
// d = { rollupHour: 0, rollupDay: 0, events: 120 }
```

- `rollup` keeps a watermark in `zw_meta` (`job/rollup_hour/last`, the
  last rolled-up hour) and never recomputes an hour below it. Under
  `internal-betrvg` there are no hourly rollups and it returns
  `skipped: true`.
- `retention` deletes hourly and daily rollups past `rollups.*.retention_months`
  (calendar months, UTC, clamped to the last day of the month: 31 Mar minus 1 month is 28 Feb) and raw events past `raw_retention` days. It
  keeps raw events of hours not rolled up yet and of days that day close
  has not closed (`job/day_close/last` in `zw_meta`). Until day close
  has run once, no raw events are deleted. `raw_retention: day_close` is
  left to day close. An override longer than the profile allows throws.
- `dayClose` writes `zw_rollup_day` for every grouping of up to four
  dimensions the profile allows (the props allow-list and any prop key
  found in the day's events included), with exact distinct visitors. In
  the same transaction it deletes the day's salt and, as the profile
  says, the day's raw events (`internal-betrvg`) or only their visitor
  hashes. It records the last closed day in `zw_meta`
  (`job/day_close/last`), also for days without events, and never
  recomputes a closed day. No salt is ever created for a closed day, so
  an event dated on one that needs a visitor hash is not recorded
  (`record` answers `{ recorded: false, reason: 'day_closed' }`, `track`
  drops it). One without a visitor is not counted, and the next run
  deletes it.
- An event that arrives for an hour at or below the watermark is dropped from the hourly rollup (it still counts in the daily rollup if day close has not run yet).
- `rollup` and `retention` take an optional `app` to act on one app
  only, with its own watermark. `dayClose` always closes all apps.

### Job runner

`createJobRunner` runs the three jobs in order, each under its own lease
in `zw_meta` (`lease/rollup`, `lease/day_close`, `lease/retention`, 10
minutes, taken over when expired), so several processes never run the
same job at once and a long rollup does not hold up day close.
`createZaehlwerk` creates it from the `jobs` option; build it yourself
only when you use the parts on their own.

```ts
import { createJobRunner } from 'zaehlwerk';

const runner = createJobRunner({
  store,
  profile,
  props,                          // the allow-list, for day close
  jobs: 'auto',                   // default; or 'manual', or laufzettel(lz)
  onWarning: (w) => log.warn(w.code, w.message), // default: console.warn
});

runner.start();                   // 'auto': catch up now, then wake after
                                  // every closed hour and after midnight
// 'manual': start() does nothing; call this from your own cron:
const report = await runner.runJobs();
// { rollup: { ran: true, report }, dayClose: { ran: false, reason: 'leased' }, ... }

await runner.close();             // stops the timer, waits for a run
```

- `'auto'` sets one unref'd timer for the next full hour plus 5 minutes
  and runs once on `start()` to catch up. A run never starts while
  another is in flight in the same runner; a wake-up during a run makes
  it run once more right after.
- A lease lasts 10 minutes and is not renewed. A run that takes longer
  may meet a second process running the same job; that is safe, because
  the jobs are idempotent and day close claims each day.
- A job that throws releases its lease, the jobs after it still run, and
  `runJobs()` rejects with the first error. Runs the runner starts itself
  never reject; they call `onWarning` with `code: 'job_failed'`.
- **Catch-up whatever `jobs` says.** Ingestion and questions call
  `runner.nudge()` (`createZaehlwerk` does). At most once a minute it reads
  `job/day_close/last`; when a UTC day ended more than two hours ago and
  is not closed, it calls `onWarning` (`day_close_overdue`, once per
  overdue day) and starts `runJobs()` in the background without delaying
  the request. `await runner.idle()` waits for such background work.
- `await runner.status()` returns `{ last_day_close, day_close_overdue }`
  for the meta endpoint (#7).
- A database where no day was closed yet counts as overdue only once it
  holds an event of a day that should be closed by now, so a fresh
  install does not warn.

### Jobs as Laufzettel workflows

> `JobResult` gained a third member, `{ ran: false, reason: 'queued',
> runId }`, so code that switches on `reason` of `runJobs()` must handle
> it. It only occurs with a jobs driver such as `laufzettel(lz)`.

A host that already runs Laufzettel can have the jobs run as its
workflows. Pass the Laufzettel instance, on the same database if you like:

```ts
import { Laufzettel, sqliteSync } from 'laufzettel';
import { createZaehlwerk } from 'zaehlwerk';
import { laufzettel } from 'zaehlwerk/laufzettel';

const lz = new Laufzettel({ store: sqliteSync(db) });
const zw = createZaehlwerk({ profile: 'product', database: db, jobs: laufzettel(lz) });
await lz.migrate();
await lz.worker().start(); // your existing worker runs the jobs too
```

- `laufzettel(lz)` registers the workflows `zw.rollup`, `zw.day-close` and
  `zw.retention` (version 1, policy `retry`) on `lz`, so call it before the
  worker starts, and once per Laufzettel instance (Laufzettel has no
  get-or-register, so a second call throws). Each is one step that
  runs the job and, if it throws, is retried up to 5 attempts from 10
  seconds, backing off exponentially.
- Zählwerk keeps its timer and the day-close catch-up (`nudge`), but a
  round only starts runs, with the idempotency keys `hour/2026-12-02T10`,
  `day/2026-12-01` and `day/2026-12-02`. Any number of processes may start
  the same round; it runs once. After starting runs Zählwerk calls
  `lz.wake()`, so a started worker picks them up at once. No `zw_meta`
  leases are taken.
- A run that failed for good (its retries are used up, for example during a
  database outage) would block its key, because Laufzettel returns the
  existing run for a key whatever its status. Zählwerk therefore checks the
  run after starting it; if it `failed` or was cancelled, it warns through
  `onWarning` (`job_failed`) and starts the job again under
  `<key>/retry-1`, `/retry-2` and so on, up to 5 times per key, with a
  warning each time and a last one when it gives up.
- Job errors are retried, except `TypeError`, `RangeError` and
  `ZaehlwerkConfigError`, which fail at once. The error Laufzettel sees is
  a copy with the original as `cause`.
- `zw.runJobs()` returns `{ ran: false, reason: 'queued', runId }` for each
  job. It does not wait for the worker; use `lz.awaitResult(runId)` or
  `lz.inspect(runId)`.
- If no Laufzettel worker runs, the runs stay queued. Day close still
  matters for privacy, so watch `day_close_overdue` as with `'manual'`.
- `laufzettel` is an optional peer dependency of this entry point only; the
  entry never imports it, it takes your instance. Its tests run in the
  `laufzettel` CI job, which needs the repository secret `LAUFZETTEL_TOKEN`.

## HTTP API and collector

`zw.handler(request, { request, actor, remoteAddress })` takes
a web `Request` and returns a `Response`, so any fetch-style runtime can
serve the API with no adapter:

```ts
const zw = createZaehlwerk({
  profile: 'internal-betrvg',
  database,
  identify: (req) => (req as MyRequest).user?.id,
  authorize: (req, action) => (req as MyRequest).user?.can(action) ?? false,
});
// e.g. a Hono route: pass the framework request so authorize sees the user
app.all('/zw/*', (c) => zw.handler(c.req.raw, { request: c }));
```

`authorize` and `identify` receive `ctx.request` when given, else the web
request. Rights are the actions `view`, `admin` and `audit`. The actor
in the access log is `ctx.actor`, else `identify(...)`,
else `anonymous`. `maxPeriodDays` (default 366) caps the period of
`/stats`. See the spec, "Query layer and API", for parameters and status
codes.

### Page views from the browser

Single-page apps send route changes to the collector,
`POST <basePath>/collect`. It is off by default and public (not behind
`authorize`):

```ts
const zw = createZaehlwerk({
  profile: 'internal-betrvg',
  database,
  // required under internal-betrvg: the routes the beacon may report
  collector: { routes: ['/processes', '/processes/:id'] },
});
// pass the connection's address for the rate limit and the visitor
app.all('/zw/*', (c) =>
  zw.handler(c.req.raw, { request: c, remoteAddress: c.env.remoteAddr }),
);
```

In the browser, send the **route template**, never the raw path:

```ts
import { pageview } from 'zaehlwerk/browser';

pageview('/processes/:id'); // default endpoint '/zw/collect'
pageview('/settings', { endpoint: '/admin/analytics/collect', respectGpc: true });
```

The collector drops beacons whose route has a raw id, a UUID, an email, a
query or a fragment, or is not on `collector.routes`; it stores nothing
of them and counts them in meta as `collector_rejected`. The page's own
`Referer` header is never read; the beacon sends only the origin of an
external referrer, and only where the profile keeps referrers is its
host stored. Other origins need `collector.origins` (CORS). Limits:
`bodyLimit` (1024 bytes) and `rateLimit` (60 per client address and
minute, per process). See the spec, "Collector", for every status code.

**Who shares a rate limit.** By default the limit is per client address, so
everyone behind one office NAT (or one proxy without `trustProxy`) shares
one bucket of `rateLimit`. The trade-off:

- Address only (default): nothing to configure, but one busy office can
  lock out its own colleagues.
- Host key only is not offered: a client can rotate its key (a new
  session) and would escape the limit.
- Both: `rateLimitKey: (request) => sessionIdOf(request)` gives each key its
  own bucket of `rateLimit`, and the address also gets a higher ceiling,
  `rateLimitPerAddress` (default 10 times `rateLimit`). A request is refused
  when either bucket is full. Requests with no key (`undefined`, empty or
  longer than 256 characters), or a callback that throws, count in the
  address bucket as before. The key stays in memory for a minute at most and is never stored, hashed into the
  visitor or logged: use a session or tenant id, not a user id.
  The callback runs for every beacon before the limit is checked, so keep it
  cheap and do no I/O in it; the key bucket is checked first, so one noisy
  key does not use up the address ceiling for the others.

#### Check the route list at build time

`isRouteTemplate(route)` is the rule the collector applies to each
route: it accepts a template (starts with `/`, at most 200 characters
and 16 segments, parameters only as `:name`, `*` only as the last
segment) and refuses a raw id, a UUID, an email, a query, a fragment or
`%`. It does not check `collector.routes` itself. A build step can run it
over the host's list and fail before a bad template ships:

```ts
// scripts/check-zw-routes.ts
import { isRouteTemplate } from 'zaehlwerk';
import { zwRoutes } from '../src/zw-routes.js';

const invalid = zwRoutes.filter((route) => !isRouteTemplate(route));
if (invalid.length > 0) {
  console.error(`Not route templates: ${invalid.join(', ')}`);
  process.exit(1);
}
```

With `zwRoutes = ['/reports', '/reports/:id', '/reports/4711']`, the
script prints `Not route templates: /reports/4711` and exits with 1.
Run it in the build, for example `"check:zw": "tsx scripts/check-zw-routes.ts"`
before `build`.

### Dashboard page

The same handler serves the dashboard: `<basePath>/` is the page,
`<basePath>/dashboard.js` the prebuilt `<zaehlwerk-dashboard>` bundle
that ships in the package, and `<basePath>` redirects to `<basePath>/`
(308). The page and the script are public and hold no data. The data is
fetched from the API, which asks `authorize`, so a person without `view`
sees "No rights". Title, language and theme come from the configuration:

```ts
createZaehlwerk({
  // ...
  dashboard: {
    title: 'Steward analytics', // default 'Analytics'
    locale: 'de', // 'de' or 'en' (default)
    theme: { '--zw-accent': '#0b6e4f' }, // served as <basePath>/theme.css
  },
});
```

The page has no inline script or style and uses relative URLs, so it
works under a strict content security policy (it sends its own) and
behind a proxy that mounts `basePath` elsewhere. The script is sent with
an `ETag` and revalidated on each load (`304` when unchanged); in a
source checkout it exists only after `npm run build -w zaehlwerk`
(else `500 dashboard_missing`). Theme
values cannot contain `;`, `{`, `}`, `<`, `>`, `\`, `/*`, quotes or
control characters; startup stops with `invalid_config` otherwise. To embed the
dashboard in a page of your own instead, load the same script and set
`api` to `<basePath>/api/v1`.

## Fastify

```ts
import Fastify from 'fastify';
import { createZaehlwerk } from 'zaehlwerk';
import { zaehlwerk } from 'zaehlwerk/fastify';

const zw = createZaehlwerk({ /* profile, database, authorize, ... */ });
const app = Fastify();
await app.register(zaehlwerk, { zw });
```

Fastify 5 is an optional peer dependency; the adapter imports only its
types, so importing `zaehlwerk` never loads Fastify. The plugin applies
to the whole app (it behaves like a `fastify-plugin` plugin), whatever
the order of registration. It does four things and holds no rules of its
own (decision 0005):

- **`app.zw`** is the core (typed).
- **Mount.** The core's handler answers under `basePath` (default
  `/zw`): `GET <basePath>/api/v1/meta`, `/stats`, `/access-log`, and
  `POST <basePath>/collect` when the collector is on. `authorize` and
  `identify` receive the Fastify request. The mounted routes read their
  body as raw bytes up to 64 KiB (the largest `collector.bodyLimit`; the
  collector's own limit decides), in their own scope, so a beacon sent as
  `text/plain` or `application/json` is judged by the collector, and your
  own routes keep Fastify's parsers. They are never recorded as views.
  Do not register your own routes under `basePath`; a `/*` catch-all
  elsewhere is fine, the longer route wins. With `basePath: '/'` the
  mount is `/*` itself and clashes with a host catch-all such as a
  single-page app shell: keep a `basePath` of its own there. A `Host`
  header that is not a valid host is answered `400 bad_request`.
- **Views.** After each response, `zw.record()` gets the method, the
  route template (`routeOptions.url`: `/runs/:id(^\\d+)` becomes
  `/runs/:id`), the status, the `Content-Type` and the request. The core
  decides: only a `GET` answered 2xx with HTML (default `views: 'html'`;
  also `'all'`, `'none'` or a predicate), not a prefetch (`Sec-Purpose` or
  `Purpose: prefetch`), with a route that is not only a catch-all and not
  excluded. A 404, a `HEAD`, an API call returning JSON or a request
  with a prefetch header records nothing, and a raw URL is never stored
  (scenario Z11). Recording is not awaited: a failure goes to
  `onWarning` as `record_failed` and never fails or delays the response.
- **`track()`** inside a handler finds the visitor of the request
  (`await app.zw.track('process.run_started', { trigger: 'manual' })`).

**A single-page app behind Fastify** (Steward: a React Router shell
answered for every path) sets `views: 'none'`, so the shell is not
counted, and renders the beacon for each route (`zaehlwerk/browser`):
the collector is a mounted route, so it needs no extra wiring. List the
app's routes in `collector.routes`.

## React Router

`<Pageview />` from `zaehlwerk/react-router` sends one page view per
navigation of a single-page app. React (18 or later) and React Router
(7 or 8, the `react-router` package) are optional peer dependencies of
this entry point only; `zaehlwerk` and `zaehlwerk/browser` load neither.

```tsx
import { createBrowserRouter, Outlet } from 'react-router';
import { Pageview } from 'zaehlwerk/react-router';

// A component, not an element: `routes` is read when it renders, after
// the array exists (an element here would read it too early).
function Root() {
  return (
    <>
      <Pageview routes={routes} />
      <Outlet />
    </>
  );
}

const routes = [
  {
    path: '/',
    Component: Root,
    children: [
      { index: true, element: <Home /> },
      { path: 'processes/:id', element: <Process /> },
      { path: 'docs/*', element: <Docs /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];
const router = createBrowserRouter(routes, { basename: '/steward' });
```

Pass the **same route array** as `routes`. `useMatches()` returns no
route paths, and a template must not be rebuilt from the URL, so the
component matches the location against your definitions and joins the
`path` values of the matched branch: `/processes/:id`, `/docs/*`. With a
declarative router (`<BrowserRouter>`), pass
`routes={createRoutesFromElements(<Route ... />)}` (build it once, outside
the render), or give a fixed template per page with `route="/settings"`.
Never build `route` from the URL (`location.pathname`): it would send
raw ids, which the collector then drops as invalid or unknown. React
Router 6 (`react-router-dom` 6) is not supported.

- A route that is only a splat (`*`) and a location that matches no route
  send nothing; `docs/*` is sent as `/docs/*`.
- `basename` is not part of the template and needs no setting.
- One beacon per navigation to a different path: a query or hash change, a
  re-render and StrictMode's second effect do not send again.
- `endpoint` names the collector when `basePath` is not `/zw`;
  `respectGpc` is passed to `pageview()`.
- An optional segment loses its `?` (`/:lang?/about` is sent as
  `/:lang/about`, as the Fastify adapter records it); list that form.
- List the templates in `collector.routes`, and set `views: 'none'` when
  the server answers the shell for every path (see Fastify above).

## Plain Node and fetch runtimes

`zaehlwerk/node` and `zaehlwerk/web` need no framework (no peer
dependency). Neither knows your router, so **you give the route
template** (`/processes/:id`); the core decides what is a view, exactly as
for Fastify: only a `GET` answered 2xx with HTML (the `views` option), not
a prefetch, never a route that is only a catch-all, never a raw path.
Both mount the core's handler under `basePath` (API, collector,
dashboard) and never record those requests. Recording happens after the
response is produced, is not awaited, and a failure goes to `onWarning`
as `record_failed`; it never reaches the response.

**`zaehlwerk/node`** returns two functions for a `node:http` server:

```ts
import { createServer } from 'node:http';
import { zaehlwerkNode } from 'zaehlwerk/node';

const zwNode = zaehlwerkNode(zw);
createServer(async (req, res) => {
  if (await zwNode.handle(req, res)) return; // under basePath: answered
  const route = match(req.url); // your router: '/processes/:id' or null
  zwNode.record(req, res, route); // recorded when `res` finishes
  // ... your response
});
```

`handle(req, res)` converts the request (a body is buffered up to 64 KiB,
the collector's own limit decides; larger is `413`), calls `zw.handler`
with the socket's address, and writes status, headers and body back. It
returns `false` for any other request, so the host falls through.
`record(req, res, route)` reads method, headers and address from the
request and status and `Content-Type` from the response; only the first
call per response counts. It does not read `X-Forwarded-For`: set
`trustProxy` and the core does. The path that decides `basePath` comes
from `req.url` alone; a `Host` header that is not a plain `host[:port]`
is ignored, so it cannot move a request into or out of the mount.

**`zaehlwerk/web`** wraps a fetch handler (Deno, Bun, Workers, or any
`(Request) => Response`):

```ts
import { withZaehlwerk } from 'zaehlwerk/web';

export default {
  fetch: withZaehlwerk(
    zw,
    {
      route: (request) => matchRoute(request), // template or null
      clientAddress: (request) => request.headers.get('cf-connecting-ip'),
      waitUntil: (promise, _request, _env, ctx) => ctx.waitUntil(promise),
    },
    (request, env, ctx) => app.fetch(request, env, ctx),
  ),
};
```

Extra handler arguments (Workers' `env, ctx`, Deno's `info`, Bun's `server`)
are passed to all three callbacks. `route` is called after the handler has
answered. `clientAddress` is optional because fetch runtimes expose the
connection differently (Deno `info.remoteAddr.hostname`, Bun
`server.requestIP(request)?.address`, Workers the `CF-Connecting-IP`
header). **Without an address** views are still counted, but the core has
no IP: no country, no per-client rate limit on the collector (all clients
share one), no IP-based visitor hash (a visitor then exists only through
`identify` where the profile allows a user id, otherwise a view counts as
an event but not as a unique visitor), and `X-Forwarded-For` is ignored
even with `trustProxy`, because it needs the connection's address to
anchor the chain. Pass `waitUntil` on Workers so the runtime does not end
before the view is stored.

**`track()`**: unlike Fastify, neither adapter wraps your handler, so
`zw.track()` does not find the request by itself. Run the handler inside
`zw.withRequest(req, fn)` (or the `Request` on fetch runtimes), or pass
it per call: `zw.track(name, props, { request: req })`.

Decision: both are one small function over the core rather than a
framework-style plugin, because the host owns routing. The
`IncomingMessage` and `ServerResponse` bridge is internal and is shared
with the Express adapter.

## Express

`zaehlwerk/express` is a middleware for Express 5. Express is an optional
peer dependency of this entry point only.

```ts
import express from 'express';
import { zaehlwerkExpress } from 'zaehlwerk/express';

const app = express();
app.use(zaehlwerkExpress(zw)); // first: before body parsers and routes
app.get('/processes/:id', (req, res) => {
  void zw.track('process.opened'); // finds the visitor, as with Fastify
  res.render('process');
});
```

Requests under `basePath` are answered through the same bridge as
`zaehlwerk/node`; any other request goes on with `next()` and is recorded
when its response finishes, with the route Express matched:
`/processes/:id`, and for a nested router the mount path plus the route,
`/app/processes/:id/runs/:run`. Only a route-level match counts. A request
that only reached `app.use` middleware, `express.static` or the 404
handler has no route and is not recorded. A catch-all (`/{*splat}`,
`/*splat`) alone is never a view; after a fixed prefix
it is recorded as that prefix and `*`. The core decides all of this, the
same way as for Fastify; methods, status and content type follow the rules
of the `views` option.

Notes:

- Mount it on the app, not under a path, and before `express.json()` or
  other body parsers: the collector reads the raw body.
- `req.baseUrl` holds the concrete mount path (`/processes/4711`), so the
  adapter finds the template in the router tree instead. A mount it cannot
  find there (a sub-app, a RegExp or array path) leaves the request
  unrecorded rather than recording a raw path. Reading the tree needs
  `router` 2.3 or later, which a current Express 5 install has; with an
  older one, routes under a nested router are not recorded.
- When an error handler answers for a route, the view is not recorded
  (the router has already left the nested router). A handler that calls
  `next()` in the same tick after sending its response may be recorded
  under the route that runs next. A router mounted at two paths that both
  fit a request is recorded under the first.
- `zw.track()` and `zw.withRequest` work inside sync and async handlers:
  the adapter calls `next()` inside `zw.withRequest`.
- Recording is not awaited and never throws into the response; a failure
  goes to `onWarning` as `record_failed`.

## Koa

`zaehlwerk/koa` is a middleware for Koa 3. Koa is an optional peer
dependency of this entry point only.

```ts
import Koa from 'koa';
import Router from '@koa/router';
import { zaehlwerkKoa } from 'zaehlwerk/koa';

const app = new Koa();
app.use(zaehlwerkKoa(zw)); // first: before body parsers and the router
const router = new Router();
router.get('/processes/:id', (ctx) => {
  void zw.track('process.opened'); // finds the visitor, as with Fastify
  ctx.body = '<html>...</html>';
});
app.use(router.routes());
```

Requests under `basePath` are answered through the same bridge as
`zaehlwerk/node`; any other request goes on with `next()` and is recorded
when its response finishes. Koa has no routing of its own, so the route
template comes from `@koa/router`: the path of the matched route, a router
prefix or nested `router.use('/prefix', child.routes())` included
(`/app/processes/:id/runs/:run`). A request that no `@koa/router` route
matched (other middleware, a 404, a RegExp route, another router library)
has no template and is not recorded. What counts as a view follows the
core and the `views` option, as for Fastify and Express.

Notes:

- Tested with `@koa/router` 15.x.
- Mount it before `koa-bodyparser` or other body parsers: the collector
  reads the raw body.
- The adapter reads `ctx._matchedRoute`, which `@koa/router` sets and
  documents as internal.
- `zw.track()` and `zw.withRequest` work inside sync and async handlers:
  the adapter calls `next()` inside `zw.withRequest`.
- Recording is not awaited and never throws into the response; a failure
  goes to `onWarning` as `record_failed`.

## NestJS

`zaehlwerk/nest` mounts Zählwerk on a Nest application. Nest runs on
Express or on Fastify, and each has an adapter here, so `zaehlwerkNest`
only picks the one of the platform in use: `app.use(zaehlwerkExpress(zw))`
on `@nestjs/platform-express`, `app.register(zaehlwerk, { zw })` on
`@nestjs/platform-fastify`. Nest (`@nestjs/common`) is an optional peer
dependency of this entry point only, and nothing is imported from it at
runtime.

```ts
import { NestFactory } from '@nestjs/core';
import { zaehlwerkNest } from 'zaehlwerk/nest';

const app = await NestFactory.create(AppModule); // or with FastifyAdapter
app.setGlobalPrefix('api'); // optional: part of the recorded route
await zaehlwerkNest(app, zw); // before app.listen() or app.init()
await app.listen(3000);
```

API, collector and dashboard are served under `basePath`, outside Nest's
router and its global prefix. Every other request is recorded with the
route Nest matched, for example `/api/processes/:id`, by the platform's
adapter; see [Express](#express) and [Fastify](#fastify) for what counts.
Notes:

- Call it before `app.listen()` or `app.init()`, so that it runs before
  Nest's body parsers and before the routes. It is not a Nest module,
  guard or interceptor, so it does not appear in the dependency graph.
- Other platforms (`getType()` neither `express` nor `fastify`) throw a
  `TypeError`.
- Without Nest's own route (a 404, a static file) nothing is recorded.
- Tested with Nest 12, the peer range is `^12.0.0`.

## SvelteKit

`zaehlwerk/sveltekit` is a `handle` hook for SvelteKit 3. SvelteKit is an
optional peer dependency of this entry point only; only its types are
imported.

```ts
// src/hooks.server.ts
import { sequence } from '@sveltejs/kit/hooks';
import { zaehlwerkSvelteKit } from 'zaehlwerk/sveltekit';
import { zw } from '$lib/server/zaehlwerk';

export const handle = sequence(zaehlwerkSvelteKit(zw) /*, your hooks */);
```

Requests under `basePath` (API, collector, dashboard) are answered by the
core and never reach SvelteKit's router. Any other request is rendered
inside `zw.withRequest`, so `zw.track()` finds the visitor in `load`
functions and actions, and is recorded after SvelteKit has answered it. The
template is `event.route.id` with brackets converted: `/blog/[slug]` is
`/blog/:slug`, `[id=integer]` and `[[lang]]` are `:id` and `:lang`,
`[...rest]` is `*`, and route groups `(app)` are dropped. A request that
matched no route (`route.id` is null) and a route that is only a catch-all
are not recorded, and neither is a segment that mixes text and a parameter
(`post-[id]`). `event.getClientAddress()` supplies the address; where the
platform adapter cannot, the core gets none. Pass `waitUntil` on platforms
that need it (`{ waitUntil: (p, event) => event.platform?.ctx.waitUntil(p) }`).

SvelteKit renders the first load on the server, but a client-side
navigation fetches data and renders in the browser, so the server sees no
page. Send the beacon for those from the root layout:

```svelte
<script>
  import { afterNavigate } from '$app/navigation';
  import { pageviewOnNavigate } from 'zaehlwerk/sveltekit';

  afterNavigate(pageviewOnNavigate({ endpoint: '/zw/collect' }));
</script>
```

It sends the template of `navigation.to.route.id` for every navigation
(a navigation that changes only the hash is counted too)
except the first load (`type: 'enter'`), which the server counted. Set
`enter: true` when pages are not rendered on the server (`ssr = false`) or
`views` is `'none'`. The collector must be enabled, with the templates in
`collector.routes` where the profile needs them.

Notes:

- Tested with SvelteKit 3.4. The hook is tested with SvelteKit's types and
  real `Request` objects, not through a built SvelteKit app.
- If SvelteKit's `paths.base` is set, `basePath` includes it.
- Behind a reverse proxy, set either the core's `trustProxy` or the platform adapter's own proxy-header handling (adapter-node's
  `ADDRESS_HEADER` and `XFF_DEPTH`, which feed `getClientAddress()`),
  never both: with both, the forwarded header is applied twice and the
  address is wrong.
- `handle` is where `event.route.id` is known; a `handleFetch` or endpoint
  called by the page is not a page view.

## Nuxt

`zaehlwerk/nuxt` is a Nitro server middleware for Nuxt 4 on Nitro's Node
presets (h3 1, Nitro 2). Nuxt is an optional peer dependency of this entry
point only; nothing is imported from it.

```ts
// server/middleware/zaehlwerk.ts
import { zaehlwerkNuxt } from 'zaehlwerk/nuxt';
import { zw } from '../utils/zaehlwerk';

export default defineEventHandler(zaehlwerkNuxt(zw).handler);
```

Requests under `basePath` are answered through the same bridge as
`zaehlwerk/node`; any other request goes on to Nitro and is recorded when
its response finishes. Nitro hands every page to one renderer route, so a
page's template comes from vue-router: pass it to the event in a plugin,
and the middleware records it.

```ts
// plugins/zaehlwerk.server.ts
import { setPageRoute } from 'zaehlwerk/nuxt';

export default defineNuxtPlugin(() => {
  const event = useRequestEvent();
  useRouter().afterEach((to) => setPageRoute(event, to.matched.at(-1)?.path));
});
```

`setPageRoute` converts the vue-router path: `/users/:id()` and
`/users/:id(\\d+)` are `/users/:id`, `:id?` is `:id`, and `:path(.*)*` or
`:path+` is `*`. API and server routes need no plugin: the template is the
route Nitro's router matched (`/api/processes/:id`, `**` as `*`). A request
with neither, a catch-all alone and a 404 are not recorded.

On the client a navigation renders in the browser. Send the beacon from a
client plugin, skipping the first load, which the server counted and
navigations that change only the hash or query:

```ts
// plugins/zaehlwerk.client.ts
import { START_LOCATION } from 'vue-router';
import { pageviewForRoute } from 'zaehlwerk/nuxt';

export default defineNuxtPlugin(() => {
  useRouter().afterEach((to, from) => {
    if (from === START_LOCATION || from.path === to.path) return;
    pageviewForRoute(to, { endpoint: '/zw/collect' });
  });
});
```

Notes:

- Tested on h3 1.15, which Nitro 2 builds on (a real h3 server with the
  middleware and a router), not through a built Nuxt app or Nitro itself.
- Node presets only: the middleware uses `event.node.req` and `res`.
- A Nitro middleware cannot wrap the handlers that run after it, so
  `zw.track()` does not find its request by itself here, unlike the other
  adapters. Pass it: `zw.track('name', props, { request:
  zwNuxt.requestContext(event) })`.
- `zaehlwerkNuxt` returns `{ handler, requestContext }`; keep the object if
  you use `requestContext`. `identify(request)` gets the Node request
  (`event.node.req`) on both paths, as with `zaehlwerk/node`.
- Behind a reverse proxy, set either the core's `trustProxy` or the proxy handling of your Nitro
  preset, which changes the address the core reads from the socket,
  never both: with both, the forwarded header is applied twice and the
  address is wrong.

## Astro

`zaehlwerk/astro` is a middleware for Astro 7. Astro is an optional peer
dependency of this entry point only; only its types are imported.

```ts
// src/middleware.ts
import { sequence } from 'astro:middleware';
import { zaehlwerkAstro } from 'zaehlwerk/astro';
import { zw } from './lib/zaehlwerk';

export const onRequest = sequence(zaehlwerkAstro(zw) /*, your middleware */);
```

Requests under `basePath` (API, collector, dashboard) are answered by the
core. Any other request runs `next()` inside `zw.withRequest`, so
`zw.track()` finds the visitor in pages and endpoints, and is recorded
after Astro has answered it. The template is `context.routePattern`, read
after `next()` so a rewrite counts as its target, with brackets converted:
`/blog/[slug]` is `/blog/:slug`, `[...path]` is `*`. A catch-all alone, a
404 and a segment that mixes text and a parameter (`post-[id]`) are not
recorded. The middleware needs on-demand rendering (`output: 'server'` or
`export const prerender = false`): a prerendered page is built once and
never reaches it. `context.clientAddress` supplies the address; where the
adapter cannot, the core gets none. Pass `waitUntil` on platforms that need
it.

With Astro's view transitions (`<ClientRouter />`) navigations are client
side. Put the template on the root element and start the beacon once in a
layout script:

```astro
<html data-zw-route={Astro.routePattern}>
  <!-- ... -->
  <script>
    import { pageviewOnPageLoad } from 'zaehlwerk/astro';
    pageviewOnPageLoad({ endpoint: '/zw/collect' });
  </script>
</html>
```

It listens to `astro:page-load` and sends for every load except the first
(a navigation that changes only the hash is counted too),
which the server counted (`enter: true` sends that too, for prerendered
pages or `views: 'none'`). It returns a function that removes the listener.
Without `<ClientRouter />` every navigation is a full page load, and the
server records it.

Notes:

- Tested with Astro 7.4. The middleware is tested with Astro's types and
  real `Request` objects, not through a built Astro app.
- Behind a reverse proxy, set either the core's `trustProxy` or the proxy handling of your Astro adapter (for
  example `@astrojs/node`'s forwarded-header settings, which feed
  `clientAddress`),
  never both: with both, the forwarded header is applied twice and the
  address is wrong.
- `context.url` is the request's URL, so its pathname includes Astro's
  `base`: with `base: '/docs'`, `basePath` must include it
  (`'/docs/zw'`). `routePattern` is the file route and has no `base`, so
  templates are the same with or without it.
- `data-zw-route` holds the template pattern, never the URL; only
  `routePattern` should be put there.

## Hono

`zaehlwerk/hono` is a middleware for Hono (4.9 or later). Hono is an
optional peer dependency of this entry point only. It imports no `node:`
module, so it runs wherever Hono does.

```ts
import { Hono } from 'hono';
import { getConnInfo } from 'hono/conninfo'; // the import differs per runtime
import { zaehlwerkHono } from 'zaehlwerk/hono';

const app = new Hono();
app.use(
  zaehlwerkHono(zw, {
    clientAddress: (c) => getConnInfo(c).remote.address,
  }),
);
app.get('/processes/:id', (c) => c.html('...'));
```

Requests under `basePath` go to `zw.handler`. For all others the adapter
awaits `next()` and then reads the route that answered: the entry of
Hono's matched routes at `c.req.routeIndex`, with the `route()` prefix
included (`/app/processes/:id`). Regex constraints (`:id{[0-9]+}`) and
optional markers are removed; `:rest{.*}` becomes `*`. Middleware
(`app.use`), `app.all` handlers, catch-alls such as `*` and `/*` and
unmatched requests give no template; a prefix catch-all (`/files/*`) is
recorded as the prefix and `*`. Register the middleware before the routes
it should observe.

`clientAddress(c)` is optional, because Hono has no portable connection
info. Without it the consequences are those of `zaehlwerk/web` (see
[Plain Node and fetch runtimes](#plain-node-and-fetch-runtimes)): views
are counted, but with no country, no per-client collector rate limit and
no IP-based visitor hash. On Cloudflare Workers the adapter passes the
recording to `c.executionCtx.waitUntil` so the runtime stays alive.
`zw.track()` works inside handlers on runtimes with
`AsyncLocalStorage` (tested on Node); where there is none, pass
`{ request: c.req.raw }`.

## Next.js

`zaehlwerk/next` has two entry points. React and Next are optional peer
dependencies, and only the second one needs them:

- `zaehlwerk/next` is for the server: route handlers for the core, the
  mapping from `app/` files to route templates, the manifest generator
  and the matcher. It imports neither React nor Next.
- `zaehlwerk/next/client` is `<Pageview />` (a client component, with its
  `'use client'` directive in the build). React 18 or later and Next 14
  or later (App Router).

Pages Router and the Edge runtime are not supported.

### Route handlers

A catch-all route handler in the Node runtime serves the API, the
collector and the dashboard under `basePath`. `[[...zw]]` (optional), not
`[...zw]`, so that `/zw` itself is served too:

```ts
// app/zw/[[...zw]]/route.ts
import { zaehlwerkNext } from 'zaehlwerk/next';
import { zw } from '@/lib/zw'; // createZaehlwerk({ ... }), created once

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, POST, OPTIONS } = zaehlwerkNext(zw);
```

Each handler is `(request: Request) => Promise<Response>` and calls
`zw.handler(request, { request })`, so `authorize` and `identify` receive
the web `Request`. The folder must match `basePath` (`app/zw/...` for the
default `/zw`; a `basePath` of `/admin/analytics` needs
`app/admin/analytics/[[...zw]]/route.ts`). The adapter holds no rules:
the core answers `403` where `authorize` says no, `404` outside
`basePath`, and so on.

**Client address.** Next gives a route handler no socket address, so
without help the core has none: every beacon shares one rate-limit bucket
(`429` for everyone after the limit), and the visitor hash has no IP
address in it. Pass `clientAddress` to name it:

```ts
export const { GET, POST, OPTIONS } = zaehlwerkNext(zw, {
  // The address your platform sets itself, never a header a client can choose.
  clientAddress: (request) => request.headers.get('x-real-ip') ?? undefined,
});
```

Behind proxies, also set `trustProxy` on the core (a hop count or the
proxies' addresses). The core reads `X-Forwarded-For` through it; the
adapter never parses that header. If you return nothing, the header is
ignored, as without `trustProxy`.

**Page views are counted by the beacon.** Next gives a route handler or
a server component no route template, so the adapter records no server
views (the handlers record nothing at all). Render `<Pageview />`, and do
not also count the same pages on the server.

**Prefetch.** Next's prefetch (`Next-Router-Prefetch`) fetches a page's
payload without running client components' effects, so it sends no
beacon, and the core's `record()` refuses prefetch headers as well. A page
the browser itself prerenders (speculation rules), which Next does not do
by default, does run effects and would be counted when prerendered.

### Route templates

Next has no runtime API for the matched route pattern, and a template must
never be rebuilt from the URL. So the template comes from the app's own
files. `zaehlwerk-next-manifest` reads `app/` and writes the templates of
its pages as JSON:

```sh
npx zaehlwerk-next-manifest app zw-manifest.json
```

Run it before `next build` and `next dev` (for example as `prebuild` and
`predev` scripts). Without the package binary:
`node -e "import('zaehlwerk/next').then(m => m.writeManifest('app', 'zw-manifest.json'))"`.
From code, `generateManifest(appDir)` returns the list. Commit the file or
generate it in CI, as you prefer. The command also lists the page files
that gave no template (see the table below), which are not counted unless
they get a `route`. With `src/app/`, run it on `src/app` and adjust the
import path.

```tsx
// app/layout.tsx
import { Pageview } from 'zaehlwerk/next/client';
import manifest from '../zw-manifest.json';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Pageview manifest={manifest} />
        {children}
      </body>
    </html>
  );
}
```

How a page file becomes a template (relative to `app/`, `page.*` files
only; `route.ts`, `layout.tsx` and the like are not pages):

| File | Template |
| --- | --- |
| `page.tsx` | `/` |
| `processes/[id]/page.tsx` | `/processes/:id` |
| `(shop)/products/page.tsx` | `/products` (route groups are dropped) |
| `docs/[...slug]/page.tsx` | `/docs/*` |
| `[...slug]/page.tsx` | none: a catch-all at the root says nothing about the page, and the core never records it |
| `docs/[[...slug]]/page.tsx` | `/docs` and `/docs/*` |
| `[[...slug]]/page.tsx` | `/` only |
| `dashboard/@team/members/page.tsx` | `/dashboard/members` (a parallel-route slot is not part of the URL; duplicates are merged) |
| `@modal/(.)photo/[id]/page.tsx` | none: an intercepting route (`(.)`, `(..)`, `(..)(..)`, `(...)`) shows a page that has its own file, which gives the template |
| `_components/page.tsx` | none: a private folder is not a route |

A dynamic folder whose name is not a plain identifier (`[user-id]`), a
catch-all that is not the last segment, and a static segment containing
`:` or `*` give no template either, because the collector would reject
them. Non-default page extensions: `generateManifest(app, { pageExtensions })`.

The matcher follows Next's precedence, comparing from the first segment:
a static segment wins over a dynamic one, and a dynamic one over a
catch-all (`/processes/new` beats `/processes/:id`). A pathname that
matches no template sends nothing; the pathname itself is never sent.
`usePathname()` is relative to Next's own `basePath`, so the manifest
does not contain it.

### `<Pageview />`

Props: `manifest` (the generated list), `route` (a fixed template for
this component, which wins), `endpoint` (the collector; default
`/zw/collect`, set it when `basePath` is not `/zw`) and `respectGpc`
(passed to `pageview()` from `zaehlwerk/browser`, so the beacon and the
referrer rule are the same as in the other adapters).

- Without `route` or a manifest match it sends nothing.
- One beacon per navigation to a different pathname. A query change, a
  re-render and StrictMode's second effect send nothing.
- `route` is for a page the manifest cannot name. Render that
  `<Pageview route>` in the page itself, not in a shared layout, where
  every navigation would send the same template. Never build it from the
  URL.
- List the templates in `collector.routes` (required under
  `internal-betrvg`); catch-alls are sent as `/prefix/*`.
- With Next's own `basePath` (in `next.config`), the beacon is sent to
  `endpoint` exactly as given, so include that prefix
  (`endpoint="/app/zw/collect"`), and set Zählwerk's `basePath` to the
  path the browser sees (`/app/zw`).

### A Next frontend with a Fastify backend

Zählwerk runs in the backend, next to the database and the Fastify
adapter. Next does not run the core: it has no route handler and no
`zaehlwerk` import except `<Pageview />`. Next rewrites `<basePath>/*` to
the backend, so the collector, API and dashboard are same-origin for the
browser and need no CORS.

```ts
// backend: Fastify on port 3001
import Fastify from 'fastify';
import { createZaehlwerk } from 'zaehlwerk';
import { zaehlwerk } from 'zaehlwerk/fastify';

const zw = createZaehlwerk({
  profile: 'product',
  database: pool,
  collector: { routes: ['/', '/processes/:id', '/docs/*'] },
  views: 'none', // the backend serves no pages: the beacon counts them
  trustProxy: 1, // Next's rewrite is one hop; add one per proxy in front of Next
  authorize: (req) => isAdmin(req),
});
const app = Fastify();
await app.register(zaehlwerk, { zw });
await app.listen({ port: 3001 });
```

```ts
// frontend: next.config.ts
export default {
  async rewrites() {
    return [
      {
        source: '/zw/:path*', // `<basePath>/:path*`, also matches `/zw`
        destination: 'http://localhost:3001/zw/:path*',
      },
    ];
  },
};
```

```tsx
// frontend: app/layout.tsx, as above
<Pageview manifest={manifest} />
// with another basePath: <Pageview manifest={manifest} endpoint="/admin/analytics/collect" />
```

The dashboard is the backend's `<basePath>/`, reachable through the
rewrite, or embedded in an admin page as
`<zaehlwerk-dashboard api="/zw/api/v1">`. The frontend's session cookie
reaches `authorize` and `identify` because the rewrite is same-origin.
The collector's same-origin check sees the backend's host through the
rewrite; it accepts the beacon because the browser sends
`Sec-Fetch-Site: same-origin`. For browsers that do not send it, list the
frontend's origin in `collector.origins`.

## Dashboard web component

The `<zaehlwerk-dashboard>` web component is served
under `basePath`, or embedded in any page. `ts/packages/dashboard` has the
build (one ES module, under 60 kB gzipped), browser tests with axe, a typed API
client, the period model and the URL-fragment view state (#49). The element
draws the frame (#50): the header with the profile badge, day-close
status, overdue banner and explanation dialog; the period menu, custom range
and compare toggle; the sections as a tablist (a `select` below 600 px of the
component's own width), limited to what meta and the person's rights allow;
and the states for loading, error with retry, no rights and a new install.
It reads `api`, `locale` (`de` or `en`), `theme` (`auto`, `light`, `dark`),
`heading`, `no-heading`, `sections`, `period`, `funnel` and `sync-url`, is
styled through `--zw-*` custom properties and the parts `header`, `profile`,
`status`, `filters`, `sections`, `card`, `banner` and `dialog`. The core serves it at
`<basePath>/` (#54, see [Dashboard page](#dashboard-page)). The sections
are Overview, Pages, Events (#52), Sources, Devices, Countries, Unused and
Access log (#53), built from shared cards, tiles, tables and charts (#51).
A filter row ("+ Filter") narrows every section except Unused and the
access log. Every number shown is one the API returned; hidden numbers read
"< k", never 0.

A host page with its own title sets `no-heading`: the component then draws
no heading, and its landmark takes its accessible name from the host's
`aria-labelledby` (the text of the elements it names) or `aria-label`, else
the localised default ("Analytics", "Analyse"). Setting or changing either
attribute updates the component; a change to the text of a referenced
element needs `requestUpdate()` on the component. Without `no-heading`
nothing changes.

```html
<h2 id="usage-title">Usage analytics</h2>
<zaehlwerk-dashboard no-heading aria-labelledby="usage-title">
</zaehlwerk-dashboard>
```

## Demo data

A demo or test instance can show figures before real days have
passed. Give it a clock with `now` and move the clock forward one day
at a time: send events as on that day, then move it past midnight UTC
and run the jobs. Day close, salts and k then work as in production,
so under `internal-betrvg` a day shows figures only once at least k
visitors were seen on it.

```ts
let t = Date.parse('2026-11-02T09:00:00Z');
const zw = createZaehlwerk({
  profile: 'internal-betrvg',
  database,
  jobs: 'manual',
  now: () => t,
});

for (let day = 0; day < 14; day++) {
  t = Date.parse('2026-11-02T09:00:00Z') + day * 86_400_000;
  for (let n = 1; n <= 8; n++) {
    const request = {
      headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Demo' },
      remoteAddress: `192.0.2.${n}`,
    };
    await zw.record({
      method: 'GET',
      route: '/reports/:id',
      status: 200,
      contentType: 'text/html',
      ...request,
    });
    await zw.track('report.exported', undefined, { request });
  }
  t += 18 * 3_600_000; // 03:00 UTC the next day
  await zw.runJobs();
}
```

- The clock dates events, the collector and its rate limit, jobs,
  question periods and the access log. Only the internal creation time
  of a salt row stays on the system clock. It must return integer
  milliseconds UTC and must not go back.
- An event dated on a day that is already closed is not recorded,
  whether it comes from a clock that went back or from `record({ at })`.
  Its salt is gone and never comes back.
- The browser beacon never carries a time; the collector dates every
  view by the clock.
- No profile refuses `now`, so a demo can use the profile of the real
  tool. The compliance description names it (`clock: 'host'`) and its
  fingerprint changes, so an annex made for the production
  configuration does not match a demo instance.
- Use a separate database or `tablePrefix` for demo data, and switch
  the clock to `Date.now` only on a fresh database: days already
  closed by the demo clock stay closed.

## Compliance description

`describeConfiguration(config)` says what a configuration records, keeps,
shows and refuses, as plain data. It is meant for the documents a works
council or data-protection officer reads, so they are generated from
Zählwerk's own rules instead of written by hand
(spec: "Compliance description").

```ts
import { describeConfiguration } from 'zaehlwerk';

const description = describeConfiguration({
  profile: 'internal-betrvg',
  app: 'my-app',
  events: ['report.exported'],
  props: { 'report.exported': ['format'] },
  collector: { routes: ['/', '/reports', '/reports/:id'] },
});
description.retention.raw_events; // 'day_close'
description.answers.k; // { value: 5, default: 5, min: 5 }
description.fingerprint; // 'sha256:…'
```

- Pass the same object as to `createZaehlwerk`. `database` may be left
  out, and nothing is opened, so it runs at build time, for example in a
  docs script whose output CI compares with the checked-in document.
- It validates like `createZaehlwerk`: a configuration that would be
  refused at start-up throws the same `ZaehlwerkConfigError`.
- Host functions (`authorize`, `identify`, `country`, rules for `views`
  or `collector.routes`) appear only as `host_callback` or `host_rule`
  and are never called.
- The output is deterministic: the same configuration gives the same
  JSON, whatever the key order. `fingerprint` hashes the description
  except `software`, so a document can name the description it was made
  for and a check can tell when it no longer matches. Settings the
  description does not cover, such as `tablePrefix`, do not change it.
- `spec/compliance/` has example configurations with their expected
  descriptions, one of them Steward's.
- With `eventsWithoutPerson`, `events.without_person` lists those names;
  without it the key is absent and the fingerprint is unchanged.

`renderCompliance(description, { locale })` turns a description into
Markdown, in English (`'en'`) or German (`'de'`, formal register), for use
as or in an annex to a works agreement:

```ts
import { describeConfiguration, renderCompliance } from 'zaehlwerk';

const annex = renderCompliance(describeConfiguration(config), {
  locale: 'de',
});
```

- The headings are fixed: purpose and limits, data recorded, data never
  recorded, retention and deletion, evaluation and k-anonymity, access
  and logging, and the configuration with its fingerprint.
- The purpose is a placeholder for the operator. The text describes the
  software and says that the legal assessment stays with the parties.
- Events with no person behind them are marked in "data recorded", and
  "purpose and limits" and "evaluation and k-anonymity" say that they
  are counted exactly, also below k.
- The output is stable under Prettier, so a host can check the generated
  file in and compare it in CI.

## Planned

- A funnel section in the dashboard.
- After M1: an MCP server, CSV export of answers, and the record of
  processing activities and the technical and organisational measures,
  built on the compliance description. See the
  [spec](../../spec/SPEC.md), "Consumers".

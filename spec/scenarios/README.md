# Conformance scenarios

Every SDK runs every file in this folder and must produce the expected
rows and answers. A scenario feeds fixed requests and `track()` calls in
at fixed times, runs jobs, asks questions, and checks what is stored and
what comes back. Privacy scenarios also scan every table for values that
must not be there. `scenario.schema.json` is the formal definition;
this file explains it.

## Files

- One scenario per file, named `<id>-<slug>.yaml`, for example
  `Z02-route-template.yaml`. The id matches the table in `SPEC.md`,
  "Conformance and Steward acceptance". Several files may share an id
  when they test the same rule (`Z05-kind.product.yaml`,
  `Z05-tie-break.product.yaml`); a runner reports them by file name.
- When the expected results differ between profiles, write one file per
  profile and add the profile to the name: `Z05-k-anonymity.product.yaml`
  and `Z05-k-anonymity.internal-betrvg.yaml`.
- YAML restricted to what JSON can express: no anchors, aliases, tags or
  multi-document files, so a runner may convert it to JSON first.
- Quote every time, date, path and route (`"2026-12-01T09:15:00Z"`,
  `"/processes/:id"`). YAML 1.1 parsers turn unquoted times into date
  objects, and `?` or `:` inside `{ }` breaks some parsers.

## Top level

| Key | Meaning |
| --- | --- |
| `id` | Scenario id, for example `Z05` |
| `title` | One line |
| `profiles` | Profile ids from `profiles.yaml`, or custom profiles written as in the configuration (`{ id, for, extends?, ...fields }`, spec "Custom profiles"). The scenario runs once per profile on an empty database, and every expectation must hold for each |
| `config` | Host configuration: `app` (default `test`), `props` (allow-list: event name to keys), `k` (override, must respect the profile's `min`), `jobs` (`auto` or `manual`; default `auto`), `views` (`html`, `all` or `none`; default `html`), `collector` (turns the collector on: `routes`, `origins`), `modules` (`depth`; default 1), `events` (declared event names), `events_without_person` (event names with no person behind them), `goals` and `funnels` (as the settings of the same names), `entry_pages` (the setting `entryPages`) |
| `defaults` | Values for steps that do not set them: `ip`, `user_agent` |
| `steps` | What happens, in order |

## Time

All times are ISO-8601 UTC strings (`2026-12-01T09:15:00Z`). A step's
`at` sets the clock before the step runs; steps without `at` keep the
clock. The clock never goes backwards. The runner converts stored
integer milliseconds to ISO strings before comparing.

## Steps

Each step has exactly one action key.

**`view`**: a request reaches the middleware.

```yaml
- at: "2026-12-01T09:15:00Z"
  view: { path: "/processes/4711?tab=runs", route: "/processes/:id" }
  user_id: u-anna-3c1f          # optional; also ip, user_agent, referrer
```

`path` is the raw path and query as the server saw it; `route` is the
route template the router matched, written with `:name` parameters
whatever the framework's own syntax is (`{id}`, `<id>`), or `null` when
no route matched; such a request is not recorded at all. Optional: `method` (default `GET`), `status` (default
`200`), `referrer` (the full `Referer` header), `content_type` (the
response's `Content-Type`; default `text/html; charset=utf-8`) and
`prefetch: true` (the request carries `Sec-Purpose: prefetch`). Whether a
request is then a view follows the view rules and `config.views`
(Z11); a runner for a framework adapter serves the request from a real
route of that framework with this template.

**`track`**: the host calls `track(name, props)` while handling a request
from the given identity.

```yaml
- track: { name: process.run_started, props: { trigger: schedule } }
  user_id: u-anna-3c1f
```

**`collect`**: the browser beacon posts `{ route, referrer }` to
`<basePath>/collect`, from the page's own origin unless `origin` is given.
A test may add `at` to the beacon, which a real beacon never sends, to show
that the collector refuses a time from the browser.

```yaml
- collect: { route: "/processes/:id", referrer: "https://example.org/a" }
  user_id: u-anna-3c1f
  expect: { rejected: invalid_route }   # optional; default: accepted
```

Without `expect` the beacon must be accepted (whether a view is then
recorded follows the view rules: excluded routes and bots are not). With
`expect: { rejected: <reason> }` it must be dropped for that reason
(`malformed`, `invalid_route`, `unknown_route`) before anything is
stored; dropped beacons count in meta's `collector_rejected`.

**Identity fields** on `view`, `track` and `collect`: `ip`, `user_agent`, `user_id`.
`ip` and `user_agent` fall back to `defaults`. Instead of `user_id`, a
step may give `as_users: { prefix: z05-u, count: 20 }`: the step then
runs once per user, with `user_id` set to the prefix and a two-digit
number (`z05-u01` to `z05-u20`) and `ip` set to `198.51.100.<number>`
without leading zeros (`198.51.100.1`). Such a step sets neither
`user_id` nor `ip` itself. Addresses repeat between steps, so give
every step its own prefix.

**`run`**: run a job to completion: `rollup`, `day-close` or `retention`.
`rollup` processes every closed hour that has not been rolled up; the
others act on the clock's current time as the spec describes.

**`query`**: ask the query layer a question as `actor`.

```yaml
- query:
    actor: admin-1
    question:
      metrics: [events, visitors]
      dimensions: [route]
      period: { from: "2026-12-01", to: "2026-12-01" }
  expect: { answer: { ... } }   # or { error: not_allowed_by_profile }
```

A question has `metrics` (`events`, `visitors`, `visitor_days`), up to
two `dimensions`, optional `filters` (dimension to a list holding one value), a
`period` with inclusive `from` and `to` dates, and an optional
`granularity` (`hour` or `day`). Without `granularity` the answer has
one row per combination of dimension values over the whole period.

Dimensions: `kind` (`view` or `event`), `name` (the name of any event,
including views), `route` (the name of `view` events only; a question
cannot have both `route` and `kind`, as a dimension or a filter, and
gets `invalid_question`), `referrer_host`, `country`, `device`,
and `prop.<key>` for a key on the props allow-list, such as
`prop.trigger`. A question the format allows but the profile does not
is refused with `not_allowed_by_profile`; a malformed one (an unknown
metric, three dimensions) with `invalid_question`.

With `goals` configured, `goal` is a dimension and a filter too, and
answers each goal as the filter question it stands for. A funnel
question names a configured `funnel` instead of dimensions and asks for
`visitors`, `visitor_days` and `conversion`; its rows hold `step` (the
step's goal id) in the funnel's order (spec "Goals and funnels").

With `entry_pages` configured, `entry_route` is a dimension of its own
(rows hold the entry route, or `''` when the first hour held several
routes), and `single_page_visitors` and `single_page_share` are metrics
of a question without dimensions (spec "Entry pages and single-page
visitors").

**`expect`** (as a step of its own): compare stored tables.

```yaml
- expect:
    tables:
      zw_events:
        - { kind: view, name: "/processes/:id" }
      zw_rollup_hour: []
```

An `expect` step may instead, or also, hold `warnings` and `meta`. At
least one of `tables`, `warnings` and `meta` is required.

```yaml
- expect:
    warnings: [day_close_overdue]
    meta: { last_day_close: "2026-12-01", day_close_overdue: false }
```

`warnings` lists the codes of the warnings `onWarning` received since the
previous `expect` step (or the start), compared as a multiset; an empty
list means none. `meta` holds keys of the meta endpoint's answer
(`last_day_close`, `day_close_overdue`, `collector_rejected`); only the
listed keys are compared.

Work that a step starts in the background (the day close that a request
starts, or the scheduler's runs) is allowed to finish before the next
step begins.

**`scan`**: look for forbidden values anywhere in the database.

```yaml
- scan:
    forbid: [203.0.113.7, u-anna-3c1f, "/processes/4711"]
```

**`configure`**: start a second instance on the same database with the
scenario's `config` and these settings added, and check that startup
refuses it naming the setting, or that it starts. The scenario's own
instance is not touched. A setting whose value is a function in the
SDK (`identify`, `country`, `authorize`) is written as the string
`function`.

```yaml
- configure: { k: 3 }
  expect: { error: invalid_config, setting: k }
- configure: { k: 10 }
  expect: { started: true }
```

## Comparing tables

- Table names are logical (`zw_events`); the runner applies the host's
  table prefix.
- The table must hold exactly as many rows as are listed, and each
  listed row must match its own stored row (a one-to-one matching) on
  the columns that row lists. Other columns are ignored. An empty list
  means the table is empty. Tables not mentioned are not checked.
- `null` means the column must be null. JSON columns (`props`) are
  compared as values, not as text.
- Opaque values such as visitor hashes are written as placeholders
  starting with `~`, for example `~v1`. A placeholder matches any
  non-null value; within one step, rows with the same placeholder must
  hold the same value and rows with different placeholders different
  values.

## Comparing answers

An answer is compared as JSON with these keys:

```yaml
answer:
  profile: internal-betrvg
  k: 5
  rows:
    - { route: "/processes", events: 20, visitors: 20 }
    - { route: "/audit", events: null, visitors: null }
  suppressed:
    - { cell: { route: "/audit" }, reason: below_k }
```

- `rows` are compared as a multiset. Each row holds its dimension values,
  `bucket` (start of the time bucket, ISO) when there is a granularity,
  and the requested metrics. A suppressed cell has `null` for every
  metric.
- `suppressed` lists every suppressed cell with its dimension values and
  a reason: `below_k` (fewer than k distinct visitors) or
  `complementary` (hidden so that a `below_k` cell cannot be computed
  from the total).
- `partial` lists cells spanning several days whose numbers leave out
  suppressed days (spec, "Day-cells").
- Keys the scenario does not list (`profile`, `k`, `rows`, `suppressed`, `partial`)
  are not compared, and an SDK may add fields such as timings.
- A refusal is `{ error: <code> }`; the runner compares only the code.

## Scanning

The scan reads every column of every row in every table of the
database, including tables that are not Zählwerk's own (migrations,
job state), and fails if any value contains a forbidden string
(case-insensitive). JSON and binary columns are scanned as text. Pick
forbidden strings that cannot occur by accident, such as full paths,
documentation IP addresses (`192.0.2.0/24`, `198.51.100.0/24`,
`203.0.113.0/24`) and user ids with a random suffix.

## Versioning

The format is versioned by `scenario.schema.json`. Later tasks extend
it (for example crash injection for Z08) by adding optional keys, so
existing scenarios stay valid.

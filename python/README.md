# zaehlwerk (Python)

The Python SDK of Zählwerk. It is being ported from the TypeScript SDK.
Today it validates configuration, writes the compliance description and
records views and events into SQLite or PostgreSQL, runs the jobs
(rollup, day close, retention), answers questions and serves the HTTP API,
the collector and the dashboard, with the same rows, answers and responses
as TypeScript, and has thin adapters for FastAPI and Starlette, Django and
Flask ([Framework adapters](#framework-adapters)). The ground rules are in
[decision 0010](../docs/decisions/0010-sdk-ground-rules.md), and the
status is in [SDKs and conformance](../docs/guide/sdks.md).

## Use

A configuration is a mapping with the spec's setting names (`tablePrefix`,
`eventsWithoutPerson`, ...), so an error names the same setting in every
SDK. `database` may be left out when only describing.

```python
from zaehlwerk import describe_configuration, render_compliance

description = describe_configuration({"profile": "product", "app": "shop", "k": 10})
print(render_compliance(description, locale="de"))  # or "en"
```

- `describe_configuration(config)` returns the compliance description as a
  dict, with the fingerprint. It validates like startup, opens nothing and
  calls no callback. `to_json` (from `zaehlwerk.compliance`) writes it
  exactly as `JSON.stringify` does, so it matches `spec/compliance/`.
- `render_compliance(description, locale="en" | "de")` returns the annex
  as Markdown, with the same text as the TypeScript SDK.
- `load_profiles()` reads the generated `profiles.json`; `parse_profiles`
  validates a document. Both return `Profiles`. An optional top-level
  `aliases` mapping (alias to id) is accepted, and an alias works wherever
  an id does. The description shows the name the host wrote.
- Errors: `ZaehlwerkConfigError` (`code == "invalid_config"`, `.setting`)
  for a bad configuration, and `ProfileError` (`.path`, `.expected`) for a
  bad profile document.
- `profile` is a built-in id or a custom profile mapping
  `{"id", "for", "extends", ...}` ([decision 0009](../docs/decisions/0009-custom-profiles.md)).
  A function (`authorize`, `identify`, `country`, a `views` rule, a
  `collector.routes` rule) is any callable. A route to exclude is a string
  or a compiled `re.Pattern`.

`ZaehlwerkError` is the base class of both errors.

## Record events

```python
import sqlite3
from zaehlwerk import RecordInput, RequestContext, Zaehlwerk

zw = Zaehlwerk(
    {
        "profile": "product",
        "database": sqlite3.connect("app.db"),  # or a psycopg 3 Connection
        "app": "shop",
        "props": {"report.exported": ["format"]},
        "identify": lambda request: request.get("user"),
    }
)  # validates, then runs the migrations

# A framework adapter calls this once per finished request:
zw.record(
    RecordInput(
        method="GET",
        route="/orders/:id",
        status=200,
        content_type="text/html",
        headers={"user-agent": "..."},
        remote_address="203.0.113.7",
        request={"user": "u-1"},
    )
)

# In your own code, with the request the event belongs to:
with zw.with_request(
    RequestContext(headers={"user-agent": "..."}, request={"user": "u-1"})
):
    zw.track("report.exported", {"format": "pdf", "ignored": "dropped"})
```

- `Zaehlwerk(config)` is synchronous. `database` is a `sqlite3.Connection`,
  a psycopg 3 `Connection` (install `zaehlwerk[postgres]`), or an executor
  of your own: an object with `dialect` (`"sqlite"` or `"postgres"`),
  `run`, `get`, `all` and `tx` ([decision 0010](../docs/decisions/0010-sdk-ground-rules.md)).
  psycopg is never imported by Zählwerk; the connection is used through
  its public methods.
- A statement outside `tx()` commits by itself. If your connection already
  has a transaction open (or SQLite was opened with `autocommit=False`),
  Zählwerk joins it with savepoints and leaves the commit to you. One lock
  serialises users of one executor; use one connection per thread.
- `record(RecordInput)` returns `RecordResult(recorded, reason)`. Reasons:
  `not_a_view` (method, status, prefetch, content type or `views`),
  `no_route`, `catch_all`, `excluded`, `bot` and `day_closed`.
  `RecordInput.route` is the route template with `:name` parameters; the raw
  path is never passed in.
- `track(name, props=None, request=None)` filters `props` by the allow-list
  and reads identity from `request` or from `with_request`. A name in
  `eventsWithoutPerson` never reads the request. An event whose day is
  closed and that needs a visitor hash is dropped.
- The visitor hash, the daily salts (kept in `<prefix>salt`, created only
  while the day is not closed), the migrations from `spec/schema/` and the
  stored `props` text are byte for byte those of the TypeScript SDK; the
  tests compare against values computed by it (`tests/fixtures/`).
- `onWarning` receives `ZwWarning` objects (`forwarded_for_ignored` so far);
  without it they go to the `zaehlwerk` logger.
- The HTTP API, the collector and the dashboard are described under
  [Serve HTTP](#serve-http).

## Jobs

Three idempotent jobs turn raw events into aggregates (spec "Storage,
rollups and retention"): `rollup` writes `<prefix>rollup_hour` for every
closed hour, `day_close` writes `<prefix>rollup_day` for every closed day
(every grouping of up to four dimensions, module cells, events without a
person) and deletes the day's salt and, where the profile says so, its raw
events or visitor hashes, and `retention` deletes what is older than its
lifetime. Each catches up on everything that is due. They write the same
rows as the TypeScript jobs; `tests/test_jobs_parity.py` compares them with
rows the TypeScript SDK computed. That fixture, `tests/fixtures/ts_jobs.json`,
is generated, not written by hand: run `tests/fixtures/regen-ts-jobs.sh`
(after `cd ts && npm ci`) to rewrite it from the TypeScript SDK.

```python
zw = Zaehlwerk({..., "jobs": "manual"})  # or "auto", the default
report = zw.run_jobs()                    # rollup, day close, retention
report.day_close.ran                      # False when another process held the lease
```

- `jobs: "auto"` (default) starts a daemon thread when `Zaehlwerk(...)`
  returns. It runs the jobs once, then at five minutes past every hour (a
  `threading.Timer`; no dependency), and `close()` stops it and waits for a
  run in flight. `jobs: "manual"` starts nothing: call `run_jobs()` from
  your cron or scheduled function, at least once a day.
- `run_jobs(at=None)` runs the three jobs in this order, each under its own
  lease (the row `lease/rollup`, `lease/day_close` or `lease/retention` in
  `<prefix>meta`, ten minutes long), so two processes never run the same job
  at once. It returns `RunReport(rollup, day_close, retention)`; each is a
  `JobResult` with `ran`, and `report` or `reason == "leased"`. A job that
  raises releases its lease, the others still run, and the first error is
  raised afterwards.
- **Day close must run.** `record` and `track` check, at most once a minute
  per `Zaehlwerk`, whether a day ended more than two hours ago and is not
  closed; if so they call `onWarning` with `day_close_overdue` (once per
  overdue day) and start the jobs in a background thread, whatever `jobs`
  says. `status()` returns `JobStatus(last_day_close, day_close_overdue)`.
  A failed background run is reported as `job_failed`. `ask` does the same
  check.
- `idle(timeout=None)` waits until no background run is in flight; the
  scenario runner and the tests use it.
- The scheduler and the overdue check use your database connection from a
  thread. A psycopg 3 connection allows that. For `sqlite3`, open it with
  `check_same_thread=False` (the executor's lock serialises its users);
  otherwise the background run fails with a `job_failed` warning that says so
  (`jobs: "manual"` is not affected when you call `run_jobs()` from the
  thread that opened the connection).
- A `jobs` value that is an object with `bind(context)` (a jobs driver, as `laufzettel(lz)`
  is for TypeScript; none exists for Python yet) takes the jobs over: its returned function is
  called with the time for every round, and no leases are used.

## Ask questions

Every reader goes through `ask` (spec "Query layer and API"); the profile's
rules are applied there, so no caller can ask for more than the profile
allows.

```python
answer = zw.ask(
    "admin@invented.example",  # the actor, as written to the access log
    {
        "metrics": ["events", "visitors"],
        "dimensions": ["route"],
        "filters": {"device": ["mobile"]},
        "period": {"from": "2026-12-01", "to": "2026-12-01"},
    },
)
if "error" in answer:  # a refusal: not_allowed_by_profile or invalid_question
    print(answer["error"], answer["detail"])
else:
    for row in answer["rows"]:  # {"route": "/orders/:id", "events": 12, "visitors": 7}
        ...
```

- A question is a mapping with the keys of the HTTP API's JSON: `metrics`
  (`events`, `visitors`, `visitor_days`), `dimensions` (at most two of
  `kind`, `name`, `route`, `module`, `referrer_host`, `country`, `device`
  and `prop.<key>` for an allow-listed prop), `filters` (a dimension to a
  list of exactly one value), `period` (`from` and `to`, inclusive UTC
  days) and `granularity` (`"day"` or `"hour"`). A list or tuple is an
  array; `dimensions` and `filters` may be None, `granularity` may not.
- The answer is a dict: `profile`, `suppressed_rows`, `k`, `rows`,
  `suppressed` (each `{"cell", "reason"}`, `below_k` or `complementary`)
  and `partial`, with the same values and key order as the TypeScript
  SDK's JSON. A refusal is `{"error", "detail"}`; both are typed as
  `Answer` and `Refusal` (`zaehlwerk.query`), and `"error" in answer` tells
  them apart.
- k is checked on day-cells, with complementary and module-line
  suppression, rows with no person behind them, `hide` under `workforce`,
  hour buckets that follow their day-cell, and cells over several days
  that add up their visible days (`partial`).
- Every question, refused or answered, is written to `<prefix>access_log`
  (actor, time, action `stats`, outcome and the question's shape as
  JSON text, never the answer) where the profile keeps the access log, and
  handed to `onAccess` as an `AccessEntry` first. If either fails, the
  error propagates and nothing is answered. `ask` raises `TypeError` for
  an empty actor.
- Answers cover closed hours and closed days, as in TypeScript.
- `ask` has no cap on the period yet, as the TypeScript SDK's `ask()` on
  main: a period over thousands of years builds a list of every day before
  reading anything. `maxPeriodDays` is checked only by the HTTP API there;
  #155 adds the cap to `ask()` too.
- `tests/test_query_parity.py` replays about 200 events through the Python
  SDK and compares 31 answers and the access log with what the
  TypeScript SDK gave, for four configurations, on SQLite and PostgreSQL.
  Its fixture, `tests/fixtures/ts_query.json`, is generated: run
  `tests/fixtures/regen-ts-query.sh` (after `cd ts && npm ci`).

`aliases` in `profiles.json` follows the spec change in #156 (J1), which
adds `aliases: { internal-betrvg: workforce }` to `spec/profiles.yaml`. The
code works with and without that key, so it needs no change when #156
merges.

## Serve HTTP

`Zaehlwerk.handle` is the handler for the HTTP API (spec "Query layer and
API"), the collector and the dashboard. It is a plain function: it takes
what a request is and returns what a response is, so any framework can
call it.

```python
res = zw.handle(
    "GET",  # method
    "/zw/api/v1/stats",  # path, as sent (with basePath)
    "metrics=events&period=7d",  # query string, without "?"
    [("Cookie", "..."), ("X-Forwarded-For", "203.0.113.7")],  # header lines
    b"",  # body: only the collector reads it
    remote_address="203.0.113.7",  # the connection's address
    request=framework_request,  # optional: what authorize and identify get
    actor=None,  # optional: the actor for the access log
)
res.status, res.headers, res.body  # int, [(name, value)], bytes
```

- `headers` is a list of `(name, value)` pairs (a mapping works too).
  Names are case-insensitive; lines with the same name are joined with
  `, ` in order, so repeated `X-Forwarded-For` lines become one list, and a
  value loses leading and trailing white space, as the web `Headers` class
  does. `X-Forwarded-For` is never read without `trustProxy`. The response
  headers are lower-case names.
- The paths are the TypeScript ones under `basePath` (default `/zw`):
  `GET /api/v1/meta`, `/api/v1/stats` and `/api/v1/access-log` (JSON, or
  CSV with `format=csv` where the profile allows it, with formulas
  defused), `POST /collect`, and the dashboard's page, `dashboard.js`,
  `theme.css` and the redirect from `basePath`. Status codes, error
  bodies, `Retry-After`, `Cache-Control`, `ETag`, the CSP and the CORS
  headers are the same as TypeScript's; `tests/test_http_parity.py` replays
  about 220 requests recorded from the TypeScript handler (see below).
- `authorize(request, action)` is called for `view` (meta and stats) and
  `audit` or `admin` (access log), and only `True` allows. Without it
  nothing is allowed. It gets `request` if given, else an `HttpRequest`
  (`method`, `path`, `query`, `headers` with lower-case names, `body`).
  `identify(request)` names the actor in the access log, and
  `collector.rateLimitKey(request, ctx)` gets the same object plus a
  `HandlerContext`. An exception in any of them is a 500 without detail.
  `maxPeriodDays` is enforced here, as in TypeScript.
- The collector is public (not behind `authorize`) and works as in
  TypeScript: origins, the media types `text/plain` and `application/json`,
  `bodyLimit` (default 1024 bytes, at most 65536), the route-template
  rule and `collector.routes`, and a rate limit per client address (or per
  `rateLimitKey`, with `rateLimitPerAddress` as a ceiling per address), in
  memory and per process. A dropped beacon is counted in
  `collector_rejected` (meta) and nothing of it is kept.
- The dashboard bundle is read from the generated `_assets` on first use
  and served with `ETag` and `Cache-Control: no-cache`; without it
  (`scripts/sdk-assets.sh` was not run) the answer is a 500
  `dashboard_missing`. A closed `Zaehlwerk` answers 503.
- `handle` never raises.

`zaehlwerk.http.gateway` has two wrappers that translate a server's request
and back, with no dependency and no behaviour of their own:
`wsgi_app(zw)` and `asgi_app(zw)` (which runs the synchronous handler in a
worker thread). They pass the full path, `basePath` included, so mount them
where the server sends it unchanged (usually the root). They serve the
dashboard, the API and the collector only; the adapters below also record
views.
Paths are matched as sent, so `%2F` must stay encoded: the WSGI wrapper uses
`RAW_URI` or `REQUEST_URI` when the server sets one, else the decoded
`PATH_INFO` (a difference from TypeScript); the ASGI wrapper uses `raw_path`
with `root_path` in front.

## Framework adapters

Each adapter is one entry point over `Zaehlwerk.handle` and `record`, and
holds no behaviour ([decision 0005](../docs/decisions/0005-framework-agnostic-core.md)):
it serves `basePath` (the API, the collector and the dashboard), records
every other request once the host's handler has answered, with the
router's route template, and lets `track()` find its request. `authorize`,
`identify` and `collector.rateLimitKey` get the framework's own request
object. The guide page [Using the Python SDK](../docs/guide/python.md) has
the set-up for each.

| Extra | Module | Wiring | Template from |
|---|---|---|---|
| `zaehlwerk[fastapi]`, `zaehlwerk[starlette]` | `zaehlwerk.starlette` | `app.add_middleware(ZaehlwerkMiddleware, zw=zw)` | The route (and the mounts above it) that answered, read from the router |
| `zaehlwerk[django]` | `zaehlwerk.django` | `"zaehlwerk.django.ZaehlwerkMiddleware"` in `MIDDLEWARE`, `ZAEHLWERK = zw` (or its dotted path) in the settings | `request.resolver_match.route` |
| `zaehlwerk[flask]` | `zaehlwerk.flask` | `init_app(app, zw)` | `request.url_rule.rule` |

- A framework is never a dependency of `zaehlwerk`: the extra installs it,
  and an adapter imports it when it is used. Without it the adapter raises
  `ImportError` naming the extra.
- Templates: `{id:int}`, `<int:id>` and `<id>` become `:id`; a `path`
  converter (`{rest:path}`, `<path:rest>`) becomes `*`. A Django `re_path`
  is a template only when it is literal text and named groups. A request no
  route answered has no template and is not recorded.
- The Starlette adapter runs `handle` and `record` in a worker thread. The
  framework's request given to `authorize` is built on the ASGI scope
  without a body, so it can be read for headers, the user and the session
  but not for its body.
- `track()` finds the request through `with_request`, which the adapter
  sets for the time of the request (a context variable, so it also holds in
  a threaded endpoint).
- Tests: `tests/test_adapter_*.py` run each adapter through its framework's
  test client (the dashboard, a stats query behind `authorize`, the
  collector, the forwarded headers, templates and `track()`), with the
  checks shared in `tests/adapter_support.py`.

`tests/fixtures/ts_http.json` is generated: run
`tests/fixtures/regen-ts-http.sh` (after `cd ts && npm ci`), which builds
the dashboard bundle and rewrites it from the TypeScript handler.

## Differences from TypeScript

- A number must be a Python `int`: `k=5.0` is refused with
  `ZaehlwerkConfigError`, where TypeScript accepts `5.0` because it is the
  integer 5. `bool` is refused too.
- Text that cannot be encoded as UTF-8 (a lone surrogate) is refused with
  `ZaehlwerkConfigError`.
- A route to exclude may be a compiled `re.Pattern`, written as
  `/pattern/` (plus `i`), as JavaScript writes a `RegExp`.
- The jobs run on threads, not as a promise: `run_jobs()` blocks until done,
  and the scheduler and the overdue check use a thread each (see Jobs).
- `handle` has no request URL: the page's own host for the collector's
  origin check comes from the `Host` header (and, behind a trusted proxy,
  `X-Forwarded-Host`), where TypeScript also has the URL's host, which an
  adapter takes from the same header. A path is matched as sent.
- `identify(request)`, `country(ip)`, `views(record)` and `onAccess(entry)`
  are plain callables that return a value; they are not awaited.
- `ask` blocks and returns a dict (the answer's JSON); a question's numbers
  are Python numbers, so `{"x": 1.0}` is logged as `{"x":1}`, as
  `JSON.stringify` writes it.

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
uv sync
uv run ruff check && uv run ruff format --check
uv run mypy
uv run pytest
../scripts/python-dist.sh  # builds and checks the sdist and the wheel
```

Set `ZW_TEST_PG_URL` (for example `postgres://postgres@localhost/postgres`)
to run the storage tests and the scenarios on PostgreSQL as well; each run
uses its own schema and drops it.

`make check` at the repository root runs these steps when `uv` is installed.
`make check` also builds the sdist and the wheel and checks them
(`scripts/python-dist.sh`): they carry the generated files and the licence,
declare no required dependency and work in an empty environment. Releasing
is described in [Releasing](../docs/RELEASING.md#python-package).
The tests run every case in `spec/compliance/` and compare the annex with
the TypeScript snapshots, and run `spec/scenarios/` (below).

## Scenarios

`tests/scenario_runner.py` runs every file in `spec/scenarios/` once per
listed profile, on SQLite and, with `ZW_TEST_PG_URL`, on PostgreSQL. It runs
`view` (through `record`), `track`, `run` (through `run_jobs`), `query`
(through `ask`), `configure`, `scan` and `expect` of tables and warnings.
`collect` posts a beacon to `handle` and `expect.meta` reads
`/api/v1/meta`. Every scenario passes, so there is no pending list. The
runner calls `run_jobs()` for a `run` step and `idle()` after every step.

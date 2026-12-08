# zaehlwerk (Python)

The Python SDK of Zählwerk. It is being ported from the TypeScript SDK.
Today it validates configuration, writes the compliance description and
records views and events into SQLite or PostgreSQL with the same rows as
TypeScript. It has no jobs (rollup, day close, retention), queries, HTTP
handler or framework adapters yet. The ground rules are in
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
- `jobs` is validated, but nothing runs yet: day close, rollup and retention
  come with #136, queries with #137 and the HTTP handler with #138.

`aliases` in `profiles.json` follows the spec change in #156 (J1), which
adds `aliases: { internal-betrvg: workforce }` to `spec/profiles.yaml`. The
code works with and without that key, so it needs no change when #156
merges.

## Differences from TypeScript

- A number must be a Python `int`: `k=5.0` is refused with
  `ZaehlwerkConfigError`, where TypeScript accepts `5.0` because it is the
  integer 5. `bool` is refused too.
- Text that cannot be encoded as UTF-8 (a lone surrogate) is refused with
  `ZaehlwerkConfigError`.
- A route to exclude may be a compiled `re.Pattern`, written as
  `/pattern/` (plus `i`), as JavaScript writes a `RegExp`.
- `identify(request)`, `country(ip)` and `views(record)` are plain callables
  that return a value; they are not awaited.
- A props key `__proto__` is stored here; the TypeScript SDK silently drops
  it, because assigning a primitive to `__proto__` does nothing there.

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
uv sync
uv run ruff check && uv run ruff format --check
uv run mypy
uv run pytest
```

Set `ZW_TEST_PG_URL` (for example `postgres://postgres@localhost/postgres`)
to run the storage tests and the scenarios on PostgreSQL as well; each run
uses its own schema and drops it.

`make check` at the repository root runs these steps when `uv` is installed.
The tests run every case in `spec/compliance/` and compare the annex with
the TypeScript snapshots, and run `spec/scenarios/` (below).

## Scenarios

`tests/scenario_runner.py` runs every file in `spec/scenarios/` once per
listed profile, on SQLite and, with `ZW_TEST_PG_URL`, on PostgreSQL. It runs
`view` (through `record`), `track`, `configure`, `scan` and `expect` of
tables and warnings. The scenarios that also need jobs, queries or the HTTP
handler are on `PENDING` in `tests/test_scenarios.py`, each with the issue
that adds what it needs (#136 jobs, #137 queries, #138 HTTP). A pending
scenario must still fail, so one that starts passing fails the run until it
is taken off the list. Passing today: Z02, Z09, Z11 (`views`) and Z12.

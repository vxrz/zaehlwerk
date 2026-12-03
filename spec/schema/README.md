# Schema

The tables from the spec section "Storage, rollups and retention", as
migrations per dialect. The format, the `{{prefix}}` placeholder, the
statement splitting and the idempotency rules are the same as
Laufzettel's: see `spec/schema/README.md` in the Laufzettel repository.
Decisions behind the choices here: `docs/decisions/0003-storage-and-laufzettel-dependency.md`.

Differences from Laufzettel: the default prefix is `zw_`, and a host
must give Zählwerk and Laufzettel different prefixes. Migrations are
named `NNNN_zw_name.sql` (the `zw_` infix keeps their `meta` rows apart
from Laufzettel's) and record themselves in `{{prefix}}meta` as
`migration/<name>`, for example `migration/0001_zw_init`.

Conventions: times are integer milliseconds UTC (`INTEGER` in SQLite,
`BIGINT` in Postgres); JSON is `TEXT`; no `CHECK` constraints and no
foreign keys.

## Tables

Names below omit the prefix.

| Table | Holds |
|---|---|
| `events` | One row per raw event: `ts`, `app`, `kind`, `name`, `props` (JSON or `NULL`), `visitor`, `referrer_host`, `country` (all nullable), `device`. Index on `(app, ts)` |
| `salt` | One 32-byte salt per UTC day (`day` is `YYYY-MM-DD`) |
| `rollup_hour` | Event counts per `app`, hour `bucket` (ms, start of hour) and dimensions |
| `rollup_day` | Event counts and distinct `visitors` per `app`, `day` and dimensions |
| `access_log` | Who asked which question: `at`, `app`, `actor`, `action`, `question` (JSON). Index on `(app, at)` |
| `meta` | Small named values; `migration/<file>` rows record applied migrations |

Rollup dimensions (`kind`, `name`, `props`, `referrer_host`, `country`,
`device`) are `NOT NULL DEFAULT ''`: an empty string means "none", so
the dimensions form the primary key and rollups can be written as
upserts. `props` holds canonical JSON (keys sorted) of the allow-listed
props, or `''`.

`rollup_day.grouping` is `''` for full-grain rows, or the names of the
dimensions a row groups by, so exact distinct visitors can be stored per
breakdown. `visitors` is nullable (profiles without a visitor hash).

The `pg` driver returns `BIGINT` columns (`ts`, `bucket`, `events`,
`visitors`, `at`, `id`, ...) as strings. Readers of the Postgres store
(the query layer and the jobs) must convert them to numbers.

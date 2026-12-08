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

Migrations are additive and each is applied once, in name order, in one
transaction, so a statement such as `ALTER TABLE ... ADD COLUMN` needs no
guard: `0002_zw_access_log_outcome` adds the nullable `access_log.outcome`
column and leaves existing rows at `NULL`. MySQL is the exception; see
below.

Every dialect has the same migrations, by name: `sqlite/`, `postgres/`
and `mysql/`.

Conventions: times are integer milliseconds UTC (`INTEGER` in SQLite,
`BIGINT` in Postgres and MySQL); JSON is `TEXT`; no `CHECK` constraints
and no foreign keys.

## Tables

Names below omit the prefix.

| Table | Holds |
|---|---|
| `events` | One row per raw event: `ts`, `app`, `kind`, `name`, `props` (JSON or `NULL`), `visitor`, `referrer_host`, `country` (all nullable), `device`. Index on `(app, ts)` |
| `salt` | One 32-byte salt per UTC day (`day` is `YYYY-MM-DD`) |
| `rollup_hour` | Event counts per `app`, hour `bucket` (ms, start of hour) and dimensions |
| `rollup_day` | Event counts and distinct `visitors` per `app`, `day` and dimensions |
| `access_log` | Who asked which question: `at`, `app`, `actor`, `action`, `question` (JSON) and, from migration `0002_zw_access_log_outcome`, `outcome` (`answered` or the refusal code; `NULL` for rows written before it). Index on `(app, at)` |
| `meta` | Small named values; `migration/<file>` rows record applied migrations, `job/rollup_hour/last` and `job/day_close/last` the jobs' progress |

Rollup dimensions (`kind`, `name`, `props`, `referrer_host`, `country`,
`device`) are `NOT NULL DEFAULT ''`: an empty string means "none", so
the dimensions form the primary key and rollups can be written as
upserts. `props` holds canonical JSON (keys sorted) of the allow-listed
props, or `''`.

`rollup_day.grouping` names the dimensions a row groups by, sorted in
byte order and joined with `,` (for example `device,kind,name`); `''` is the day's
total. Possible members: `country`, `device`, `kind`, `module.<depth>`,
`name`, `referrer_host` and `prop.<key>`. `module.<depth>` (for example
`module.1`) only appears with `kind` (its rows are views, `kind` =
`view`) and never with `name`; its value, the route's module at that
depth, is stored in the `name` column (decision 0008). Columns outside the grouping hold
`''`; for `prop.<key>` members, `props` holds canonical JSON of just
those keys; a prop value that is not a string is a dimension value as
its JSON text (`3`, `false`). The day-close job stores each such key with
its dimension value as a JSON string (`{"n":"3"}`), so `3` and `"3"`
are one row, and leaves out a key that is absent or empty (its value is
`''`). `kind` is a member like the others, with or without `name` (`route` is `kind` = `view` and `name`); days closed before `kind` could stand alone have no `kind`-only rows and answer as empty. The
day-close job writes one set of rows per grouping of up
to four dimensions the profile allows, so the query layer can read exact
distinct visitors for any question (spec section "Query layer and API",
"Day-cells"). `visitors` is nullable (profiles without a visitor hash).

The `pg` driver returns `BIGINT` columns (`ts`, `bucket`, `events`,
`visitors`, `at`, `id`, ...) as strings. Readers of the Postgres store
(the query layer and the jobs) must convert them to numbers.

## MySQL and MariaDB

`mysql/` serves MySQL 8.0.17+ and MariaDB 10.6+ (decision 0019).
Differences from the other two:

- A second placeholder, `{{collation}}`, is filled at migration time
  with `utf8mb4_0900_bin` (MySQL) or `utf8mb4_nopad_bin` (MariaDB), a
  binary collation that does not pad. Every table is `ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4 COLLATE={{collation}}`.
- MySQL commits DDL at once, so a migration is not one transaction.
  Every statement must be safe to run again: `CREATE TABLE IF NOT
  EXISTS` with its indexes inline, and the marker row written with `ON
  DUPLICATE KEY UPDATE name = name`. An `ALTER TABLE ... ADD COLUMN` or
  `ADD INDEX` needs no guard: the migrator takes errors 1060 (duplicate
  column) and 1061 (duplicate key name) as already applied. So a column
  or index the host already created with the same name is accepted as
  it is, whatever its definition.
- Keys are at most 3072 bytes, so no key may cover a `TEXT` column.
  `app` is `VARCHAR(64)`, `day` `VARCHAR(10)`, `meta.name`
  `VARCHAR(255)`. The rollup tables have an `id` primary key and are
  unique on `(app, bucket or day, dims_key)`, where `dims_key` is a
  stored generated SHA-256 of the dimensions, each prefixed with its
  length.
- A `TEXT` default is an expression: `DEFAULT ('')`.
- `grouping` is a reserved word in MySQL and is written `` `grouping` ``.
- The migration stamp is `TIMESTAMPDIFF(MICROSECOND, '1970-01-01
  00:00:00', UTC_TIMESTAMP(3)) DIV 1000`.

`mysql2` returns `BIGINT` as numbers by default and binary columns as a
`Buffer`.

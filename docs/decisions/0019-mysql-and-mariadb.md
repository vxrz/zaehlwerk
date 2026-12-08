# 19. MySQL and MariaDB as a third dialect

- Date: 2026-12-08
- Issue: #125

## Context
Hosts that already run MySQL or MariaDB want Zählwerk's tables in that
database. The store was written for SQLite and PostgreSQL: `ON CONFLICT`
upserts, unique keys over unbounded `TEXT` columns, `CAST(… AS BIGINT)`,
the column name `grouping`, and a migrator that runs each migration in
one transaction. MySQL differs in each of these, and in two quieter
ways: its usual binary collation `utf8mb4_bin` pads, so `'a'` and `'a '`
compare equal and would merge in a key or a group, and it commits DDL
at once.

## Decision
- **Versions.** MySQL 8.0.17 or later and MariaDB 10.6 or later,
  InnoDB only. 8.0.17 is the first MySQL with `utf8mb4_0900_bin`; 10.6
  is the oldest MariaDB still maintained. Tested on MySQL 8.0 and
  MariaDB 10.11; the CI also runs MySQL 8.4.
- **Asynchronous only.** The `mysql` dialect runs over an asynchronous
  executor; `{ sync, dialect: 'mysql' }` is refused at startup.
- **One portable path, small overrides.** The store and jobs keep one
  set of statements. The `mysql` dialect replaces only those that cannot
  be written portably: upserts become `INSERT … ON DUPLICATE KEY UPDATE`
  with `VALUES(col)` (deprecated since MySQL 8.0.20 but the only form
  both servers accept), "do nothing" becomes `ON DUPLICATE KEY UPDATE
  name = name`, casts use `SIGNED` and `CHAR`, `grouping` is quoted with
  backticks, and `INSERT … SELECT` without a table uses `FROM DUAL`.
- **Collation.** Every table is `utf8mb4` with a binary collation that
  does not pad: `utf8mb4_0900_bin` on MySQL, `utf8mb4_nopad_bin` on
  MariaDB. The migrator fills the `{{collation}}` placeholder with the
  first of the two the server has, and refuses a server with neither.
- **Text and key lengths.** InnoDB keys are at most 3072 bytes, and the
  dimensions are unbounded. The rollup tables therefore keep an
  `AUTO_INCREMENT` primary key and are unique on `(app, bucket or day,
  dims_key)`, where `dims_key` is a stored generated `BINARY(32)`
  SHA-256 over the dimensions, each prefixed with its byte length, so
  no two different tuples share an input. `app` is `VARCHAR(64)`, the
  longest id the config allows; `day` is `VARCHAR(10)`; names and props
  are `MEDIUMTEXT`, other text `TEXT`. A `TEXT` default is written as an
  expression, `DEFAULT ('')`.
- **Integers.** Times and counts are `BIGINT`, as in PostgreSQL. The
  migration stamp is `TIMESTAMPDIFF(MICROSECOND, '1970-01-01',
  UTC_TIMESTAMP(3)) DIV 1000`, exact and independent of the session time
  zone.
- **Transactions.** `tx` uses `READ COMMITTED`, as PostgreSQL does by
  default (with binary logging this needs `binlog_format` `ROW` or
  `MIXED`, the defaults; `STATEMENT` fails writes with error 1665): after waiting for a row lock, a statement sees what the other
  transaction committed. This keeps the salt rule (lock the day-close
  marker, then insert only while the day is open) and the day-close
  claim correct without dialect-specific code.
- **Affected rows.** `changes` counts matched rows, as SQLite and
  PostgreSQL do. The `mysql2` executor reads them from the server's
  `Rows matched` info, whatever the connection's `FOUND_ROWS` flag.
- **Leases.** The PostgreSQL and SQLite lease is one conditional upsert
  judged by its affected rows, which MySQL counts differently (1 insert,
  2 update, 0 unchanged, and affected by `FOUND_ROWS`). On MySQL the row
  is first created if missing (`ON DUPLICATE KEY UPDATE name = name`),
  then taken by `UPDATE … WHERE expires_at IS NULL OR expires_at <= now`;
  the row lock makes concurrent callers wait and re-read, so one wins.
- **Migrator.** DDL commits at once, so a migration cannot be rolled
  back. The migrator runs all migrations on one connection under the
  named lock `zaehlwerk/<prefix>migrate` (`GET_LOCK`, 60 s), takes error
  1060 (duplicate column) and 1061 (duplicate key name) as a statement
  that an interrupted earlier run already applied, and expects every
  MySQL migration to be safe to run again (`CREATE TABLE IF NOT EXISTS`,
  indexes inline in `CREATE TABLE`, marker rows with `ON DUPLICATE KEY
  UPDATE`).
- **Driver.** `mysql2` is an optional peer dependency. Statements with
  parameters run as prepared statements; statements without run over the
  text protocol, because not all DDL and transaction statements can be
  prepared. Client-side interpolation is never used.

## Alternatives considered
- `utf8mb4_bin`: pads trailing spaces, so distinct values merge.
- Prefix indexes on the text columns: not unique over the full value.
- `INSERT … AS new ON DUPLICATE KEY UPDATE col = new.col`: MySQL 8.0.19
  and later only; MariaDB does not accept it.
- `INSERT IGNORE`: turns every error into a warning, not only duplicates.
- `REPEATABLE READ` (MySQL's default): whether a read after a lock wait
  sees the other transaction's commit would depend on InnoDB's snapshot
  timing; `READ COMMITTED` behaves as PostgreSQL, where the rules are
  tested.
- A synchronous MySQL executor: Node.js has no blocking MySQL client in
  common use.
- Rewriting the whole store per dialect: most statements are portable,
  and a second copy would drift.

## Consequences
- Each new migration needs a MySQL version in `spec/schema/mysql/` with
  the same name, safe to run twice; a test checks that every dialect has
  the same migrations.
- A new upsert, cast or use of `grouping` needs its MySQL form next to
  the portable one.
- A new rollup dimension changes the expression of the generated
  `dims_key`. Changing a stored generated column rebuilds the table, so
  that migration takes as long as copying the rollup table and locks it
  meanwhile; the new column must also be part of the hash, or rows that
  differ only in it would collide.
- `VALUES()` in upserts logs a deprecation warning on MySQL 8.0.20 and
  later; it is replaced once MariaDB accepts the row-alias form or
  support for older servers ends.
- `jobs: laufzettel(lz)` cannot share a MySQL database, because
  Laufzettel stores in SQLite or PostgreSQL only.
- The SDKs in other languages add the dialect in their own tasks.

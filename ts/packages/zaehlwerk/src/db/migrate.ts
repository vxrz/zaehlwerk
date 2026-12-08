import { StoreError, validatePrefix } from './prefix.js';
import type { AsyncExecutor, SyncExecutor } from './types.js';

export interface Migration {
  /** File name without `.sql`, for example `0001_zw_init`. */
  name: string;
  /** SQL with `{{prefix}}` placeholders. */
  sql: string;
}

export interface MigrateOptions {
  /**
   * Values for `{{name}}` placeholders besides `{{prefix}}`, for example the
   * MySQL `{{collation}}`; each must match `[A-Za-z0-9_]+`.
   */
  vars?: Readonly<Record<string, string>>;
  /**
   * MySQL and MariaDB commit DDL at once, so a migration is not one
   * transaction there. With `mysql`, the migrations run on one connection
   * under the named lock `zaehlwerk/<prefix>migrate` (so concurrent
   * migrators wait for each other), and a statement failing with
   * "duplicate column" (1060) or "duplicate key name" (1061) is taken as
   * applied by an earlier run that stopped before its migration row.
   */
  mysql?: boolean;
}

/** Splits on a `;` at the end of a line and drops comment-only chunks. */
export function splitStatements(sql: string): string[] {
  return sql
    .split(/;[ \t]*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.replace(/^\s*--.*$/gm, '').trim() !== '');
}

function prepare(
  prefix: string,
  migrations: readonly Migration[],
  vars: Readonly<Record<string, string>> = {},
) {
  validatePrefix(prefix);
  for (const [k, v] of Object.entries(vars)) {
    if (!/^[A-Za-z0-9_]+$/.test(k) || !/^[A-Za-z0-9_]+$/.test(v)) {
      throw new StoreError('invalid_migration', `bad migration value ${k}`);
    }
  }
  const sorted = [...migrations].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const m of sorted) {
    if (!/^[A-Za-z0-9_.-]+$/.test(m.name)) {
      throw new StoreError('invalid_migration', `bad migration name ${m.name}`);
    }
  }
  const list = (m: Migration) => {
    let sql = m.sql.replaceAll('{{prefix}}', prefix);
    for (const [k, v] of Object.entries(vars))
      sql = sql.replaceAll(`{{${k}}}`, v);
    return splitStatements(sql);
  };
  return { sorted, list, metaSql: `SELECT name FROM ${prefix}meta` };
}

type DbError = { code?: unknown; errno?: unknown; message?: unknown } | null;

/**
 * SQLite "no such table", Postgres SQLSTATE 42P01 (undefined_table) or
 * MySQL error 1146 (ER_NO_SUCH_TABLE).
 */
function isMissingTable(err: unknown): boolean {
  const e = err as DbError | undefined;
  return (
    e?.code === '42P01' ||
    e?.code === 'ER_NO_SUCH_TABLE' ||
    e?.errno === 1146 ||
    (typeof e?.message === 'string' && e.message.includes('no such table'))
  );
}

/** MySQL 1060 (duplicate column name) or 1061 (duplicate key name). */
function isAlreadyApplied(err: unknown): boolean {
  const e = err as DbError | undefined;
  return e?.errno === 1060 || e?.errno === 1061;
}

/**
 * Applies the migrations whose `migration/<name>` row is missing from
 * `<prefix>meta`, in name order, each in one transaction. Returns the
 * names applied. Each migration records itself (see spec/schema/README.md).
 */
export function migrateSync(
  db: SyncExecutor,
  prefix: string,
  migrations: readonly Migration[],
): string[] {
  const { sorted, list, metaSql } = prepare(prefix, migrations);
  const applied: string[] = [];
  for (const m of sorted) {
    let done: Set<string>;
    try {
      done = new Set(db.all<{ name: string }>(metaSql).map((r) => r.name));
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      done = new Set(); // meta does not exist yet
    }
    if (done.has(`migration/${m.name}`)) continue;
    db.tx(() => {
      for (const stmt of list(m)) db.run(stmt);
    });
    applied.push(m.name);
  }
  return applied;
}

/** Async twin of {@link migrateSync}. */
export async function migrateAsync(
  db: AsyncExecutor,
  prefix: string,
  migrations: readonly Migration[],
  opts: MigrateOptions = {},
): Promise<string[]> {
  const { sorted, list, metaSql } = prepare(prefix, migrations, opts.vars);
  if (opts.mysql === true)
    return migrateMysql(db, prefix, sorted, list, metaSql);
  const applied: string[] = [];
  for (const m of sorted) {
    let done: Set<string>;
    try {
      done = new Set(
        (await db.all<{ name: string }>(metaSql)).map((r) => r.name),
      );
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      done = new Set();
    }
    if (done.has(`migration/${m.name}`)) continue;
    await db.tx(async (tx) => {
      for (const stmt of list(m)) await tx.run(stmt);
    });
    applied.push(m.name);
  }
  return applied;
}

const LOCK_WAIT_SECONDS = 60;

/** See {@link MigrateOptions.mysql}. */
function migrateMysql(
  db: AsyncExecutor,
  prefix: string,
  sorted: readonly Migration[],
  list: (m: Migration) => string[],
  metaSql: string,
): Promise<string[]> {
  const lock = `zaehlwerk/${prefix}migrate`;
  // `tx` only pins one connection, which holds the session's named lock;
  // the first DDL statement commits the transaction anyway.
  return db.tx(async (conn) => {
    const got = await conn.get<{ ok: unknown }>('SELECT GET_LOCK(?, ?) AS ok', [
      lock,
      LOCK_WAIT_SECONDS,
    ]);
    if (Number(got?.ok) !== 1) {
      throw new Error(
        `migrate: could not take the lock ${lock} within ${String(LOCK_WAIT_SECONDS)} s`,
      );
    }
    try {
      const applied: string[] = [];
      for (const m of sorted) {
        let done: Set<string>;
        try {
          done = new Set(
            (await conn.all<{ name: string }>(metaSql)).map((r) => r.name),
          );
        } catch (err) {
          if (!isMissingTable(err)) throw err;
          done = new Set();
        }
        if (done.has(`migration/${m.name}`)) continue;
        for (const stmt of list(m)) {
          try {
            await conn.run(stmt);
          } catch (err) {
            if (!isAlreadyApplied(err)) throw err;
          }
        }
        applied.push(m.name);
      }
      return applied;
    } finally {
      try {
        await conn.get('SELECT RELEASE_LOCK(?) AS ok', [lock]);
      } catch {
        // a lost connection releases the lock too; keep the first error
      }
    }
  });
}

import { isMysql2, mysqlAsync } from './mysql.js';
import type {
  MysqlCallbackLike,
  MysqlConnectionLike,
  MysqlPoolLike,
} from './mysql.js';
import { pgAsync } from './pg.js';
import type { PgPoolLike, PgQueryable } from './pg.js';
import { sqliteSync } from './sqlite.js';
import type { SqliteDatabaseLike } from './sqlite.js';
import type { AsyncExecutor, SyncExecutor } from './types.js';

export { isMysql2 } from './mysql.js';
export type { AsyncExecutor, Param, RunResult, SyncExecutor } from './types.js';

/** A custom executor; wrapped because sync and async look the same. */
export type CustomExecutor = { sync: SyncExecutor } | { async: AsyncExecutor };

const fn = (v: unknown, key: string): boolean =>
  typeof (v as Record<string, unknown> | null)?.[key] === 'function';

const isExecutor = (v: unknown): boolean =>
  ['run', 'get', 'all', 'tx'].every((k) => fn(v, k));

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v !== 'object' && typeof v !== 'function') return typeof v;
  const name = (v as { constructor?: { name?: string } }).constructor?.name;
  return name && name !== 'Object' ? name : 'an object';
}

/**
 * Turns the host's database handle into an executor.
 *
 * Recognised: `node:sqlite` DatabaseSync and better-sqlite3 (sync), a
 * `pg` Pool, Client or PoolClient (async), a `mysql2` Pool or Connection
 * (async, either API), and custom executors given as `{ sync }` or
 * `{ async }`. Detection is structural, nothing is imported:
 * - SQLite: `prepare` and `exec` are functions;
 * - mysql2: `execute` and `query` are functions and so is `getConnection`
 *   (Pool) or `beginTransaction` (Connection);
 * - pg: `query` is a function and so is `connect` (Pool, Client) or
 *   `release` (PoolClient); a numeric `totalCount`, `idleCount` or
 *   `waitingCount` marks a Pool (anything else with `connect` is refused).
 */
export function toExecutor(
  database: SqliteDatabaseLike | { sync: SyncExecutor },
): SyncExecutor;
export function toExecutor(
  database:
    | PgPoolLike
    | PgQueryable
    | MysqlPoolLike
    | MysqlConnectionLike
    | MysqlCallbackLike
    | { async: AsyncExecutor },
): AsyncExecutor;
export function toExecutor(database: unknown): SyncExecutor | AsyncExecutor {
  const db = database as Record<string, unknown> | null;
  if (db !== null && typeof db === 'object') {
    if ('sync' in db || 'async' in db) {
      const key = 'sync' in db ? 'sync' : 'async';
      if (!isExecutor(db[key])) {
        throw new TypeError(
          `toExecutor: { ${key} } must hold an executor with run, get, all and tx, got ${describe(db[key])}`,
        );
      }
      return db[key] as SyncExecutor | AsyncExecutor;
    }
    if (fn(db, 'prepare') && fn(db, 'exec')) {
      return sqliteSync(db as unknown as SqliteDatabaseLike);
    }
    // before pg: a mysql2 connection also has `connect` and `release`
    if (isMysql2(db)) {
      return mysqlAsync(db as unknown as MysqlPoolLike);
    }
    if (fn(db, 'query') && (fn(db, 'connect') || fn(db, 'release'))) {
      return pgAsync(db as unknown as PgPoolLike | PgQueryable);
    }
  }
  throw new TypeError(
    `toExecutor: unsupported database (got ${describe(database)}). Pass a node:sqlite DatabaseSync, a better-sqlite3 Database, a pg Pool or Client, a mysql2 Pool or Connection, or a custom executor as { sync } or { async }.`,
  );
}

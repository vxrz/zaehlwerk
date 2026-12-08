import type { AsyncExecutor, Param, RunResult } from './types.js';

/** What `mysql2/promise` returns for a statement without a result set. */
interface ResultHeader {
  affectedRows: number;
  info?: string;
}

/** A bound value as this executor hands it to `mysql2`. */
export type MysqlValue = string | number | boolean | null | Buffer;

/** Something that runs statements: a `mysql2/promise` Pool or Connection. */
export interface MysqlQueryable {
  /** Prepared statement with bound parameters (binary protocol). */
  execute(sql: string, values: MysqlValue[]): Promise<[unknown, unknown]>;
  /** Text protocol; used here only for statements without parameters. */
  query(sql: string): Promise<[unknown, unknown]>;
}

export interface MysqlConnectionLike extends MysqlQueryable {
  release?(): void;
  destroy?(): void;
}

/** A `mysql2/promise` Pool, typed structurally. */
export interface MysqlPoolLike extends MysqlQueryable {
  getConnection(): Promise<MysqlConnectionLike>;
}

/** A callback-style `mysql2` Pool or Connection; `promise()` wraps it. */
export interface MysqlCallbackLike {
  promise(): MysqlPoolLike | MysqlConnectionLike;
}

const fn = (v: unknown, key: string): boolean =>
  typeof (v as Record<string, unknown> | null)?.[key] === 'function';

/**
 * Whether `v` looks like a `mysql2` Pool, PoolConnection or Connection
 * (either API). `pg` has no `execute`, so the two cannot be confused.
 */
export function isMysql2(v: unknown): boolean {
  return (
    fn(v, 'execute') &&
    fn(v, 'query') &&
    (fn(v, 'getConnection') || fn(v, 'beginTransaction'))
  );
}

function values(params: readonly Param[]): MysqlValue[] {
  return params.map((p) => {
    if (typeof p === 'bigint') return p.toString();
    if (p instanceof Uint8Array && !Buffer.isBuffer(p)) return Buffer.from(p);
    return p;
  });
}

const MATCHED = /Rows matched:\s*(\d+)/;

/**
 * Rows an INSERT, UPDATE or DELETE affected, as SQLite and PostgreSQL
 * count them: an UPDATE counts every row it matched, also one it left
 * unchanged. MySQL reports matched rows in `info`, whatever the
 * connection's `FOUND_ROWS` flag says about `affectedRows`.
 */
export function changesOf(header: ResultHeader): number {
  const m = MATCHED.exec(header.info ?? '');
  return m === null ? header.affectedRows : Number(m[1]);
}

function over(q: MysqlQueryable) {
  // Statements without parameters go over the text protocol: DDL and
  // transaction control cannot all be prepared.
  const query = async (sql: string, params: readonly Param[] = []) =>
    (params.length === 0
      ? await q.query(sql)
      : await q.execute(sql, values(params)))[0];
  return {
    async run(sql: string, params?: readonly Param[]): Promise<RunResult> {
      return { changes: changesOf((await query(sql, params)) as ResultHeader) };
    },
    async get<T>(sql: string, params?: readonly Param[]) {
      return ((await query(sql, params)) as T[])[0];
    },
    async all<T>(sql: string, params?: readonly Param[]) {
      return (await query(sql, params)) as T[];
    },
  };
}

/**
 * A transaction on one connection; nested `tx` calls become savepoints.
 * Sibling `tx` calls run concurrently inside one transaction are not
 * supported: they share a savepoint name.
 */
function bound(conn: MysqlQueryable, depth: number): AsyncExecutor {
  return {
    ...over(conn),
    async tx<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T> {
      const sp = `zw_sp_${String(depth)}`;
      await conn.query(`SAVEPOINT ${sp}`);
      try {
        const r = await fn(bound(conn, depth + 1));
        await conn.query(`RELEASE SAVEPOINT ${sp}`);
        return r;
      } catch (err) {
        try {
          await conn.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        } catch {
          // the original failure is the one to report
        }
        throw err;
      }
    },
  };
}

async function transact<T>(
  conn: MysqlQueryable,
  fn: (tx: AsyncExecutor) => Promise<T>,
  onBroken?: () => void,
): Promise<T> {
  // READ COMMITTED, as PostgreSQL's default: a statement sees what was
  // committed before it started, also after waiting for a row lock.
  await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
  await conn.query('START TRANSACTION');
  try {
    const r = await fn(bound(conn, 0));
    await conn.query('COMMIT');
    return r;
  } catch (err) {
    try {
      await conn.query('ROLLBACK');
    } catch {
      // the connection is in an unknown state: a pooled one is discarded
      onBroken?.();
    }
    throw err;
  }
}

/**
 * Executor for `mysql2` (MySQL 8.0.17+ or MariaDB 10.6+). Given a Pool,
 * statements outside `tx` use any pooled connection and `tx` checks out one
 * connection for the whole transaction. Given a single Connection,
 * everything runs on it (do not run two `tx` at once). A callback-style
 * Pool or Connection is used through its `promise()` wrapper.
 *
 * Statements with parameters run as prepared statements, so values are
 * never spliced into SQL text. BIGINT columns come back as the driver
 * returns them (numbers by default), binary columns as a `Buffer`.
 */
export function mysqlAsync(
  db: MysqlPoolLike | MysqlConnectionLike | MysqlCallbackLike,
): AsyncExecutor {
  const target = (
    fn(db, 'promise') ? (db as MysqlCallbackLike).promise() : db
  ) as MysqlPoolLike | MysqlConnectionLike;
  const isPool = fn(target, 'getConnection');
  if (!isMysql2(target)) {
    throw new TypeError(
      'mysqlAsync: expected a mysql2 Pool or Connection (with execute, query and getConnection or beginTransaction).',
    );
  }
  return {
    ...over(target),
    async tx<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T> {
      if (!isPool) return transact(target, fn);
      const conn = await (target as MysqlPoolLike).getConnection();
      const state = { broken: false };
      try {
        return await transact(conn, fn, () => {
          state.broken = true;
        });
      } finally {
        if (state.broken && conn.destroy) conn.destroy();
        else conn.release?.();
      }
    },
  };
}

import type { Param, RunResult, SyncExecutor } from './types.js';

/**
 * The part of `node:sqlite`'s DatabaseSync and better-sqlite3's Database
 * that the driver uses. Typed structurally so neither is imported.
 */
export interface SqliteDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: never[]): { changes: number | bigint };
    get(...params: never[]): unknown;
    all(...params: never[]): unknown[];
  };
}

type Bind = (...params: unknown[]) => unknown;

// better-sqlite3 rejects a plain Uint8Array; a Buffer works in both.
function bind(params: readonly Param[]): unknown[] {
  return params.map((p) =>
    p instanceof Uint8Array && !Buffer.isBuffer(p) ? Buffer.from(p) : p,
  );
}

// node:sqlite returns rows with a null prototype.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
function plain<T>(row: unknown): T {
  return { ...(row as object) } as T;
}

/* eslint-disable @typescript-eslint/no-unnecessary-type-parameters -- implements the generic SyncExecutor */
/**
 * Synchronous executor over `node:sqlite` or better-sqlite3. `tx` runs `fn`
 * in a transaction (nested calls are savepoints). `fn` must be synchronous:
 * if it returns a promise, the transaction is rolled back and `tx` throws.
 */
export function sqliteSync(db: SqliteDatabaseLike): SyncExecutor {
  let depth = 0;
  const call = (
    sql: string,
    method: 'run' | 'get' | 'all',
    p: readonly Param[],
  ) => (db.prepare(sql)[method] as unknown as Bind)(...bind(p));

  return {
    run(sql, params = []): RunResult {
      const r = call(sql, 'run', params) as { changes: number | bigint };
      return { changes: Number(r.changes) };
    },
    get<T>(sql: string, params: readonly Param[] = []) {
      const row = call(sql, 'get', params);
      return row === undefined || row === null ? undefined : plain<T>(row);
    },
    all<T>(sql: string, params: readonly Param[] = []) {
      return (call(sql, 'all', params) as unknown[]).map((r) => plain<T>(r));
    },
    tx<T>(fn: () => T): T {
      const savepoint = `zw_sp_${String(depth)}`;
      db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
      depth++;
      let result: T;
      try {
        result = fn();
        if (typeof (result as { then?: unknown } | null)?.then === 'function') {
          throw new TypeError(
            'tx: fn must be synchronous; it returned a promise. Use an async executor for async work.',
          );
        }
      } catch (err) {
        depth--;
        try {
          db.exec(
            depth === 0
              ? 'ROLLBACK'
              : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`,
          );
        } catch {
          // the original failure is the one to report
        }
        throw err;
      }
      depth--;
      try {
        db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
      } catch (err) {
        if (depth === 0) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // the original failure is the one to report
          }
        }
        throw err;
      }
      return result;
    },
  };
}

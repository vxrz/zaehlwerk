import type { AsyncExecutor, Param, SyncExecutor } from './types.js';

/**
 * An asynchronous SQLite executor for tests: what a host with an async
 * SQLite driver provides. It runs on one synchronous connection, so
 * transactions are plain BEGIN, COMMIT and savepoints on it, and top-level
 * ones queue one behind the other.
 */
export function sqliteAsync(db: SyncExecutor): AsyncExecutor {
  let queue: Promise<unknown> = Promise.resolve();
  function over(depth: number): AsyncExecutor {
    return {
      run: (sql, params) => Promise.resolve().then(() => db.run(sql, params)),
      get: <T>(sql: string, params?: readonly Param[]) =>
        Promise.resolve().then(() => db.get<T>(sql, params)),
      all: <T>(sql: string, params?: readonly Param[]) =>
        Promise.resolve().then(() => db.all<T>(sql, params)),
      tx<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T> {
        if (depth > 0) return run(fn);
        const result = queue.then(() => run(fn));
        queue = result.catch(() => undefined);
        return result;
      },
    };
    async function run<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T> {
      {
        const sp = `zw_sp_${String(depth)}`;
        db.run(depth === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
        try {
          const r = await fn(over(depth + 1));
          db.run(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
          return r;
        } catch (err) {
          if (depth === 0) db.run('ROLLBACK');
          else {
            db.run(`ROLLBACK TO ${sp}`);
            db.run(`RELEASE ${sp}`);
          }
          throw err;
        }
      }
    }
  }
  return over(0);
}

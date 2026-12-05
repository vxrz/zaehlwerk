import {
  MessageChannel,
  Worker,
  receiveMessageOnPort,
} from 'node:worker_threads';
import { rewritePlaceholders } from './pg.js';
import type { Param, RunResult, SyncExecutor } from './types.js';

interface Reply {
  rows?: unknown[];
  rowCount?: number;
  error?: { message: string; code?: string };
}

export interface PgSyncBridge extends SyncExecutor {
  /** Ends the connection and the worker. */
  close(): Promise<void>;
}

/**
 * A synchronous PostgreSQL executor for tests, which is what a host such
 * as Steward has to provide (spec, "SDK integration"): `?` placeholders,
 * int8 as a number or bigint, `run` returning the row count, `tx` with
 * savepoints for nested calls. No synchronous pg client exists in Node, so
 * one `pg` connection lives in a worker thread and the calling thread
 * blocks on `Atomics.wait` until the worker has answered. It is a test
 * helper, never shipped.
 */
export function pgSyncBridge(url: string, timeoutMs = 30_000): PgSyncBridge {
  const { port1, port2 } = new MessageChannel();
  const flag = new SharedArrayBuffer(4);
  const signal = new Int32Array(flag);
  const worker = new Worker(new URL('./pg-sync.worker.js', import.meta.url), {
    workerData: { url, reply: port2, flag },
    transferList: [port2],
  });
  worker.unref();
  port1.unref();
  let failed: Error | undefined;
  worker.on('error', (e: Error) => (failed = e));

  function call(sql: string, params: readonly Param[] = []): Reply {
    if (failed) throw failed;
    Atomics.store(signal, 0, 0);
    worker.postMessage({
      text: rewritePlaceholders(sql),
      values: [...params],
    });
    if (Atomics.wait(signal, 0, 0, timeoutMs) === 'timed-out') {
      // A late answer would put the next call out of step: give up.
      failed = new Error('pg-sync: no answer from the worker');
      throw failed;
    }
    const message = receiveMessageOnPort(port1);
    if (message === undefined) throw new Error('pg-sync: empty answer');
    const r = message.message as Reply;
    if (r.error) throw Object.assign(new Error(r.error.message), r.error);
    return r;
  }

  let depth = 0;
  return {
    run: (sql, params): RunResult => ({
      changes: call(sql, params).rowCount ?? 0,
    }),
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the SyncExecutor signature
    get: <T>(sql: string, params?: readonly Param[]) =>
      call(sql, params).rows?.[0] as T | undefined,
    all: <T>(sql: string, params?: readonly Param[]) =>
      (call(sql, params).rows ?? []) as T[],
    tx<T>(fn: () => T): T {
      const outer = depth === 0;
      const sp = `zw_sp_${String(depth)}`;
      call(outer ? 'BEGIN' : `SAVEPOINT ${sp}`);
      depth++;
      let r: T;
      try {
        r = fn();
      } catch (err) {
        depth--;
        try {
          if (outer) call('ROLLBACK');
          else {
            call(`ROLLBACK TO ${sp}`);
            call(`RELEASE ${sp}`);
          }
        } catch {
          // the original failure is the one to report
        }
        throw err;
      }
      depth--;
      try {
        call(outer ? 'COMMIT' : `RELEASE ${sp}`);
      } catch (err) {
        if (outer) {
          try {
            call('ROLLBACK');
          } catch {
            // the failed commit is the one to report
          }
        }
        throw err;
      }
      return r;
    },
    async close() {
      await worker.terminate();
      port1.close();
    },
  };
}

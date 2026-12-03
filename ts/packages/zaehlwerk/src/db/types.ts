/* eslint-disable @typescript-eslint/no-unnecessary-type-parameters -- caller-chosen row types, as in Laufzettel */

/** A positional statement parameter. */
export type Param = string | number | bigint | null | Uint8Array;

export interface RunResult {
  /** Rows changed by an INSERT, UPDATE or DELETE. */
  changes: number;
}

/**
 * Synchronous executor (SQLite). Statements use `?` placeholders.
 * `tx` runs `fn` in a transaction; nested calls become savepoints.
 * Same shape as Laufzettel's, so one of its executors can be used as is.
 */
export interface SyncExecutor {
  run(sql: string, params?: readonly Param[]): RunResult;
  get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly Param[],
  ): T | undefined;
  all<T = Record<string, unknown>>(sql: string, params?: readonly Param[]): T[];
  tx<T>(fn: () => T): T;
}

/**
 * Asynchronous executor (PostgreSQL). Statements use `?` placeholders;
 * the driver rewrites them. `tx` passes `fn` an executor bound to the
 * transaction; use it, not the outer one, inside `fn`.
 */
export interface AsyncExecutor {
  run(sql: string, params?: readonly Param[]): Promise<RunResult>;
  get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly Param[],
  ): Promise<T | undefined>;
  all<T = Record<string, unknown>>(
    sql: string,
    params?: readonly Param[],
  ): Promise<T[]>;
  tx<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T>;
}

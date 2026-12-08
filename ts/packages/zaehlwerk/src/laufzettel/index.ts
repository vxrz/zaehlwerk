// Runs Zählwerk's jobs as Laufzettel workflows (decision 0004). Laufzettel
// is an optional peer dependency of this entry point only and is never
// imported: the host passes its instance, typed here by the few members
// used, so this file compiles and loads without Laufzettel installed.
import { ZaehlwerkConfigError } from '../core/config.js';
import {
  ROLLUP_GRACE_MS,
  dayClose,
  lastClosedSunday,
  mustBeClosed,
  retention,
  rollup,
} from '../jobs/index.js';
import type {
  JobResult,
  JobsContext,
  JobsDriver,
  RunReport,
} from '../jobs/index.js';

const HOUR_MS = 3_600_000;

/** The part of a Laufzettel instance this integration uses. */
export interface LaufzettelLike {
  workflow(
    name: string,
    opts: { version: number; policy?: 'retry' | 'hold' },
    fn: (ctx: WorkflowContextLike, input: JobInput) => Promise<unknown>,
  ): unknown;
  start(
    workflow: string,
    input: JobInput,
    opts?: { idempotencyKey?: string },
  ): Promise<{ runId: string }>;
  /** The run's stored state; only its status is read. */
  inspect(runId: string): Promise<{ status: string }>;
  /** Asks a started worker to poll now; a hint that never throws. */
  wake?(): void;
}

/** The part of Laufzettel's workflow context used here. */
export interface WorkflowContextLike {
  step(
    key: string,
    fn: () => unknown,
    opts?: {
      policy?: 'retry' | 'hold';
      retry?: {
        max?: number;
        backoff?: 'fixed' | 'exponential';
        base?: string;
      };
    },
  ): Promise<unknown>;
}

/** What a job run is started with. */
export interface JobInput {
  /** The `now` the jobs run as of, integer ms UTC. */
  now: number;
}

/** Workflow names, registered once by `laufzettel(lz)`. */
export const WORKFLOW_ROLLUP = 'zw.rollup';
export const WORKFLOW_DAY_CLOSE = 'zw.day-close';
export const WORKFLOW_RETENTION = 'zw.retention';
export const WORKFLOW_DIGEST = 'zw.digest';

const iso = (ms: number) => new Date(ms).toISOString();

/** Idempotency keys: the last closed hour, and the days as of `now`. */
export const rollupKey = (now: number): string =>
  `hour/${iso(Math.floor((now - ROLLUP_GRACE_MS) / HOUR_MS) * HOUR_MS - HOUR_MS).slice(0, 13)}`;
export const dayCloseKey = (now: number): string => `day/${mustBeClosed(now)}`;
export const retentionKey = (now: number): string =>
  `day/${iso(now).slice(0, 10)}`;
/**
 * The digest's key: the Sunday that ends the latest closed week, which
 * only the day close marker knows, so the caller reads it.
 */
export const digestKey = (sunday: string): string => `week/${sunday}`;

/** Policy `retry`; jobs are idempotent, so a repeat is always safe. */
const RETRY = {
  policy: 'retry',
  retry: { max: 5, backoff: 'exponential', base: '10s' },
} as const;

/**
 * Laufzettel retries only errors that say so. A failing job may be a
 * transient database error, so it says so, on a copy: the caller's error
 * stays as it is (it may be frozen). Programming and configuration errors
 * fail at once.
 */
function retryable(error: unknown): never {
  if (
    error instanceof TypeError ||
    error instanceof RangeError ||
    error instanceof ZaehlwerkConfigError
  )
    throw error;
  const copy = new Error(
    error instanceof Error ? error.message : String(error),
    {
      cause: error,
    },
  );
  if (error instanceof Error) {
    copy.name = error.name;
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') Object.assign(copy, { code });
  }
  throw Object.assign(copy, { retryable: true });
}

/** Runs a round may start again under a new key after the first failed. */
export const MAX_RESTARTS = 5;

/**
 * `jobs: laufzettel(lz)`: rollup, day close and retention run as the
 * Laufzettel workflows `zw.rollup`, `zw.day-close` and `zw.retention`,
 * each one step with policy `retry`. Every round starts them with an
 * idempotency key (`hour/2026-12-02T10`, `day/2026-12-01`), so any number
 * of processes may start the same round and it runs once.
 *
 * Zählwerk keeps the timer and the overdue check as with `'auto'`, and
 * starting a run only queues it and wakes the host's worker
 * (`lz.worker().start()`), which executes it.
 * Register at most one Zählwerk per Laufzettel instance.
 */
export function laufzettel(lz: LaufzettelLike): JobsDriver {
  return {
    bind(ctx: JobsContext) {
      const register = (
        name: string,
        job: (now: number) => Promise<unknown>,
      ) => {
        try {
          lz.workflow(name, { version: 1, policy: 'retry' }, (c, input) =>
            c.step('run', () => job(input.now).catch(retryable), RETRY),
          );
        } catch (cause) {
          throw new Error(
            `zaehlwerk/laufzettel: cannot register the workflow ${name}; use one Zählwerk per Laufzettel instance`,
            { cause },
          );
        }
      };
      const { store, profile } = ctx;
      register(WORKFLOW_ROLLUP, (now) => rollup(store, { now, profile }));
      register(WORKFLOW_DAY_CLOSE, (now) =>
        dayClose(store, { now, profile, props: ctx.props }),
      );
      register(WORKFLOW_RETENTION, (now) =>
        retention(store, { now, profile, retention: ctx.retention }),
      );

      const { digest } = ctx;
      if (digest !== undefined) register(WORKFLOW_DIGEST, (now) => digest(now));

      /**
       * Starts the run for `key`. Laufzettel returns the existing run for a
       * key whatever its status, so a run that failed for good would block
       * the key; then the job starts again under `key/retry-n`.
       */
      const queue = async (
        name: string,
        key: string,
        now: number,
      ): Promise<JobResult<never>> => {
        let runId = '';
        for (let n = 0; n <= MAX_RESTARTS; n++) {
          const idempotencyKey = n === 0 ? key : `${key}/retry-${String(n)}`;
          runId = (await lz.start(name, { now }, { idempotencyKey })).runId;
          const { status } = await lz.inspect(runId);
          if (status !== 'failed' && status !== 'cancelled')
            return { ran: false, reason: 'queued', runId };
          const again =
            n < MAX_RESTARTS
              ? 'starting it again'
              : 'giving up until the next key';
          ctx.warn({
            code: 'job_failed',
            message: `Zählwerk: the Laufzettel run ${runId} of ${name} (${idempotencyKey}) ${status}; ${again}`,
          });
        }
        return { ran: false, reason: 'queued', runId };
      };
      return async (now): Promise<RunReport> => {
        // The digest is due for the latest week day close has closed; with
        // no Sunday closed yet there is nothing to start.
        const sunday =
          digest === undefined ? undefined : await lastClosedSunday(store);
        // Start all, as `runJobs` does; the first failure is thrown
        // after the others were tried.
        const results = await Promise.allSettled([
          queue(WORKFLOW_ROLLUP, rollupKey(now), now),
          queue(WORKFLOW_DAY_CLOSE, dayCloseKey(now), now),
          queue(WORKFLOW_RETENTION, retentionKey(now), now),
          ...(sunday === undefined
            ? []
            : [queue(WORKFLOW_DIGEST, digestKey(sunday), now)]),
        ]);
        // Whatever was started should not wait for the next poll.
        lz.wake?.();
        const failed = results.find((r) => r.status === 'rejected');
        if (failed !== undefined) throw failed.reason;
        const [rollupRun, dayCloseRun, retentionRun, digestRun] = results.map(
          (r) => (r as PromiseFulfilledResult<JobResult<never>>).value,
        ) as [
          JobResult<never>,
          JobResult<never>,
          JobResult<never>,
          JobResult<never> | undefined,
        ];
        return {
          rollup: rollupRun,
          dayClose: dayCloseRun,
          retention: retentionRun,
          ...(digestRun === undefined ? {} : { digest: digestRun }),
        };
      };
    },
  };
}

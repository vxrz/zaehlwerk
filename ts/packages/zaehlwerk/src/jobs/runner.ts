import { randomUUID } from 'node:crypto';
import type { Profile } from '../profiles.js';
import type { Store } from '../store/index.js';
import { dayClose } from './day-close.js';
import { digest } from './digest.js';
import type { DigestReport } from './digest.js';
import type { DayCloseReport } from './day-close.js';
import type { DigestWeek } from '../digest/types.js';
import { META_DAY_CLOSE_LAST, ROLLUP_GRACE_MS } from './keys.js';
import { retention } from './retention.js';
import type { RetentionOverrides, RetentionReport } from './retention.js';
import { rollup } from './rollup.js';
import type { RollupReport } from './rollup.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** How long a job lease lasts; an expired lease may be taken over. */
export const LEASE_MS = 10 * 60_000;
/** `nudge` reads the meta table at most this often per runner. */
export const OVERDUE_CHECK_MS = 60_000;
/** Day close is overdue when its day ended longer ago than this. */
export const OVERDUE_AFTER_MS = 2 * HOUR_MS;

/** `{{prefix}}meta` names of the job leases. */
export const LEASE_ROLLUP = 'lease/rollup';
export const LEASE_DAY_CLOSE = 'lease/day_close';
export const LEASE_RETENTION = 'lease/retention';
export const LEASE_DIGEST = 'lease/digest';

/** What `onWarning` receives. */
export interface ZwWarning {
  code:
    | 'day_close_overdue'
    | 'job_failed'
    | 'digest_failed'
    | 'forwarded_for_ignored'
    | 'record_failed';
  message: string;
  /** `day_close_overdue`: the last closed day, or null if none. */
  last_day_close?: string | null;
  /** `job_failed`, `digest_failed`, `record_failed`: what was thrown. */
  error?: unknown;
}

/**
 * A job's result: it ran, another process held its lease, or (with a
 * `JobsDriver`) it was handed to a workflow engine under `runId`.
 */
export type JobResult<R> =
  | { ran: true; report: R }
  | { ran: false; reason: 'leased' }
  | { ran: false; reason: 'queued'; runId: string };

export interface RunReport {
  rollup: JobResult<RollupReport>;
  dayClose: JobResult<DayCloseReport>;
  retention: JobResult<RetentionReport>;
  /** Only with the `digest` setting. */
  digest?: JobResult<DigestReport>;
}

/** What a `JobsDriver` gets to run the jobs with. */
export interface JobsContext {
  store: Store;
  profile: Profile;
  props?: Record<string, readonly string[]>;
  retention?: RetentionOverrides;
  /**
   * The weekly digest job, only with the `digest` setting: it hands the
   * latest closed week out once (marker `job/digest/last`) and needs the
   * caller to make that exclusive, by lease or by idempotency key.
   */
  digest?: (now: number) => Promise<DigestReport>;
  /** The runner's `onWarning`; never throws. */
  warn: (warning: ZwWarning) => void;
}

/**
 * Runs the jobs somewhere else than in-process, for example as workflows
 * (`laufzettel(lz)` from `zaehlwerk/laufzettel`). `bind` is called once;
 * the function it returns hands one round of the three jobs, as of `now`,
 * to the engine and must be idempotent for the same hour and day. The
 * runner keeps the timer and the overdue check as in `'auto'` mode.
 */
export interface JobsDriver {
  bind(ctx: JobsContext): (now: number) => Promise<RunReport>;
}

export interface JobRunnerOptions {
  store: Store;
  profile: Profile;
  /** The props allow-list, passed to day close. */
  props?: Record<string, readonly string[]>;
  /** The module depth, passed to day close. */
  modules?: { depth: number };
  /** Passed to retention. */
  retention?: RetentionOverrides;
  /** Builds and hands out one week's digest; set with the `digest` setting. */
  digest?: (week: DigestWeek) => Promise<() => Promise<void>>;
  /**
   * `'auto'` (default) runs a timer; `'manual'` leaves `runJobs()` to the
   * host; a `JobsDriver` hands the jobs to a workflow engine, on a timer.
   */
  jobs?: 'auto' | 'manual' | JobsDriver;
  /** Default: `console.warn(w.message)`. */
  onWarning?: (w: ZwWarning) => void;
  /** Current time in ms UTC; default `Date.now`. */
  now?: () => number;
}

export interface JobStatus {
  last_day_close: string | null;
  day_close_overdue: boolean;
}

export interface JobRunner {
  /**
   * Runs rollup, day close, retention and, with `digest`, the weekly digest
   * in this order, each under its own
   * lease. A job that throws releases its lease and the following jobs
   * still run; the returned promise then rejects with the first error.
   */
  runJobs(now?: number): Promise<RunReport>;
  /** `'auto'`: catches up in the background and arms the timer. `'manual'`: nothing. */
  start(): void;
  /**
   * For ingestion and questions: at most once a minute, checks whether day
   * close is overdue and, if so, warns (once per overdue day) and starts
   * `runJobs()` in the background. Never throws, never waits.
   */
  nudge(): void;
  status(): Promise<JobStatus>;
  /** Resolves when no background work is in flight. */
  idle(): Promise<void>;
  /** Stops the timer and waits for background work; later `start` and `nudge` do nothing. */
  close(): Promise<void>;
}

const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The last day that must be closed at `now`, as `YYYY-MM-DD`. */
export function mustBeClosed(now: number): string {
  return toDay(Math.floor((now - OVERDUE_AFTER_MS) / DAY_MS) * DAY_MS - DAY_MS);
}

export function createJobRunner(opts: JobRunnerOptions): JobRunner {
  const { store, profile } = opts;
  const driver = typeof opts.jobs === 'object' ? opts.jobs : undefined;
  const mode = typeof opts.jobs === 'string' ? opts.jobs : 'auto';
  const prepare = opts.digest;
  const digestJob =
    prepare === undefined
      ? undefined
      : (now: number) =>
          digest(store, {
            now,
            prepare,
            failed: (error, week, stage) => {
              warn({
                code: 'digest_failed',
                message: `Zählwerk: the weekly digest for ${week.week} failed ${stage === 'build' ? 'while it was built and is tried again at the next run' : 'in weekly and is not retried'}: ${error instanceof Error ? error.message : String(error)}`,
                error,
              });
            },
          });
  const handOver = driver?.bind({
    store,
    profile,
    props: opts.props,
    retention: opts.retention,
    digest: digestJob,
    warn: (w) => {
      warn(w);
    },
  });
  const clock = opts.now ?? Date.now;
  const warn = (w: ZwWarning): void => {
    try {
      if (opts.onWarning === undefined) console.warn(w.message);
      else opts.onWarning(w);
    } catch {
      // A failing warning hook must not break background work.
    }
  };

  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  /** A timer tick or nudge arrived during a run: run once more after it. */
  let again = false;
  let lastCheck: number | undefined;
  let warnedFor: string | undefined;
  const work = new Set<Promise<void>>();

  async function leased<R>(
    name: string,
    now: number,
    fn: () => Promise<R>,
  ): Promise<JobResult<R>> {
    const owner = randomUUID();
    if (!(await store.jobs.acquireLease(name, owner, now, now + LEASE_MS)))
      return { ran: false, reason: 'leased' };
    try {
      return { ran: true, report: await fn() };
    } finally {
      // A failed release must not hide the job's result or error; the
      // lease then simply expires.
      await store.jobs.releaseLease(name, owner, now).catch(() => undefined);
    }
  }

  async function settle<R>(
    p: Promise<JobResult<R>>,
    errors: unknown[],
  ): Promise<JobResult<R>> {
    try {
      return await p;
    } catch (e) {
      errors.push(e);
      return { ran: false, reason: 'leased' };
    }
  }

  async function runJobs(at?: number): Promise<RunReport> {
    const now = at ?? clock();
    if (handOver !== undefined) return handOver(now);
    const errors: unknown[] = [];
    const r = await settle(
      leased(LEASE_ROLLUP, now, () => rollup(store, { now, profile })),
      errors,
    );
    const d = await settle(
      leased(LEASE_DAY_CLOSE, now, () =>
        dayClose(store, {
          now,
          profile,
          props: opts.props,
          modules: opts.modules,
        }),
      ),
      errors,
    );
    const t = await settle(
      leased(LEASE_RETENTION, now, () =>
        retention(store, { now, profile, retention: opts.retention }),
      ),
      errors,
    );
    const g =
      digestJob === undefined
        ? undefined
        : await settle(
            leased(LEASE_DIGEST, now, () => digestJob(now)),
            errors,
          );
    if (errors.length > 0) throw errors[0];
    return {
      rollup: r,
      dayClose: d,
      retention: t,
      ...(g === undefined ? {} : { digest: g }),
    };
  }

  async function status(): Promise<JobStatus> {
    const mark = await store.jobs.getMeta(META_DAY_CLOSE_LAST);
    const last = mark === undefined || mark === '' ? null : mark;
    const due = mustBeClosed(clock());
    if (last !== null) {
      return { last_day_close: last, day_close_overdue: last < due };
    }
    // Never closed: overdue only if an event of a day that should be
    // closed by now is waiting (a fresh install is not overdue).
    const first = await store.jobs.firstEventAtOrAfter(Number.MIN_SAFE_INTEGER);
    return {
      last_day_close: null,
      day_close_overdue:
        first !== undefined && first < Date.parse(`${due}T00:00:00Z`) + DAY_MS,
    };
  }

  function track(p: Promise<void>): void {
    work.add(p);
    const forget = () => {
      work.delete(p);
    };
    p.then(forget, forget);
  }

  /** Starts `runJobs()` unless one is in flight; reports errors as warnings. */
  function background(): void {
    if (closed) return;
    if (running !== undefined) {
      again = true;
      return;
    }
    const p = runJobs().then(
      () => undefined,
      (error: unknown) => {
        warn({
          code: 'job_failed',
          message: `Zählwerk: a job failed: ${error instanceof Error ? error.message : String(error)}`,
          error,
        });
      },
    );
    const done = p.then(() => {
      running = undefined;
      if (again && !closed) {
        again = false;
        background();
      } else {
        try {
          arm();
        } catch (error) {
          warn({
            code: 'job_failed',
            message: 'Zählwerk: could not schedule the next job run',
            error,
          });
        }
      }
    });
    running = done;
    track(done);
  }

  function arm(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (closed || mode !== 'auto') return;
    const t = clock();
    const next =
      (Math.floor((t - ROLLUP_GRACE_MS) / HOUR_MS) + 1) * HOUR_MS +
      ROLLUP_GRACE_MS;
    timer = setTimeout(
      () => {
        timer = undefined;
        background();
        // If a run is in flight it re-arms when done.
        if (running === undefined) arm();
      },
      Math.max(next - t, 1_000),
    );
    timer.unref();
  }

  async function check(at: number): Promise<void> {
    const s = await status();
    if (!s.day_close_overdue) return;
    const day = mustBeClosed(at);
    if (warnedFor !== day) {
      warnedFor = day;
      warn({
        code: 'day_close_overdue',
        message: `Zählwerk: day close is overdue; the last closed day is ${s.last_day_close ?? 'none'}. Starting the jobs.`,
        last_day_close: s.last_day_close,
      });
    }
    background();
  }

  async function idle(): Promise<void> {
    while (work.size > 0) await Promise.all([...work]);
  }

  return {
    runJobs,
    start() {
      if (closed || mode !== 'auto') return;
      background();
      if (running === undefined) arm();
    },
    nudge() {
      if (closed) return;
      const at = clock();
      if (lastCheck !== undefined && at - lastCheck < OVERDUE_CHECK_MS) return;
      lastCheck = at;
      track(
        check(at).catch((error: unknown) => {
          warn({
            code: 'job_failed',
            message: `Zählwerk: the day close check failed: ${error instanceof Error ? error.message : String(error)}`,
            error,
          });
        }),
      );
    },
    status,
    idle,
    async close() {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      await idle();
    },
  };
}

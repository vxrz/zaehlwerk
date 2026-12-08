import { sundayOnOrBefore, weekEnding } from '../digest/week.js';
import type { DigestWeek } from '../digest/types.js';
import type { Store } from '../store/index.js';
import { META_DAY_CLOSE_LAST, META_DIGEST_LAST } from './keys.js';

export interface DigestOptions {
  now: number;
  /**
   * Builds the digest of `week` and returns the function that hands it
   * out; either step may throw. Nothing is marked while it builds.
   */
  prepare: (week: DigestWeek) => Promise<() => Promise<void>>;
  /** Called with what `prepare` or the handing out threw; never throws. */
  failed: (
    error: unknown,
    week: DigestWeek,
    stage: 'build' | 'deliver',
  ) => void;
}

export interface DigestReport {
  /** The week's Sunday (`YYYY-MM-DD`), or null when no week is closed yet. */
  sunday: string | null;
  /**
   * `delivered`: `weekly` returned; `failed`: it threw (not retried);
   * `build_failed`: the digest could not be built (retried next run);
   * `not_due`: no Sunday is closed yet; `already_delivered`: the marker
   * says this week was handed out.
   */
  outcome:
    'delivered' | 'failed' | 'build_failed' | 'not_due' | 'already_delivered';
}

/**
 * The Sunday that ends the latest week that day close has closed, or
 * `undefined` before the first day close.
 */
export async function lastClosedSunday(
  store: Store,
): Promise<string | undefined> {
  const closed = await store.jobs.getMeta(META_DAY_CLOSE_LAST);
  return closed === undefined || closed === ''
    ? undefined
    : sundayOnOrBefore(closed);
}

/**
 * The weekly digest job. Hands the latest closed ISO week to `deliver` at
 * most once: the digest is built first (a failure there leaves the week
 * unmarked, so the next run tries again), then the marker `job/digest/last`
 * is set, then `weekly` is called; a week whose `weekly` threw is not
 * retried. Callers run it under the
 * `lease/digest` lease (or, with a driver, once per `week/<Sunday>`), which
 * is what makes the read and the write of the marker one step.
 */
export async function digest(
  store: Store,
  opts: DigestOptions,
): Promise<DigestReport> {
  const sunday = await lastClosedSunday(store);
  if (sunday === undefined) return { sunday: null, outcome: 'not_due' };
  const last = await store.jobs.getMeta(META_DIGEST_LAST);
  if (last !== undefined && last >= sunday)
    return { sunday, outcome: 'already_delivered' };
  const week = weekEnding(sunday);
  let send: () => Promise<void>;
  try {
    send = await opts.prepare(week);
  } catch (error) {
    opts.failed(error, week, 'build');
    return { sunday, outcome: 'build_failed' };
  }
  await store.jobs.advanceDay(META_DIGEST_LAST, sunday, opts.now);
  try {
    await send();
  } catch (error) {
    opts.failed(error, week, 'deliver');
    return { sunday, outcome: 'failed' };
  }
  return { sunday, outcome: 'delivered' };
}

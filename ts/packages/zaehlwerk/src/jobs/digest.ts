import { sundayOnOrBefore, weekEnding } from '../digest/week.js';
import type { DigestWeek } from '../digest/types.js';
import type { Store } from '../store/index.js';
import { META_DAY_CLOSE_LAST, META_DIGEST_LAST } from './keys.js';

export interface DigestOptions {
  now: number;
  /** Builds and hands out the digest of `week`; may throw. */
  deliver: (week: DigestWeek) => Promise<void>;
  /** Called with what `deliver` threw; never throws. */
  failed: (error: unknown, week: DigestWeek) => void;
}

export interface DigestReport {
  /** The week's Sunday (`YYYY-MM-DD`), or null when no week is closed yet. */
  sunday: string | null;
  /**
   * `delivered`: `weekly` returned; `failed`: it threw (not retried);
   * `not_due`: no Sunday is closed yet; `already_delivered`: the marker
   * says this week was handed out.
   */
  outcome: 'delivered' | 'failed' | 'not_due' | 'already_delivered';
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
 * most once: the marker `job/digest/last` is set before `deliver` runs, so
 * a week whose `deliver` threw is not retried. Callers run it under the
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
  await store.jobs.advanceDay(META_DIGEST_LAST, sunday, opts.now);
  const week = weekEnding(sunday);
  try {
    await opts.deliver(week);
  } catch (error) {
    opts.failed(error, week);
    return { sunday, outcome: 'failed' };
  }
  return { sunday, outcome: 'delivered' };
}

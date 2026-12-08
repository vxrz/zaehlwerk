import type { Profile } from '../profiles.js';
import type { Store } from '../store/index.js';
import { META_ROLLUP_HOUR_LAST, ROLLUP_GRACE_MS, scopedKey } from './keys.js';

const HOUR_MS = 3_600_000;

export interface RollupOptions {
  /** Current time, integer ms UTC. */
  now: number;
  profile: Profile;
  /** Roll up only this app, with its own watermark. Default: all apps. */
  app?: string;
  /** Whether the host records the UTM source; only then is it kept (decision 0014). */
  utmSource?: boolean;
}

export interface RollupReport {
  /** True when the profile keeps no hourly rollups; nothing was done. */
  skipped: boolean;
  /** Hours for which rollup rows were written. */
  hours: number;
  /** First and last hour bucket (ms) the watermark moved over, or null. */
  from: number | null;
  to: number | null;
}

/**
 * Writes `rollup_hour` for every closed hour not rolled up yet. Idempotent
 * and safe to run concurrently: counts are written as absolute upserts and
 * the watermark only moves forward. Hours at or below the watermark are
 * never recomputed, as their raw events may be gone.
 */
export async function rollup(
  store: Store,
  opts: RollupOptions,
): Promise<RollupReport> {
  const { now, profile, app } = opts;
  if (!Number.isSafeInteger(now)) {
    throw new TypeError('rollup: now must be an integer millisecond timestamp');
  }
  const none: RollupReport = { skipped: false, hours: 0, from: null, to: null };
  if (!profile.rollups.hour.enabled) return { ...none, skipped: true };

  const key = scopedKey(META_ROLLUP_HOUR_LAST, app);
  const jobs = store.jobs;
  // The last hour that is closed: its end plus the grace is not after now.
  const lastClosed =
    Math.floor((now - ROLLUP_GRACE_MS) / HOUR_MS) * HOUR_MS - HOUR_MS;

  const mark = await jobs.getMeta(key);
  const watermark = mark === undefined ? undefined : Number(mark);
  let cursor =
    watermark === undefined ? Number.MIN_SAFE_INTEGER : watermark + HOUR_MS;
  let hours = 0;
  let from: number | null = null;
  let to: number | null = null;

  for (;;) {
    const ts = await jobs.firstEventAtOrAfter(cursor, app);
    const bucket =
      ts === undefined ? undefined : Math.floor(ts / HOUR_MS) * HOUR_MS;
    if (bucket === undefined || bucket > lastClosed) {
      // No events left in closed hours. Move the watermark over the empty
      // tail, but only once it is anchored (a first run with no events has
      // nothing to start from).
      const anchored = watermark !== undefined || hours > 0;
      if (anchored && lastClosed >= cursor) {
        await jobs.advanceMeta(key, lastClosed, now);
        from ??= cursor;
        to = lastClosed;
      }
      break;
    }
    await jobs.rollupHour(bucket, key, now, app, opts.utmSource === true);
    hours++;
    from ??= bucket;
    to = bucket;
    cursor = bucket + HOUR_MS;
  }
  return { skipped: false, hours, from, to };
}

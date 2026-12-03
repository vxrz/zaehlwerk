import type { Profile } from '../profiles.js';
import type { Store } from '../store/index.js';
import {
  META_DAY_CLOSE_LAST,
  META_ROLLUP_HOUR_LAST,
  scopedKey,
} from './keys.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Overrides that may only shorten what the profile allows. */
export interface RetentionOverrides {
  /** Months to keep `zw_rollup_hour` rows. */
  rollupHourMonths?: number;
  /** Months to keep `zw_rollup_day` rows. */
  rollupDayMonths?: number;
  /** Days to keep raw events; only where the profile keeps them a number of days. */
  rawDays?: number;
}

export interface RetentionOptions {
  /** Current time, integer ms UTC. */
  now: number;
  profile: Profile;
  retention?: RetentionOverrides;
  /** Act on this app only, using its own rollup watermark. Default: all. */
  app?: string;
}

export interface RetentionReport {
  rollupHour: number;
  rollupDay: number;
  events: number;
}

function months(v: number | undefined, max: number, name: string): number {
  if (v === undefined) return max;
  if (!Number.isInteger(v) || v < 0) {
    throw new RangeError(`retention.${name} must be a non-negative integer`);
  }
  if (v > max) {
    throw new RangeError(
      `retention.${name} is ${String(v)} but the profile allows at most ${String(max)}; it can only be shortened`,
    );
  }
  return v;
}

/**
 * `ms` minus whole calendar months in UTC. The day is clamped to the last
 * day of the target month: 31 Mar minus 1 month is 28 Feb.
 */
export function subtractMonths(ms: number, n: number): number {
  const d = new Date(ms);
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() - n;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(
    year,
    month,
    Math.min(d.getUTCDate(), last),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
}

/**
 * Deletes rollups and raw events older than their lifetime. Raw events are
 * also kept while an hour is not rolled up (after the rollup
 * watermark) or a day is not closed by day close (#27); a missing marker
 * means nothing is rolled up or closed yet. `raw_retention: day_close` is
 * day close's job and is left alone here.
 */
export async function retention(
  store: Store,
  opts: RetentionOptions,
): Promise<RetentionReport> {
  const { now, profile, app } = opts;
  if (!Number.isSafeInteger(now)) {
    throw new TypeError(
      'retention: now must be an integer millisecond timestamp',
    );
  }
  const o = opts.retention ?? {};
  const hourMonths = months(
    o.rollupHourMonths,
    profile.rollups.hour.retention_months,
    'rollupHourMonths',
  );
  const dayMonths = months(
    o.rollupDayMonths,
    profile.rollups.day.retention_months,
    'rollupDayMonths',
  );
  const rawPolicy = profile.raw_retention;
  if (o.rawDays !== undefined) {
    if (rawPolicy === 'day_close') {
      throw new RangeError(
        'retention.rawDays is not allowed: the profile keeps raw events until day close',
      );
    }
    months(o.rawDays, rawPolicy, 'rawDays');
  }
  const rawDays = o.rawDays ?? rawPolicy;

  const jobs = store.jobs;
  const report: RetentionReport = { rollupHour: 0, rollupDay: 0, events: 0 };

  report.rollupHour = await jobs.deleteRollupHourBefore(
    subtractMonths(now, hourMonths),
    app,
  );
  const dayCutoff = new Date(subtractMonths(now, dayMonths))
    .toISOString()
    .slice(0, 10);
  report.rollupDay = await jobs.deleteRollupDayBefore(dayCutoff, app);

  if (rawDays !== 'day_close') {
    let cutoff = now - rawDays * DAY_MS;
    // Not rolled up yet: keep the raw events of every hour after the watermark.
    if (profile.rollups.hour.enabled) {
      const mark = await jobs.getMeta(scopedKey(META_ROLLUP_HOUR_LAST, app));
      cutoff = Math.min(
        cutoff,
        mark === undefined ? -Infinity : Number(mark) + HOUR_MS,
      );
    }
    // Not closed yet: keep every day after the last closed one.
    const closed = await jobs.getMeta(META_DAY_CLOSE_LAST);
    cutoff = Math.min(
      cutoff,
      closed === undefined
        ? -Infinity
        : Date.parse(`${closed}T00:00:00Z`) + DAY_MS,
    );
    if (Number.isFinite(cutoff)) {
      report.events = await jobs.deleteEventsBefore(cutoff, app);
    }
  }
  return report;
}

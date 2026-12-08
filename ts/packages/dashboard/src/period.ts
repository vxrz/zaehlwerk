/** What the period model needs from meta. */
export interface Retention {
  retention: { rollup_day_months: number };
}

/** Inclusive UTC days, `YYYY-MM-DD`. */
export interface DayRange {
  from: string;
  to: string;
}

export const PRESETS = [
  'today',
  '7d',
  '30d',
  '90d',
  'month',
  'last-month',
] as const;
export type Preset = (typeof PRESETS)[number];

/** A preset, or a custom range. */
export type PeriodSpec =
  { preset: Preset } | ({ preset?: undefined } & DayRange);

export interface Comparison {
  /** The previous period. */
  range: DayRange;
  /** For month presets: the previous calendar month, `YYYY-MM`. */
  month?: string;
}

export type ComparisonResult =
  | { on: true; comparison: Comparison }
  | { on: false; reason: 'retention' | 'no-days' | 'today' };

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
const startOfDay = (t: number) => Math.floor(t / DAY_MS) * DAY_MS;
const monthStart = (t: number) => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
/**
 * `t` minus whole calendar months, the day clamped to the last day of the
 * target month (31 Mar minus 1 month is 28 Feb). Same rule as
 * `subtractMonths` in `ts/packages/zaehlwerk/src/jobs/retention.ts`, which
 * decides what the server keeps; copied because the bundle cannot import
 * from the core.
 */
function subtractMonths(t: number, n: number): number {
  const d = new Date(t);
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() - n;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(d.getUTCDate(), last));
}

/** The first day the day rollups still hold, as `YYYY-MM-DD`. */
export const retentionCutoff = (now: number, months: number) =>
  iso(subtractMonths(startOfDay(now), months));

const addMonths = (t: number, n: number) => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
};

export function isPreset(value: unknown): value is Preset {
  return (PRESETS as readonly unknown[]).includes(value);
}

/** True for a real calendar day in `YYYY-MM-DD` form. */
export function isDay(value: string): boolean {
  return (
    DATE.test(value) && !Number.isNaN(ms(value)) && iso(ms(value)) === value
  );
}

/**
 * The days a period covers. Only `today` includes today (it is read before
 * day close, decision 0013); every other preset ends yesterday, so `7d` is
 * the seven days ending yesterday, like the API's `period=7d`. On the 1st,
 * `month` has no closed day and `to` lies before `from`: see `isEmpty`.
 */
export function resolve(spec: PeriodSpec, now: number): DayRange {
  if (spec.preset === undefined) return { from: spec.from, to: spec.to };
  const today = startOfDay(now);
  switch (spec.preset) {
    case 'today':
      return { from: iso(today), to: iso(today) };
    case '7d':
    case '30d':
    case '90d': {
      const n = Number.parseInt(spec.preset, 10);
      return { from: iso(today - n * DAY_MS), to: iso(today - DAY_MS) };
    }
    case 'month':
      return { from: iso(monthStart(today)), to: iso(today - DAY_MS) };
    case 'last-month': {
      const start = addMonths(today, -1);
      return { from: iso(start), to: iso(monthStart(today) - DAY_MS) };
    }
  }
}

export const isEmpty = (r: DayRange) => r.to < r.from;
export const days = (r: DayRange) => (ms(r.to) - ms(r.from)) / DAY_MS + 1;

/**
 * The previous period (design "Comparison"): same length, ending the day
 * before this one starts. Month presets compare with the previous
 * calendar month, aligned by day of the month.
 */
export function previous(spec: PeriodSpec, now: number): Comparison {
  const range = resolve(spec, now);
  if (spec.preset === 'month' || spec.preset === 'last-month') {
    const start = addMonths(ms(range.from), -1);
    const end = ms(range.from) - DAY_MS;
    const length = Math.max(days(range), 0);
    const to = Math.min(start + (length - 1) * DAY_MS, end);
    return {
      range: { from: iso(start), to: iso(to) },
      month: iso(start).slice(0, 7),
    };
  }
  const length = days(range);
  const end = ms(range.from) - DAY_MS;
  return { range: { from: iso(end - (length - 1) * DAY_MS), to: iso(end) } };
}

/**
 * Whether comparison is available: it is off where the previous period
 * starts before the day rollups' retention reaches back (from meta), where
 * the current period has no closed day, and for today, which is only part
 * of a day and would be set against a whole one.
 */
export function comparisonFor(
  spec: PeriodSpec,
  meta: Retention,
  now: number,
): ComparisonResult {
  if (spec.preset === 'today') return { on: false, reason: 'today' };
  if (isEmpty(resolve(spec, now))) return { on: false, reason: 'no-days' };
  const comparison = previous(spec, now);
  const months = meta.retention.rollup_day_months;
  if (comparison.range.from < retentionCutoff(now, months))
    return { on: false, reason: 'retention' };
  return { on: true, comparison };
}

export type CustomProblem =
  | { code: 'not-a-date' | 'order' | 'today' | 'retention' }
  | { code: 'long'; max: number };

/** What is wrong with a custom range, as a code, or `undefined`. */
export function customProblem(
  range: DayRange,
  meta: Retention & { max_period_days: number },
  now: number,
): CustomProblem | undefined {
  if (!isDay(range.from) || !isDay(range.to)) return { code: 'not-a-date' };
  if (range.to < range.from) return { code: 'order' };
  if (range.to >= iso(startOfDay(now))) return { code: 'today' };
  if (days(range) > meta.max_period_days)
    return { code: 'long', max: meta.max_period_days };
  if (range.from < retentionCutoff(now, meta.retention.rollup_day_months))
    return { code: 'retention' };
  return undefined;
}

/**
 * Checks a custom range against what meta allows: real days, in order,
 * within `max_period_days`, and not before the day rollups' retention.
 * Returns an English error text, or `undefined` when the range is fine.
 */
export function checkCustom(
  range: DayRange,
  meta: Retention & { max_period_days: number },
  now: number,
): string | undefined {
  const p = customProblem(range, meta, now);
  switch (p?.code) {
    case undefined:
      return undefined;
    case 'not-a-date':
      return 'not a date';
    case 'order':
      return 'the end is before the start';
    case 'today':
      return 'today is not closed yet';
    case 'long':
      return `longer than ${String(p.max)} days`;
    case 'retention':
      return 'beyond what is kept';
  }
}

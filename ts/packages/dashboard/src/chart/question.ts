import type { Metric, StatsQuestion } from '../api/types.js';

/** The forms `<zaehlwerk-chart type>` draws: the ones the dashboard has. */
export const CHART_TYPES = ['number', 'line', 'bars', 'segments'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** A valid chart: its type and the question it asks. */
export interface ChartSpec {
  type: ChartType;
  question: StatsQuestion;
}

const DAY_MS = 86_400_000;
const METRICS: readonly string[] = ['events', 'visitors', 'visitor_days'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEYS = new Set([
  'metrics',
  'dimensions',
  'filters',
  'period',
  'granularity',
]);

const isDay = (s: unknown): s is string =>
  typeof s === 'string' &&
  DATE.test(s) &&
  new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * The period as the HTTP API takes it: `{ from, to }` (inclusive UTC days),
 * `"<N>d"` (the N whole UTC days before today, ending yesterday) or
 * `"<YYYY-MM-DD>..<YYYY-MM-DD>"`. A relative period is resolved from `now`.
 */
function periodOf(
  raw: unknown,
  now: number,
): { from: string; to: string } | undefined {
  let from: unknown;
  let to: unknown;
  if (typeof raw === 'string') {
    const days = /^(\d+)d$/.exec(raw);
    const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(raw);
    if (days?.[1] !== undefined && Number(days[1]) >= 1) {
      const today = Math.floor(now / DAY_MS) * DAY_MS;
      from = iso(today - Number(days[1]) * DAY_MS);
      to = iso(today - DAY_MS);
    } else if (range !== null) [, from, to] = range;
  } else if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const p = raw as Record<string, unknown>;
    if (Object.keys(p).every((k) => k === 'from' || k === 'to'))
      ({ from, to } = p);
  }
  return isDay(from) && isDay(to) && from <= to ? { from, to } : undefined;
}

/** Filters as `ask` takes them (one value in a list) or as plain strings. */
function filtersOf(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return undefined;
  const out: Record<string, string> = {};
  for (const [dim, v] of Object.entries(raw)) {
    const value: unknown = Array.isArray(v) && v.length === 1 ? v[0] : v;
    if (typeof value !== 'string') return undefined;
    out[dim] = value;
  }
  return out;
}

/**
 * Reads the `type` and the `question` of a chart. The question has the
 * shape of an `ask` question: `metrics`, `dimensions`, `filters`, `period`
 * and `granularity`. It is checked only as far as the form needs it (what
 * the chart can draw); whether the profile allows it is the API's decision.
 * Returns `undefined` for anything else, so a typo never draws a
 * different chart than the one meant.
 */
export function parseChart(
  type: string,
  raw: unknown,
  now: number,
): ChartSpec | undefined {
  if (!(CHART_TYPES as readonly string[]).includes(type)) return undefined;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return undefined;
  const q = value as Record<string, unknown>;
  if (!Object.keys(q).every((k) => KEYS.has(k))) return undefined;

  const metrics = q['metrics'];
  const dimensions = q['dimensions'] ?? [];
  const period = periodOf(q['period'], now);
  const filters = filtersOf(q['filters']);
  if (
    !isStrings(metrics) ||
    metrics.length === 0 ||
    !metrics.every((m) => METRICS.includes(m)) ||
    !isStrings(dimensions) ||
    period === undefined ||
    filters === undefined
  )
    return undefined;

  const granularity = q['granularity'];
  const kind = type as ChartType;
  const ok =
    kind === 'number'
      ? metrics.length === 1 && dimensions.length === 0
      : kind === 'line'
        ? metrics.length === 1 &&
          (metrics[0] === 'events' || metrics[0] === 'visitors') &&
          dimensions.length === 0 &&
          (granularity === undefined || granularity === 'day')
        : kind === 'bars'
          ? metrics.length <= 3 && dimensions.length === 1
          : // The parts of a whole must add up: only counts do.
            metrics.length === 1 &&
            metrics[0] === 'events' &&
            dimensions.length === 1;
  if (!ok || (kind !== 'line' && granularity !== undefined)) return undefined;

  const question: StatsQuestion = {
    metrics: metrics as Metric[],
    period,
  };
  if (dimensions.length > 0) question.dimensions = dimensions;
  if (Object.keys(filters).length > 0) question.filters = filters;
  if (kind === 'line') question.granularity = 'day';
  return { type: kind, question };
}

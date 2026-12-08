import type { Profile } from '../profiles.js';
import type { Store } from '../store/store.js';
import { QueryRefusal, periodDays } from './plan.js';
import { compareMembers } from './suppress.js';
import type { Answer, CellValues, Question, VitalsMetric } from './types.js';

/**
 * Bucket upper bounds per metric (spec "Web Vitals", decision 0018): ms
 * for LCP and INP, thousandths for CLS. The same in every SDK.
 */
export const VITALS_BOUNDS = {
  lcp: [
    500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000, 8000, 10000,
    15000, 20000, 30000, 60000,
  ],
  inp: [
    50, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000, 1500, 2000, 3000,
    5000, 10000,
  ],
  cls: [
    25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 3000,
    5000,
  ],
} as const satisfies Record<string, readonly number[]>;

export type VitalsName = keyof typeof VITALS_BOUNDS;

export const VITALS_METRICS: readonly VitalsMetric[] = [
  'lcp_p75',
  'inp_p75',
  'cls_p75',
];

/** The first bound the value does not exceed; the last bound above it. */
export function bucketOf(name: VitalsName, value: number): number {
  const bounds: readonly number[] = VITALS_BOUNDS[name];
  return bounds.find((b) => value <= b) ?? bounds[bounds.length - 1] ?? 0;
}

/** Whether a question asks for a Web Vitals metric (and is answered here). */
export function isVitalsQuestion(q: unknown): boolean {
  if (typeof q !== 'object' || q === null) return false;
  const metrics: unknown = (q as { metrics?: unknown }).metrics;
  return (
    Array.isArray(metrics) &&
    metrics.some((m) => VITALS_METRICS.includes(m as VitalsMetric))
  );
}

export interface VitalsPlan {
  metric: VitalsMetric;
  name: VitalsName;
  /** `['route']` or `[]` (one route by filter). */
  dimensions: string[];
  route: string | undefined;
  perDay: boolean;
  days: string[];
}

const invalid = (detail: string) =>
  new QueryRefusal('invalid_question', detail);

/**
 * Validates a Web Vitals question (spec "Web Vitals", "Questions"). `on`
 * is whether the host turned them on (`collector.vitals`), as `/meta`
 * lists the metrics.
 */
export function planVitals(
  q: Question,
  profile: Profile,
  on: boolean,
): VitalsPlan {
  if (!profile.collector.web_vitals.allowed)
    throw new QueryRefusal(
      'not_allowed_by_profile',
      'the profile collects no Web Vitals',
    );
  if (!on)
    throw new QueryRefusal(
      'not_allowed_by_profile',
      'Web Vitals are not collected (collector.vitals is off)',
    );
  const metrics = [...new Set(q.metrics)];
  const metric = metrics[0] as VitalsMetric;
  if (metrics.length !== 1)
    throw invalid('a Web Vitals metric is asked on its own');
  const dims: unknown = q.dimensions ?? [];
  if (!Array.isArray(dims) || dims.some((d) => d !== 'route'))
    throw invalid('Web Vitals are answered per route only');
  const filters: unknown = q.filters ?? {};
  if (typeof filters !== 'object' || filters === null || Array.isArray(filters))
    throw invalid('filters must map dimensions to values');
  let route: string | undefined;
  for (const [dim, values] of Object.entries(filters)) {
    if (dim !== 'route') throw invalid('Web Vitals are filtered by route only');
    if (
      !Array.isArray(values) ||
      values.length !== 1 ||
      typeof values[0] !== 'string'
    )
      throw invalid('filter route must hold exactly one value');
    route = values[0];
  }
  const dimensions = dims.length > 0 ? ['route'] : [];
  if (dimensions.length === 0 && route === undefined)
    throw invalid('Web Vitals need the route dimension or a route filter');
  const granularity: unknown = q.granularity;
  if (granularity !== undefined && granularity !== 'day')
    throw invalid('Web Vitals are answered per day or for the period');
  const period: unknown = q.period;
  if (
    typeof period !== 'object' ||
    period === null ||
    typeof (period as { from?: unknown }).from !== 'string' ||
    typeof (period as { to?: unknown }).to !== 'string'
  )
    throw invalid('period needs from and to as YYYY-MM-DD');
  return {
    metric,
    name: metric.slice(0, 3) as VitalsName,
    dimensions,
    route,
    perDay: granularity === 'day',
    days: periodDays(q.period.from, q.period.to),
  };
}

type Body = Omit<Answer, 'profile' | 'suppressed_rows'>;

interface DayCell {
  /** One per visitor (decision 0018), so also the cell's visitors. */
  samples: number;
  buckets: Map<number, number>;
}

/** The upper bound of the bucket holding rank ⌈3n/4⌉. */
export function p75(buckets: ReadonlyMap<number, number>): number | null {
  const sorted = [...buckets].sort((a, b) => a[0] - b[0]);
  const n = sorted.reduce((s, [, c]) => s + c, 0);
  if (n === 0) return null;
  const rank = Math.ceil((3 * n) / 4);
  let seen = 0;
  for (const [bound, count] of sorted) {
    seen += count;
    if (seen >= rank) return bound;
  }
  return null;
}

/**
 * Answers a Web Vitals question from closed days: a day-cell counts with
 * samples from at least `k` visitors, where `k` is already max(k, min_k);
 * rows add up counted days.
 */
export async function answerVitals(
  p: VitalsPlan,
  k: number,
  app: string,
  store: Store,
): Promise<Body> {
  const from = p.days[0] ?? '';
  const to = p.days[p.days.length - 1] ?? '';
  const read = await store.readVitals(app, from, to, p.name);
  const cells = new Map<string, DayCell>();
  for (const r of read) {
    if (p.route !== undefined && r.route !== p.route) continue;
    const key = `${r.day}\u0000${r.route}`;
    const c = cells.get(key) ?? {
      samples: 0,
      buckets: new Map<number, number>(),
    };
    cells.set(key, c);
    c.samples += r.samples;
    c.buckets.set(r.bucket, (c.buckets.get(r.bucket) ?? 0) + r.samples);
  }

  const rows = new Map<
    string,
    { cell: Record<string, string>; days: DayCell[] }
  >();
  for (const [key, c] of cells) {
    const [day = '', route = ''] = key.split('\u0000');
    const cell: Record<string, string> = {};
    if (p.dimensions.length > 0) cell.route = route;
    if (p.perDay) cell.bucket = `${day}T00:00:00Z`;
    const rowKey = `${p.perDay ? day : ''}\u0000${route}`;
    const row = rows.get(rowKey) ?? { cell, days: [] };
    row.days.push(c);
    rows.set(rowKey, row);
  }

  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  for (const { cell, days } of rows.values()) {
    const counted = days.filter((c) => c.samples >= k);
    const values: CellValues = { ...cell };
    if (counted.length === 0) {
      body.suppressed.push({ cell, reason: 'below_k' });
      values[p.metric] = null;
    } else {
      if (counted.length < days.length) body.partial.push({ cell });
      const sum = new Map<number, number>();
      for (const c of counted)
        for (const [b, n] of c.buckets) sum.set(b, (sum.get(b) ?? 0) + n);
      values[p.metric] = p75(sum);
    }
    body.rows.push(values);
  }
  const order = (c: CellValues) => [
    String(c.bucket ?? ''),
    String(c.route ?? ''),
  ];
  body.rows.sort((a, b) => compareMembers(order(a), order(b)));
  body.suppressed.sort((a, b) => compareMembers(order(a.cell), order(b.cell)));
  body.partial.sort((a, b) => compareMembers(order(a.cell), order(b.cell)));
  return body;
}

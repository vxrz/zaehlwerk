import type { DayRollupRow, ViewGroup } from '../store/jobs-storage.js';
import { compareBytes } from './suppress.js';
import type { SuppressionReason } from './types.js';

/** The grouping that holds entry cells in `rollup_day` (decision 0016). */
export const ENTRY_GROUPING = 'entry';
/** The grouping that holds the day's single-page visitors. */
export const SINGLE_PAGE_GROUPING = 'single_page';

const row = (
  app: string,
  grouping: string,
  name: string,
  visitors: number,
): DayRollupRow => ({
  app,
  grouping,
  kind: '',
  name,
  props: '',
  referrer_host: '',
  country: '',
  device: '',
  events: 0,
  visitors,
});

/**
 * Entry cells and single-page visitors of one day, from each visitor's
 * views per route (spec "Entry pages and single-page visitors"). A
 * visitor's entry route is the route of their views in their first time
 * bucket, or `''` when that bucket holds several routes; a single-page
 * visitor has exactly one view. Only entry routes with visitors are
 * stored; the single-page row is stored for every app with a view.
 */
export function buildEntryRows(views: readonly ViewGroup[]): DayRollupRow[] {
  type Visitor = { first: number; routes: Set<string>; views: number };
  const perApp = new Map<string, Map<string, Visitor>>();
  for (const g of views) {
    const visitors = perApp.get(g.app) ?? new Map<string, Visitor>();
    perApp.set(g.app, visitors);
    const v = visitors.get(g.visitor);
    if (v === undefined) {
      visitors.set(g.visitor, {
        first: g.first,
        routes: new Set([g.name]),
        views: g.views,
      });
      continue;
    }
    v.views += g.views;
    if (g.first < v.first) {
      v.first = g.first;
      v.routes = new Set([g.name]);
    } else if (g.first === v.first) v.routes.add(g.name);
  }
  const out: DayRollupRow[] = [];
  for (const [app, visitors] of perApp) {
    const entries = new Map<string, number>();
    let single = 0;
    for (const v of visitors.values()) {
      const [only] = v.routes;
      const entry = v.routes.size === 1 && only !== undefined ? only : '';
      entries.set(entry, (entries.get(entry) ?? 0) + 1);
      if (v.views === 1) single++;
    }
    for (const [name, n] of entries)
      out.push(row(app, ENTRY_GROUPING, name, n));
    out.push(row(app, SINGLE_PAGE_GROUPING, '', single));
  }
  return out;
}

/** One day's numbers, as the suppression of entry cells needs them. */
export interface EntryDay {
  /** Visitors of the `view` cell of `[kind]`; undefined when hidden or missing. */
  views: number | undefined;
  /** Entry route to visitors; only routes with visitors. */
  entries: ReadonlyMap<string, number>;
  /** Single-page visitors; undefined when the day has no such row. */
  single: number | undefined;
  /** Route to the visitors of its shown cell of `[route]`. */
  routes: ReadonlyMap<string, number>;
  /** Route to the visitors of its module's shown cell of `[module]`. */
  modules: ReadonlyMap<string, number>;
}

export interface EntrySuppression {
  /** Entry routes that are suppressed, with the reason. */
  entries: Map<string, SuppressionReason>;
  /** Set when the single-page count is suppressed. */
  single?: SuppressionReason;
}

const small = (gap: number, k: number) => gap >= 1 && gap < k;

/**
 * Suppression of one day's entry cells and single-page count (spec
 * "Entry pages and single-page visitors"): below k; a gap of 1 to k − 1
 * to the shown route or module cell that contains an entry cell; the
 * entry cells partition the `view` visitors, so the hidden ones never add
 * up to 1 to k − 1 or are one alone; and the single-page count against
 * the `view` visitors, with and without the unknown entries.
 */
export function suppressEntries(day: EntryDay, k: number): EntrySuppression {
  const hidden = new Map<string, SuppressionReason>();
  const reason = (n: number): SuppressionReason =>
    n < k ? 'below_k' : 'complementary';
  const V = day.views;
  if (V === undefined) {
    for (const [r, n] of day.entries) hidden.set(r, reason(n));
    return day.single === undefined
      ? { entries: hidden }
      : {
          entries: hidden,
          // A count of 0 is shown when V is shown: hidden with V, it is
          // `complementary`, not `below_k`.
          single:
            day.single >= 1 && day.single < k ? 'below_k' : 'complementary',
        };
  }
  for (const [r, n] of day.entries) {
    if (n < k) hidden.set(r, 'below_k');
    else if (r !== '') {
      const R = day.routes.get(r);
      const M = day.modules.get(r);
      if (
        (R !== undefined && small(R - n, k)) ||
        (M !== undefined && small(M - n, k))
      )
        hidden.set(r, 'complementary');
    }
  }
  // Smallest first: fewest visitors, then the route as UTF-8 bytes.
  const order = [...day.entries].sort(
    ([ra, a], [rb, b]) => a - b || compareBytes(ra, rb),
  );
  for (;;) {
    let sum = 0;
    for (const r of hidden.keys()) sum += day.entries.get(r) ?? 0;
    if (hidden.size !== 1 && !small(sum, k)) break;
    const next = order.find(([r]) => !hidden.has(r));
    if (next === undefined) break;
    hidden.set(next[0], 'complementary');
  }
  const S = day.single;
  if (S === undefined) return { entries: hidden };
  const unknown = hidden.has('') ? undefined : (day.entries.get('') ?? 0);
  if (S >= 1 && S < k) return { entries: hidden, single: 'below_k' };
  if (small(V - S, k) || (unknown !== undefined && small(V - unknown - S, k)))
    return { entries: hidden, single: 'complementary' };
  return { entries: hidden };
}

import type { FetchLike } from '../api/client.js';
import type { Meta, StatsAnswer } from '../api/types.js';
import { META, fakeFetch, jsonResponse } from './fakes.js';

/** A question as the fake API received it. */
export interface Asked {
  metrics: string[];
  dimensions: string[];
  filters: Record<string, string>;
  granularity: string | undefined;
  from: string;
  to: string;
  /** The query string, for comparing and printing. */
  query: string;
}

export function parseAsked(url: URL): Asked {
  const p = url.searchParams;
  const filters: Record<string, string> = {};
  for (const [k, v] of p) if (k.startsWith('filter.')) filters[k.slice(7)] = v;
  return {
    metrics: (p.get('metrics') ?? '').split(','),
    dimensions: p.getAll('dimension'),
    filters,
    granularity: p.get('granularity') ?? undefined,
    from: p.get('from') ?? '',
    to: p.get('to') ?? '',
    query: url.search,
  };
}

const DAY_MS = 86_400_000;
export const daysIn = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += DAY_MS
  )
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

/** What each day has in the fake world. */
export const PER_DAY = { view: 100, event: 50, people: 12 } as const;
/** The day of the series that is hidden (fewer than k people). */
export const HIDDEN_DAY = '2026-11-10';

type Row = StatsAnswer['rows'][number];

/**
 * A small deterministic world: 100 views, 50 events and 12 visitors a day;
 * the routes `/processes` (55 %), `/monitors` (35 %, some days hidden) and `/settings/sso` (hidden); the events `process.run_started`,
 * `settings.saved` and a hidden `sso.configured`; devices and the prop
 * `trigger`. The answer's own totals are not the sum of its rows on purpose
 * (a hidden row is part of the total), so a dashboard that adds rows up
 * shows the difference.
 */
export function world(a: Asked): StatsAnswer {
  const days = daysIn(a.from, a.to).length;
  const kind =
    a.filters['kind'] ??
    (a.dimensions.includes('route') || 'route' in a.filters
      ? 'view'
      : undefined);
  const perDay =
    kind === 'view' ? PER_DAY.view : kind === 'event' ? PER_DAY.event : 150;
  const out: StatsAnswer = {
    profile: 'internal-betrvg',
    k: 5,
    rows: [],
    suppressed: [],
    partial: [],
  };
  const value = (metric: string, n: number): number | null => {
    if (metric === 'events') return n * perDay;
    if (metric === 'visitors') return PER_DAY.people;
    if (metric === 'single_page_visitors') return n * 4;
    if (metric === 'single_page_share') return 0.3333;
    return n * PER_DAY.people;
  };
  const put = (cell: Record<string, string>, share: number, hidden = false) => {
    const row: Row = { ...cell };
    for (const m of a.metrics)
      row[m] = hidden
        ? null
        : m === 'single_page_share'
          ? 0.3333
          : Math.round((value(m, days) ?? 0) * share);
    out.rows.push(row);
    if (hidden) out.suppressed.push({ cell, reason: 'below_k' });
  };
  if (a.dimensions.length === 0) {
    if (a.granularity === 'day') {
      for (const day of daysIn(a.from, a.to)) {
        const cell = { bucket: `${day}T00:00:00Z` };
        const row: Row = { ...cell };
        const hidden = day === HIDDEN_DAY && kind === 'view';
        for (const m of a.metrics) row[m] = hidden ? null : (value(m, 1) ?? 0);
        out.rows.push(row);
        if (hidden) out.suppressed.push({ cell, reason: 'below_k' });
      }
    } else put({}, 1);
    return out;
  }
  const dim = a.dimensions[0] ?? '';
  const groups: Record<string, [string, number, boolean][]> = {
    route: [
      ['/processes', 0.55, false],
      ['/monitors', 0.35, false],
      ['/settings/sso', 0, true],
    ],
    name: [
      ['process.run_started', 0.55, false],
      ['settings.saved', 0.3, false],
      ['sso.configured', 0, true],
    ],
    entry_route: [
      ['/processes', 0.5, false],
      ['', 0.25, false],
      ['/monitors', 0, true],
    ],
    device: [
      ['desktop', 0.6, false],
      ['mobile', 0.3, false],
      ['tablet', 0, true],
    ],
    'prop.trigger': [
      ['schedule', 0.6, false],
      ['manual', 0.3, false],
      ['mcp', 0, true],
    ],
  };
  for (const [v, share, hidden] of groups[dim] ?? [])
    put({ [dim]: v }, share, hidden);
  if (dim === 'route') out.partial.push({ cell: { route: '/monitors' } });
  return out;
}

export interface FakeApi extends FetchLike {
  calls: string[];
  asked: Asked[];
}

/**
 * A fake HTTP API: `/meta` answers `META` with `meta` laid over it, and
 * `/stats` answers `stats` (default `world`), recording each question.
 */
export function fakeApi(
  options: {
    meta?: Partial<Meta>;
    stats?: (a: Asked) => StatsAnswer | Response;
  } = {},
): FakeApi {
  const asked: Asked[] = [];
  const f = fakeFetch((url) => {
    if (url.pathname.endsWith('/stats')) {
      const a = parseAsked(url);
      asked.push(a);
      const r = (options.stats ?? world)(a);
      return r instanceof Response ? r : jsonResponse(r);
    }
    return jsonResponse({ ...META, ...options.meta });
  }) as unknown as FakeApi;
  f.asked = asked;
  return f;
}

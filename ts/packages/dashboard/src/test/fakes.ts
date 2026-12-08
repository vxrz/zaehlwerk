import type { FetchLike } from '../api/client.js';
import type { Meta } from '../api/types.js';

export const META: Meta = {
  profile: 'internal-betrvg',
  app: 'steward',
  metrics: ['events', 'visitors', 'visitor_days'],
  dimensions: ['kind', 'route', 'name', 'device'],
  granularities: ['day'],
  k: 5,
  max_period_days: 366,
  retention: { raw_days: 0, rollup_hour_months: null, rollup_day_months: 25 },
  last_day_close: '2026-12-02T00:14:00.000Z',
  day_close_overdue: false,
  today_through: '2026-12-03T10:00:00Z',
  rights: { view: true, admin: false, audit: false },
  access_log: true,
  access_log_exportable: false,
  collector: true,
  collector_rejected: 0,
  routes: [],
  events: [],
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** A fake `fetch` that records the URLs it was asked for. */
export function fakeFetch(
  answer: (url: URL) => Response | Promise<Response>,
): FetchLike & { calls: string[]; inits: (RequestInit | undefined)[] } {
  const calls: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const fn = ((input: string, init?: RequestInit) => {
    calls.push(input);
    inits.push(init);
    return Promise.resolve(answer(new URL(input, 'http://zw.test')));
  }) as FetchLike & { calls: string[]; inits: (RequestInit | undefined)[] };
  fn.calls = calls;
  fn.inits = inits;
  return fn;
}

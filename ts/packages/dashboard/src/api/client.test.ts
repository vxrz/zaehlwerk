import { describe, expect, it } from 'vitest';
import { fakeFetch, jsonResponse, META } from '../test/fakes.js';
import { ApiClient, statsParams } from './client.js';
import { ApiError } from './errors.js';
import type { StatsAnswer, StatsQuestion } from './types.js';

const ANSWER: StatsAnswer = {
  profile: 'internal-betrvg',
  k: 5,
  rows: [{ visitors: 7 }],
  suppressed: [],
  partial: [],
};
const Q: StatsQuestion = {
  metrics: ['events', 'visitors'],
  dimensions: ['route'],
  filters: { device: 'mobile' },
  period: { from: '2026-11-01', to: '2026-11-30' },
  granularity: 'day',
};

const client = (f: ReturnType<typeof fakeFetch>, base = '/zw/api/v1/') =>
  new ApiClient({ api: base, fetch: () => f });

describe('statsParams', () => {
  it('uses the API parameter names', () => {
    expect(statsParams(Q).toString()).toBe(
      'metrics=events%2Cvisitors&dimension=route&filter.device=mobile&granularity=day&from=2026-11-01&to=2026-11-30',
    );
  });

  it('repeats dimension for two dimensions', () => {
    const p = statsParams({
      ...Q,
      dimensions: ['route', 'device'],
      filters: {},
    });
    expect(p.getAll('dimension')).toEqual(['route', 'device']);
  });
});

describe('ApiClient', () => {
  it('fetches meta once', async () => {
    const f = fakeFetch(() => jsonResponse(META));
    const c = client(f);
    const [a, b] = await Promise.all([c.meta(), c.meta()]);
    await c.meta();
    expect(a).toBe(b);
    expect(f.calls).toEqual(['/zw/api/v1/meta']);
  });

  it('sends same-origin credentials and a JSON accept header', async () => {
    const f = fakeFetch(() => jsonResponse(META));
    await client(f).meta();
    expect(f.inits[0]).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
  });

  it('caches each answer per question', async () => {
    const f = fakeFetch(() => jsonResponse(ANSWER));
    const c = client(f);
    await c.stats(Q);
    await c.stats({ ...Q, filters: { device: 'mobile' } });
    expect(f.calls).toHaveLength(1);
    await c.stats({ ...Q, period: { from: '2026-10-01', to: '2026-10-31' } });
    expect(f.calls).toHaveLength(2);
  });

  it('runs requests in parallel', async () => {
    let open = 0;
    let peak = 0;
    const f = fakeFetch(async () => {
      peak = Math.max(peak, ++open);
      await new Promise((r) => setTimeout(r, 10));
      open--;
      return jsonResponse(ANSWER);
    });
    await client(f).statsAll([
      Q,
      { ...Q, period: { from: '2026-10-01', to: '2026-10-31' } },
    ]);
    expect(peak).toBe(2);
  });

  it('does not cache failures', async () => {
    let n = 0;
    const f = fakeFetch(() =>
      ++n === 1
        ? jsonResponse({ error: 'unavailable' }, 503)
        : jsonResponse(ANSWER),
    );
    const c = client(f);
    await expect(c.stats(Q)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(c.stats(Q)).resolves.toEqual(ANSWER);
  });

  it('uses the host fetch it is given at request time', async () => {
    let current = fakeFetch(() => jsonResponse(META));
    const c = new ApiClient({ api: '/x', fetch: () => current });
    const next = fakeFetch(() => jsonResponse({ ...META, app: 'other' }));
    current = next;
    expect((await c.meta()).app).toBe('other');
    expect(next.calls).toEqual(['/x/meta']);
  });

  it('passes access-log paging', async () => {
    const f = fakeFetch(() => jsonResponse({ entries: [], next: null }));
    await client(f).accessLog({ limit: 50, before: '9' });
    expect(f.calls).toEqual(['/zw/api/v1/access-log?limit=50&before=9']);
  });
});

describe('error mapping', () => {
  const cases: [string, number, unknown, string, string][] = [
    ['401', 401, { error: 'unauthorized' }, 'forbidden', 'no-rights'],
    ['403 forbidden', 403, { error: 'forbidden' }, 'forbidden', 'no-rights'],
    [
      '403 not_allowed_by_profile',
      403,
      { error: 'not_allowed_by_profile', message: 'no hours' },
      'not_allowed_by_profile',
      'refused',
    ],
    [
      '400 invalid_question',
      400,
      { error: 'invalid_question', message: 'bad' },
      'invalid_question',
      'refused',
    ],
    ['503', 503, { error: 'unavailable' }, 'unavailable', 'error'],
    ['500', 500, { error: 'internal' }, 'server', 'error'],
    ['404', 404, { error: 'not_found' }, 'server', 'error'],
  ];

  it.each(cases)('%s', async (_n, status, body, code, state) => {
    const c = client(fakeFetch(() => jsonResponse(body, status)));
    const e: unknown = await c.stats(Q).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ code, state, status });
  });

  it('carries the message of a refusal', async () => {
    const c = client(
      fakeFetch(() =>
        jsonResponse(
          { error: 'not_allowed_by_profile', message: 'no hours' },
          403,
        ),
      ),
    );
    await expect(c.stats(Q)).rejects.toThrow('no hours');
  });

  it('maps a network failure to the error state', async () => {
    const c = new ApiClient({
      api: '/x',
      fetch: () => () => Promise.reject(new TypeError('offline')),
    });
    await expect(c.meta()).rejects.toMatchObject({
      code: 'network',
      state: 'error',
    });
  });

  it('maps an unreadable error body to the error state', async () => {
    const c = client(fakeFetch(() => new Response('<html>', { status: 502 })));
    await expect(c.meta()).rejects.toMatchObject({
      state: 'error',
      status: 502,
    });
  });

  it('reads the access log as CSV, with the next id from the header', async () => {
    const f = fakeFetch(
      () =>
        new Response('at,actor\n1,a\n', {
          headers: { 'x-zaehlwerk-next': '42' },
        }),
    );
    const page = await client(f).accessLogCsv({ limit: 1000, before: '99' });
    expect(page).toEqual({ csv: 'at,actor\n1,a\n', next: '42' });
    expect(f.calls).toEqual([
      '/zw/api/v1/access-log?format=csv&limit=1000&before=99',
    ]);
    expect(f.inits[0]).toMatchObject({ headers: { accept: 'text/csv' } });
  });

  it('asks for one stats answer as CSV and returns the server text', async () => {
    const f = fakeFetch(() => new Response('profile,k\r\nx,5\r\n'));
    const c = client(f);
    const q = {
      metrics: ['events' as const],
      dimensions: ['device'],
      period: { from: '2026-12-01', to: '2026-12-02' },
    };
    expect(await c.statsCsv(q)).toBe('profile,k\r\nx,5\r\n');
    expect(await c.statsCsv(q)).toBe('profile,k\r\nx,5\r\n');
    expect(f.calls).toEqual([
      '/zw/api/v1/stats?metrics=events&dimension=device&from=2026-12-01&to=2026-12-02&format=csv',
      '/zw/api/v1/stats?metrics=events&dimension=device&from=2026-12-01&to=2026-12-02&format=csv',
    ]);
    expect(f.inits[0]).toMatchObject({ headers: { accept: 'text/csv' } });
    await expect(
      client(
        fakeFetch(() => new Response('{"error":"forbidden"}', { status: 403 })),
      ).statsCsv(q),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('has no next id on the last CSV page, and maps a refusal', async () => {
    const last = await client(
      fakeFetch(() => new Response('x\n')),
    ).accessLogCsv();
    expect(last.next).toBeNull();
    await expect(
      client(
        fakeFetch(() => jsonResponse({ error: 'not_allowed_by_profile' }, 403)),
      ).accessLogCsv(),
    ).rejects.toMatchObject({ state: 'refused' });
    await expect(
      client(fakeFetch(() => new Response('', { status: 500 }))).accessLogCsv(),
    ).rejects.toMatchObject({ state: 'error' });
  });

  it('sends the access-log filters, also for the CSV', async () => {
    const f = fakeFetch((url) =>
      url.searchParams.get('format') === 'csv'
        ? new Response('x\n')
        : jsonResponse({ entries: [], next: null }),
    );
    const c = client(f);
    await c.accessLog({ limit: 50, actor: 'a.b', outcome: 'answered' });
    await c.accessLogCsv({ actor: 'a.b', outcome: 'invalid_question' });
    expect(f.calls).toEqual([
      '/zw/api/v1/access-log?limit=50&actor=a.b&outcome=answered',
      '/zw/api/v1/access-log?format=csv&actor=a.b&outcome=invalid_question',
    ]);
  });
});

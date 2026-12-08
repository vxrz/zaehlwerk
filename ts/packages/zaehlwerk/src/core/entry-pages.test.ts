import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import type { ZaehlwerkConfig } from './config.js';
import { ZaehlwerkConfigError } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const D1 = { from: '2026-12-01', to: '2026-12-01' };
const BOTH = { from: '2026-12-01', to: '2026-12-02' };
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

function make(extra: Partial<ZaehlwerkConfig> = {}) {
  const db = new DatabaseSync(':memory:');
  const zw = createZaehlwerk({
    profile: 'product',
    database: db,
    app: 'shop',
    jobs: 'manual',
    identify: (req) => (req as { user: string }).user,
    authorize: () => true,
    entryPages: true,
    now: () => T('2026-12-01T09:00:00Z'),
    ...extra,
  });
  open.push(zw);
  return { zw, db };
}

/** People `prefix`1..n view `route` at `at`. */
async function views(
  zw: Zaehlwerk,
  route: string,
  at: string,
  prefix: string,
  n: number,
) {
  for (let i = 1; i <= n; i++)
    await zw.record({
      method: 'GET',
      route,
      status: 200,
      contentType: 'text/html',
      at: T(at),
      headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0' },
      remoteAddress: '198.51.100.7',
      request: { user: `${prefix}${String(i)}` },
    });
}

function refused(config: Partial<ZaehlwerkConfig>): string {
  try {
    describeConfiguration({ profile: 'product', ...config });
  } catch (e) {
    if (e instanceof ZaehlwerkConfigError) return e.setting;
    throw e;
  }
  return 'started';
}

describe('entry pages: configuration', () => {
  it('needs the profile to allow them, k of at least min_k, a hash and hour resolution', () => {
    expect(refused({ entryPages: true })).toBe('started');
    expect(refused({ entryPages: false })).toBe('started');
    expect(refused({ entryPages: 'yes' as never })).toBe('entryPages');
    expect(refused({ entryPages: true, k: 4 })).toBe('entryPages');
    expect(refused({ profile: 'public-site', entryPages: true })).toBe(
      'entryPages',
    );
    expect(refused({ profile: 'public-site', entryPages: true, k: 5 })).toBe(
      'started',
    );
    expect(refused({ profile: 'internal-betrvg', entryPages: true })).toBe(
      'entryPages',
    );
    // A user id counts only when the host passes identify.
    const hashless = {
      id: 'hashless',
      for: 'Apps without a visitor hash',
      extends: 'product' as const,
      visitor: { identity: ['user_id'] },
    };
    expect(refused({ profile: hashless as never, entryPages: true })).toBe(
      'entryPages',
    );
    // A works agreement may allow them, but not under day resolution.
    const agreed = {
      id: 'works-agreement',
      for: 'Internal tools whose works agreement covers entry pages',
      extends: 'internal-betrvg' as const,
      entry_pages: { allowed: true },
    };
    expect(refused({ profile: agreed, entryPages: true })).toBe('entryPages');
    expect(
      refused({
        profile: { ...agreed, time_resolution: 'hour' },
        entryPages: true,
      }),
    ).toBe('started');
  });
});

describe('entry pages: day close and questions', () => {
  /*
   * 2026-12-01: 10 people view /a only (single-page visitors); 3 view /b,
   * then /a an hour later; 8 view /c twice; 7 view /d and /c in the same
   * hour (entry unknown). V = 28, R(/a) = 13: /a's entry cell (10) is 3
   * below its route's visitors, so it is hidden, and /b (3) is below k.
   * 2026-12-02: 6 people view /a only.
   */
  async function seeded() {
    const made = make();
    const { zw } = made;
    await views(zw, '/a', '2026-12-01T09:10:00Z', 'a', 10);
    await views(zw, '/b', '2026-12-01T09:20:00Z', 'b', 3);
    await views(zw, '/a', '2026-12-01T10:20:00Z', 'b', 3);
    await views(zw, '/c', '2026-12-01T09:30:00Z', 'c', 8);
    await views(zw, '/c', '2026-12-01T11:30:00Z', 'c', 8);
    await views(zw, '/d', '2026-12-01T09:40:00Z', 'd', 7);
    await views(zw, '/c', '2026-12-01T09:50:00Z', 'd', 7);
    await views(zw, '/a', '2026-12-02T09:10:00Z', 'e', 6);
    await zw.runJobs(T('2026-12-03T00:10:00Z'));
    return made;
  }

  it('stores entry cells and single-page visitors per day', async () => {
    const { db } = await seeded();
    const rows = db
      .prepare(
        "SELECT day, grouping, name, events, visitors FROM zw_rollup_day WHERE grouping IN ('entry', 'single_page') ORDER BY day, grouping, name",
      )
      .all();
    expect(rows).toEqual([
      {
        day: '2026-12-01',
        grouping: 'entry',
        name: '',
        events: 0,
        visitors: 7,
      },
      {
        day: '2026-12-01',
        grouping: 'entry',
        name: '/a',
        events: 0,
        visitors: 10,
      },
      {
        day: '2026-12-01',
        grouping: 'entry',
        name: '/b',
        events: 0,
        visitors: 3,
      },
      {
        day: '2026-12-01',
        grouping: 'entry',
        name: '/c',
        events: 0,
        visitors: 8,
      },
      {
        day: '2026-12-01',
        grouping: 'single_page',
        name: '',
        events: 0,
        visitors: 10,
      },
      {
        day: '2026-12-02',
        grouping: 'entry',
        name: '/a',
        events: 0,
        visitors: 6,
      },
      {
        day: '2026-12-02',
        grouping: 'single_page',
        name: '',
        events: 0,
        visitors: 6,
      },
    ]);
  });

  it('answers entry routes per day, hiding a cell near its route and the one below k', async () => {
    const { zw } = await seeded();
    expect(
      await zw.ask('admin', {
        metrics: ['visitors'],
        dimensions: ['entry_route'],
        period: D1,
      }),
    ).toMatchObject({
      k: 5,
      rows: [
        { entry_route: '', visitors: 7 },
        { entry_route: '/a', visitors: null },
        { entry_route: '/b', visitors: null },
        { entry_route: '/c', visitors: 8 },
      ],
      suppressed: [
        { cell: { entry_route: '/a' }, reason: 'complementary' },
        { cell: { entry_route: '/b' }, reason: 'below_k' },
      ],
      partial: [],
    });
  });

  it('adds up only shown days, and the share divides by the views of the same days', async () => {
    const { zw } = await seeded();
    expect(
      await zw.ask('admin', {
        metrics: ['visitor_days'],
        dimensions: ['entry_route'],
        period: BOTH,
      }),
    ).toMatchObject({
      rows: [
        { entry_route: '', visitor_days: 7 },
        { entry_route: '/a', visitor_days: 6 },
        { entry_route: '/b', visitor_days: null },
        { entry_route: '/c', visitor_days: 8 },
      ],
      partial: [{ cell: { entry_route: '/a' } }],
    });
    expect(
      await zw.ask('admin', {
        metrics: ['single_page_visitors', 'single_page_share'],
        period: BOTH,
        granularity: 'day',
      }),
    ).toMatchObject({
      rows: [
        {
          bucket: '2026-12-01T00:00:00Z',
          single_page_visitors: 10,
          single_page_share: 0.3571,
        },
        {
          bucket: '2026-12-02T00:00:00Z',
          single_page_visitors: 6,
          single_page_share: 1,
        },
      ],
      suppressed: [],
    });
    expect(
      await zw.ask('admin', {
        metrics: ['single_page_share', 'single_page_visitors'],
        period: BOTH,
      }),
    ).toMatchObject({
      rows: [{ single_page_visitors: 16, single_page_share: 0.4706 }],
    });
  });

  it('lists entry_route in meta and answers it over HTTP', async () => {
    const { zw } = await seeded();
    const meta = await zw.handler(
      new Request('http://app.example/zw/api/v1/meta'),
    );
    expect(
      ((await meta.json()) as { dimensions: string[] }).dimensions,
    ).toContain('entry_route');
    const res = await zw.handler(
      new Request(
        'http://app.example/zw/api/v1/stats?metrics=single_page_visitors&period=2026-12-02..2026-12-02',
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      rows: [{ single_page_visitors: 6 }],
    });
  });

  it('refuses malformed entry questions, and entry pages that are not configured', async () => {
    const { zw } = make();
    const error = async (
      q: Record<string, unknown>,
      z: Zaehlwerk = zw,
    ): Promise<string> => {
      const a = await z.ask('admin', { period: D1, ...q } as never);
      return 'error' in a ? a.error : 'answered';
    };
    const entry = { metrics: ['visitors'], dimensions: ['entry_route'] };
    expect(await error(entry)).toBe('answered');
    expect(await error({ metrics: ['single_page_visitors'] })).toBe('answered');
    expect(
      await error({ ...entry, dimensions: ['entry_route', 'device'] }),
    ).toBe('invalid_question');
    expect(await error({ ...entry, filters: { device: ['mobile'] } })).toBe(
      'invalid_question',
    );
    expect(await error({ ...entry, metrics: ['events'] })).toBe(
      'invalid_question',
    );
    expect(await error({ ...entry, granularity: 'hour' })).toBe(
      'invalid_question',
    );
    expect(await error({ ...entry, period: BOTH })).toBe('invalid_question');
    expect(await error({ metrics: ['single_page_visitors', 'visitors'] })).toBe(
      'invalid_question',
    );
    expect(
      await error({
        metrics: ['single_page_visitors'],
        dimensions: ['route'],
      }),
    ).toBe('invalid_question');
    expect(
      await error({
        metrics: ['visitors'],
        filters: { entry_route: ['/a'] },
      }),
    ).toBe('invalid_question');

    const { zw: plain } = make({ entryPages: false });
    expect(await error(entry, plain)).toBe('invalid_question');
    const { zw: betrvg } = make({
      profile: 'internal-betrvg',
      entryPages: undefined,
    });
    expect(await error(entry, betrvg)).toBe('not_allowed_by_profile');
    expect(await error({ metrics: ['single_page_share'] }, betrvg)).toBe(
      'not_allowed_by_profile',
    );
  });
});

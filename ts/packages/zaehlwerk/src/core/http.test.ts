import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessEntry } from '../query/index.js';
import type { Action, RecordInput, ZaehlwerkConfig } from './config.js';
import { csvCell, statsCsv } from './http.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
const open: Zaehlwerk[] = [];
const drops: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const zw of open.splice(0)) await zw.close();
  for (const d of drops.splice(0)) await d();
});
afterAll(async () => {
  await pool?.end();
});

type Db = { database: ZaehlwerkConfig['database']; tablePrefix: string };
const backends: [string, () => Db, boolean][] = [
  [
    'sqlite',
    () => ({ database: new DatabaseSync(':memory:'), tablePrefix: 'zw_' }),
    false,
  ],
  [
    'postgres',
    () => {
      if (pool === undefined) throw new Error('ZW_TEST_PG_URL is not set');
      const tablePrefix = `h${randomBytes(6).toString('hex')}_`;
      drops.push(async () => {
        const { rows } = await pool.query<{ t: string }>(
          `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${tablePrefix}'`,
        );
        for (const r of rows) await pool.query(`DROP TABLE IF EXISTS ${r.t}`);
      });
      return { database: pool, tablePrefix };
    },
    pgUrl === undefined,
  ],
];

const BASE = 'http://localhost/zw/api/v1';
const get = (path: string) => new Request(`${BASE}${path}`);
const view = (u: number, route: string): RecordInput => ({
  method: 'GET',
  route,
  status: 200,
  contentType: 'text/html',
  headers: { 'user-agent': UA },
  remoteAddress: `198.51.100.${String(u)}`,
  at: T('2026-12-01T09:00:00Z'),
});

describe.each(backends)('HTTP API on %s', (_label, mkDb, skip) => {
  describe.skipIf(skip)('suite', () => {
    function make(
      profile: ZaehlwerkConfig['profile'],
      rights: Action[] = ['view', 'admin', 'audit'],
      extra: Partial<ZaehlwerkConfig> = {},
    ) {
      const entries: AccessEntry[] = [];
      const seen: unknown[] = [];
      const zw = createZaehlwerk({
        profile,
        ...mkDb(),
        app: 'steward',
        jobs: 'manual',
        onWarning: () => undefined,
        onAccess: (e) => {
          entries.push(e);
        },
        authorize: (req, action) => {
          seen.push(req);
          return rights.includes(action);
        },
        ...extra,
      });
      open.push(zw);
      return { zw, entries, seen };
    }
    const json = async (res: Response) => (await res.json()) as never;

    async function seeded(
      profile: ZaehlwerkConfig['profile'] = 'internal-betrvg',
    ) {
      const h = make(profile, undefined, {
        collector: { routes: ['/processes/:id'] },
        props: { 'process.run_started': ['trigger'] },
        events: ['report.exported'],
      });
      for (let u = 1; u <= 6; u++) await h.zw.record(view(u, '/processes/:id'));
      await h.zw.runJobs(T('2026-12-02T00:10:00Z'));
      return h;
    }

    it('routes exactly three paths and sets the headers', async () => {
      const { zw } = make('product');
      for (const p of [
        '/zw/api/v1/other',
        '/zw/api/v1/meta/',
        '/zw/collect',
        '/x',
      ]) {
        const res = await zw.handler(new Request(`http://localhost${p}`));
        expect(res.status, p).toBe(404);
        expect(await json(res)).toEqual({ error: 'not_found' });
      }
      for (const method of ['POST', 'HEAD', 'DELETE']) {
        const res = await zw.handler(new Request(`${BASE}/stats`, { method }));
        expect(res.status).toBe(405);
        expect(res.headers.get('allow')).toBe('GET');
      }
      const res = await zw.handler(get('/meta'));
      expect(res.headers.get('content-type')).toBe(
        'application/json; charset=utf-8',
      );
      expect(res.headers.get('cache-control')).toBe('no-store');
    });

    it('checks authorization first, and the rights per endpoint', async () => {
      const none = make('product', []);
      for (const p of ['/meta', '/stats?bogus=1', '/access-log?limit=x']) {
        const res = await none.zw.handler(get(p));
        expect(res.status, p).toBe(403);
        expect(await json(res)).toEqual({ error: 'forbidden' });
      }
      expect(none.entries).toEqual([]);
      const view = make('product', ['view']);
      expect((await view.zw.handler(get('/meta'))).status).toBe(200);
      expect((await view.zw.handler(get('/access-log'))).status).toBe(403);
      for (const right of ['audit', 'admin'] as const) {
        const h = make('product', [right]);
        expect((await h.zw.handler(get('/access-log'))).status).toBe(200);
        expect((await h.zw.handler(get('/meta'))).status).toBe(403);
      }
    });

    it('hands authorize the framework request, else the web request', async () => {
      const { zw, seen } = make('product');
      const own = { framework: true };
      await zw.handler(get('/meta'), { request: own });
      expect(seen.every((r) => r === own)).toBe(true);
      seen.length = 0;
      const web = get('/meta');
      await zw.handler(web);
      expect(seen.every((r) => r === web)).toBe(true);
    });

    it('answers 500 without detail when authorize throws or rejects', async () => {
      for (const authorize of [
        () => {
          throw new Error('secret db password');
        },
        () => Promise.reject(new Error('secret db password')),
      ]) {
        const { zw } = make('product', [], { authorize });
        const res = await zw.handler(get('/meta'));
        expect(res.status).toBe(500);
        expect(await res.text()).toBe('{"error":"internal"}');
      }
    });

    it('answers 503 after close()', async () => {
      const { zw } = make('product');
      await zw.close();
      const res = await zw.handler(get('/meta'));
      expect(res.status).toBe(503);
    });

    it('meta lists the profile, rights, routes and event names', async () => {
      const { zw } = await seeded();
      const meta = await json(await zw.handler(get('/meta'), {}));
      expect(meta).toMatchObject({
        profile: 'internal-betrvg',
        k: 5,
        granularities: ['day'],
        dimensions: [
          'kind',
          'name',
          'route',
          'module',
          'device',
          'prop.trigger',
        ],
        modules: { depth: 1 },
        max_period_days: 366,
        retention: { raw_days: 'day_close', rollup_hour_months: null },
        last_day_close: '2026-12-01',
        day_close_overdue: expect.any(Boolean) as boolean,
        rights: { view: true, admin: true, audit: true },
        access_log: true,
        access_log_exportable: true,
        routes: ['/processes/:id'],
        events: ['process.run_started', 'report.exported'],
      });
      const limited = make('product', ['view']);
      expect(
        (await json(await limited.zw.handler(get('/meta')))) as object,
      ).toMatchObject({
        rights: { view: true, admin: false, audit: false },
        granularities: ['day', 'hour'],
        access_log_exportable: false,
        routes: [],
      });
    });

    it('stats maps parameters onto a question and answers through ask', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T('2026-12-03T10:00:00Z'));
      const { zw, entries } = await seeded();
      const q =
        '/stats?metrics=events,visitors&dimension=route&filter.device=desktop&granularity=day&period=2d';
      const res = await zw.handler(get(q), { actor: 'anna' });
      expect(res.status).toBe(200);
      expect(await json(res)).toMatchObject({
        profile: 'internal-betrvg',
        k: 5,
      });
      const plain = await zw.handler(
        get(
          '/stats?metrics=events,visitors&dimension=route&granularity=day&period=2d',
        ),
      );
      expect(((await json(plain)) as { rows: unknown[] }).rows).toContainEqual({
        bucket: '2026-12-01T00:00:00Z',
        route: '/processes/:id',
        events: 6,
        visitors: 6,
      });
      entries.pop();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actor: 'anna',
        action: 'stats',
        question: {
          metrics: ['events', 'visitors'],
          dimensions: ['route'],
          filters: { device: ['desktop'] },
          granularity: 'day',
          period: { from: '2026-12-01', to: '2026-12-02' },
        },
      });
      // Repeated and ranged forms.
      const r = await zw.handler(
        get(
          '/stats?metrics=events&dimension=route&dimension=device&period=2026-12-01..2026-12-01',
        ),
      );
      expect(r.status).toBe(200);
      const f = await zw.handler(
        get('/stats?metrics=events&from=2026-12-01&to=2026-12-01'),
      );
      expect(f.status).toBe(200);
      const ident = make('product', undefined, { identify: () => 'u-admin' });
      await ident.zw.handler(get('/stats?metrics=events&period=1d'));
      expect(ident.entries[0]?.actor).toBe('u-admin');
    });

    it('stats refuses what the profile forbids and malformed input', async () => {
      const { zw, entries } = await seeded();
      const p = 'period=2026-12-01..2026-12-01';
      const profileRefusal = await zw.handler(
        get(`/stats?metrics=events&dimension=country&${p}`),
      );
      expect(profileRefusal.status).toBe(403);
      expect(await json(profileRefusal)).toMatchObject({
        error: 'not_allowed_by_profile',
      });
      const hour = await zw.handler(
        get(`/stats?metrics=events&granularity=hour&${p}`),
      );
      expect(hour.status).toBe(403);
      const asked = entries.length;
      const bad = [
        '/stats',
        `/stats?${p}`,
        '/stats?metrics=events',
        `/stats?metrics=events&${p}&from=2026-12-01&to=2026-12-01`,
        '/stats?metrics=events&period=0d',
        '/stats?metrics=events&period=1w',
        '/stats?metrics=events&period=2026-13-01..2026-13-02',
        '/stats?metrics=events&from=2026-12-01',
        `/stats?metrics=events&metrics=&${p}`,
        `/stats?metrics=events&${p}&extra=1`,
        `/stats?metrics=events&${p}&period=1d`,
        `/stats?metrics=events&${p}&filter.device=a&filter.device=b`,
        `/stats?metrics=events&${p}&filter.device=`,
      ];
      for (const path of bad) {
        const res = await zw.handler(get(path));
        expect(res.status, path).toBe(400);
        expect(await json(res), path).toMatchObject({
          error: 'invalid_question',
          message: expect.any(String) as string,
        });
      }
      expect(entries.length).toBe(asked);
      // Refused by the query layer itself.
      const q = await zw.handler(get(`/stats?metrics=bogus&${p}`));
      expect(q.status).toBe(400);
      const three = await zw.handler(
        get(`/stats?metrics=events&dimension=name,route,device&${p}`),
      );
      expect(three.status).toBe(400);
      // A period running backwards passes the cap and is refused by ask.
      const back = await zw.handler(
        get('/stats?metrics=events&from=2026-12-02&to=2026-12-01'),
      );
      expect(back.status).toBe(400);
      expect(await json(back)).toMatchObject({ error: 'invalid_question' });
    });

    it('caps the period at maxPeriodDays for the API only', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T('2026-12-03T10:00:00Z'));
      const { zw } = make('product', undefined, { maxPeriodDays: 7 });
      const ok = await zw.handler(get('/stats?metrics=events&period=7d'));
      expect(ok.status).toBe(200);
      for (const q of [
        'period=8d',
        'period=2026-01-01..2026-12-31',
        'from=2026-11-01&to=2026-11-08',
      ]) {
        const res = await zw.handler(get(`/stats?metrics=events&${q}`));
        expect(res.status, q).toBe(400);
        expect(((await json(res)) as { message: string }).message).toContain(
          '7',
        );
      }
      const a = await zw.ask('x', {
        metrics: ['events'],
        period: { from: '2026-01-01', to: '2026-12-01' },
      });
      expect('error' in a).toBe(false);
    });

    it('serves the access log newest first with paging, and logs the read', async () => {
      const { zw, entries } = await seeded();
      for (let i = 0; i < 3; i++)
        await zw.handler(
          get('/stats?metrics=events&period=2026-12-01..2026-12-01'),
          { actor: `a${String(i)}` },
        );
      const page1 = (await json(
        await zw.handler(get('/access-log?limit=2'), { actor: 'auditor' }),
      )) as {
        entries: { at: string; actor: string; action: string }[];
        next: string;
      };
      expect(page1.entries.map((e) => e.actor)).toEqual(['auditor', 'a2']);
      expect(page1.entries[0]?.at).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
      expect(page1.next).toEqual(expect.any(String));
      const page2 = (await json(
        await zw.handler(get(`/access-log?limit=2&before=${page1.next}`), {
          actor: 'auditor',
        }),
      )) as {
        entries: { actor: string; action: string }[];
        next: string | null;
      };
      expect(page2.entries.map((e) => e.actor)).toEqual(['a1', 'a0']);
      expect(page1.entries[0]?.action).toBe('access_log');
      expect(page2.next).toBeNull();
      expect(entries.filter((e) => e.action === 'access_log')).toHaveLength(2);
      for (const q of [
        'limit=0',
        'limit=1001',
        'before=x',
        'format=xml',
        'a=1',
      ])
        expect((await zw.handler(get(`/access-log?${q}`))).status, q).toBe(400);
    });

    it('records the outcome and filters the access log by actor and outcome', async () => {
      const { zw, entries } = await seeded();
      const ok = 'metrics=events&period=2026-12-01..2026-12-01';
      await zw.handler(get(`/stats?${ok}`), { actor: 'anna' });
      await zw.handler(
        get('/stats?metrics=events&dimension=country&period=1d'),
        {
          actor: 'anna',
        },
      );
      await zw.handler(
        get('/stats?metrics=events&dimension=route,kind&period=1d'),
        { actor: 'bert' },
      );
      type Page = {
        entries: { actor: string; action: string; outcome: string | null }[];
        next: string | null;
      };
      const page = async (q: string) =>
        (await json(
          await zw.handler(get(`/access-log${q}`), { actor: 'auditor' }),
        )) as Page;
      const all = await page('');
      expect(all.entries.map((e) => [e.actor, e.outcome])).toEqual([
        ['auditor', 'answered'],
        ['bert', 'invalid_question'],
        ['anna', 'not_allowed_by_profile'],
        ['anna', 'answered'],
      ]);
      expect((await page('?actor=anna')).entries).toHaveLength(2);
      expect(
        (await page('?actor=anna&outcome=answered')).entries.map(
          (e) => e.outcome,
        ),
      ).toEqual(['answered']);
      expect(
        (await page('?outcome=invalid_question')).entries.map((e) => e.actor),
      ).toEqual(['bert']);
      // Exact match, not a prefix or a pattern.
      expect((await page('?actor=ann')).entries).toEqual([]);
      expect((await page('?actor=%25')).entries).toEqual([]);
      // Paging keeps the filter and stays on the id.
      const first = await page('?actor=anna&limit=1');
      expect(first.entries).toHaveLength(1);
      const second = await page(
        `?actor=anna&limit=1&before=${first.next ?? ''}`,
      );
      expect(second.entries.map((e) => e.outcome)).toEqual(['answered']);
      expect(second.next).toBeNull();
      // The auditor's own reads are on record with their filters.
      expect(
        entries
          .filter((e) => e.action === 'access_log')
          .map((e) => e.question)
          .slice(0, 3),
      ).toEqual([
        { format: 'json', limit: 100 },
        { format: 'json', limit: 100, actor: 'anna' },
        { format: 'json', limit: 100, actor: 'anna', outcome: 'answered' },
      ]);
      const stored = (await page('?actor=auditor&limit=1')).entries[0];
      expect(stored).toMatchObject({
        action: 'access_log',
        outcome: 'answered',
      });
      for (const q of [
        'actor=',
        'actor=a&actor=b',
        'outcome=maybe',
        'outcome=',
        'outcome=answered&outcome=answered',
        'outcome=ANSWERED',
      ])
        expect((await zw.handler(get(`/access-log?${q}`))).status, q).toBe(400);
    });

    it('answers stats as CSV with the rows of the JSON answer', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T('2026-12-03T10:00:00Z'));
      const { zw, entries } = await seeded();
      const q =
        'metrics=events,visitors&dimension=route&granularity=day&period=2d';
      const asJson = (await json(await zw.handler(get(`/stats?${q}`)))) as {
        rows: Record<string, unknown>[];
      };
      const res = await zw.handler(get(`/stats?${q}&format=csv`), {
        actor: 'anna',
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(res.headers.get('content-disposition')).toBe(
        'attachment; filename="zaehlwerk-stats-2026-12-01_2026-12-02.csv"',
      );
      expect(res.headers.get('cache-control')).toBe('no-store');
      const lines = (await res.text()).split('\r\n');
      expect(lines.slice(0, 4)).toEqual([
        'profile,k,suppressed_rows,from,to',
        'internal-betrvg,5,hide,2026-12-01,2026-12-02',
        '',
        'bucket,route,events,visitors,partial,suppressed',
      ]);
      expect(asJson.rows.length).toBeGreaterThan(0);
      expect(lines.slice(4, -1)).toEqual(
        asJson.rows.map((r) =>
          [r.bucket, r.route, r.events, r.visitors, '', ''].join(','),
        ),
      );
      // Every key of a JSON row is a column of the CSV.
      const columns = (lines[3] ?? '').split(',');
      for (const row of asJson.rows)
        for (const key of Object.keys(row)) expect(columns).toContain(key);
      // The export is a question, logged like the JSON one.
      expect(entries.find((e) => e.actor === 'anna')).toMatchObject({
        action: 'stats',
        outcome: 'answered',
        question: { metrics: ['events', 'visitors'], dimensions: ['route'] },
      });
      for (const bad of ['format=xml', 'format=', 'format=csv&format=csv'])
        expect((await zw.handler(get(`/stats?${q}&${bad}`))).status, bad).toBe(
          400,
        );
      // A refusal stays JSON.
      const refused = await zw.handler(
        get('/stats?metrics=events&dimension=country&period=1d&format=csv'),
      );
      expect(refused.status).toBe(403);
      expect(refused.headers.get('content-type')).toContain('application/json');
    });

    it('answers a question with kind through the API', async () => {
      const { zw } = await seeded();
      const res = await zw.handler(
        get(
          '/stats?metrics=events&dimension=kind&period=2026-12-01..2026-12-01',
        ),
      );
      expect(res.status).toBe(200);
      expect(await json(res)).toMatchObject({
        rows: [{ kind: 'view', events: 6 }],
      });
      const both = await zw.handler(
        get(
          '/stats?metrics=events&dimension=route&filter.kind=view&period=2026-12-01..2026-12-01',
        ),
      );
      expect(both.status).toBe(400);
    });

    it('exports CSV only where the profile says so, defusing formulas', async () => {
      const { zw } = await seeded();
      await zw.handler(
        get('/stats?metrics=events&period=2026-12-01..2026-12-01'),
        { actor: '=HYPERLINK("x")' },
      );
      const res = await zw.handler(get('/access-log?format=csv'));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(res.headers.get('content-disposition')).toBe(
        'attachment; filename="zaehlwerk-access-log.csv"',
      );
      const lines = (await res.text()).split('\r\n');
      expect(lines[0]).toBe('at,actor,action,outcome,question');
      expect(lines[2]).toContain(`"'=HYPERLINK(""x"")"`);
      expect(lines[2]).toContain(',stats,answered,"{""metrics""');

      const product = make('product');
      const no = await product.zw.handler(get('/access-log?format=csv'), {
        actor: 'curious-admin',
      });
      expect(no.status).toBe(403);
      expect(await json(no)).toMatchObject({ error: 'not_allowed_by_profile' });
      // The refused export is on record like a refused question.
      expect(product.entries).toMatchObject([
        {
          actor: 'curious-admin',
          action: 'access_log',
          outcome: 'not_allowed_by_profile',
          question: { format: 'csv' },
        },
      ]);
      const page = await json(await product.zw.handler(get('/access-log')));
      expect(page).toMatchObject({
        entries: [
          { actor: 'anonymous', action: 'access_log' },
          { actor: 'curious-admin', action: 'access_log' },
        ],
      });
    });

    it('refuses the access log when it is off, and defaults the actor', async () => {
      const off = make('public-site', undefined, { accessLog: false });
      const res = await off.zw.handler(get('/access-log'));
      expect(res.status).toBe(403);
      expect(await json(res)).toMatchObject({
        error: 'not_allowed_by_profile',
      });
      const { zw, entries } = make('product');
      await zw.handler(get('/stats?metrics=events&period=1d'));
      expect(entries[0]?.actor).toBe('anonymous');
    });
  });
});

describe('csvCell', () => {
  it('quotes per RFC 4180', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
  });

  it.each([
    ['=', '=1+1', `"'=1+1"`],
    ['+', '+1', `"'+1"`],
    ['-', '-1', `"'-1"`],
    ['@', '@SUM(A1)', `"'@SUM(A1)"`],
    ['a tab', '\tx', `"'\tx"`],
    ['a CR', '\rx', `"'\rx"`],
    ['= and a quote', '=HYPERLINK("x")', `"'=HYPERLINK(""x"")"`],
  ])('quotes and prefixes a cell starting with %s', (_n, value, cell) => {
    expect(csvCell(value)).toBe(cell);
  });

  it('leaves a formula character inside a cell alone', () => {
    expect(csvCell('a=1')).toBe('a=1');
    expect(csvCell('/a-b')).toBe('/a-b');
  });

  it('writes a number as it is: -1 stays -1', () => {
    expect(csvCell(-1)).toBe('-1');
    expect(csvCell(0)).toBe('0');
    expect(csvCell('-1')).toBe(`"'-1"`);
  });
});

describe('statsCsv', () => {
  const answer = {
    profile: 'product',
    suppressed_rows: 'show' as const,
    k: 5,
    rows: [
      { bucket: '2026-12-01T00:00:00Z', route: '/a', events: 7, visitors: 6 },
      {
        bucket: '2026-12-01T00:00:00Z',
        route: '=evil',
        events: null,
        visitors: null,
      },
    ],
    suppressed: [
      {
        cell: { bucket: '2026-12-01T00:00:00Z', route: '=evil' },
        reason: 'below_k' as const,
      },
    ],
    partial: [{ cell: { bucket: '2026-12-01T00:00:00Z', route: '/a' } }],
  };
  const question = {
    metrics: ['events', 'visitors'] as ('events' | 'visitors')[],
    dimensions: ['route'],
    granularity: 'day' as const,
    period: { from: '2026-12-01', to: '2026-12-01' },
  };

  it('writes the first section, an empty line, then the rows', () => {
    expect(statsCsv(answer, question).split('\r\n')).toEqual([
      'profile,k,suppressed_rows,from,to',
      'product,5,show,2026-12-01,2026-12-01',
      '',
      'bucket,route,events,visitors,partial,suppressed',
      '2026-12-01T00:00:00Z,/a,7,6,true,',
      `2026-12-01T00:00:00Z,"'=evil",,,,below_k`,
      '',
    ]);
  });

  it('has a column for every key of a row', () => {
    const header = statsCsv(answer, question).split('\r\n')[3]?.split(',');
    for (const row of answer.rows)
      for (const key of Object.keys(row)) expect(header).toContain(key);
  });

  it('joins several reasons with a semicolon', () => {
    const cell = { bucket: '2026-12-01T00:00:00Z', route: '/a' };
    const csv = statsCsv(
      {
        ...answer,
        partial: [],
        suppressed: [
          { cell, reason: 'below_k' },
          { cell, reason: 'complementary' },
        ],
      },
      question,
    );
    expect(csv).toContain('/a,7,6,,below_k;complementary');
  });

  it('writes the header rows for an empty answer', () => {
    const plain = { ...question, granularity: undefined };
    expect(statsCsv({ ...answer, rows: [] }, plain)).toBe(
      [
        'profile,k,suppressed_rows,from,to',
        'product,5,show,2026-12-01,2026-12-01',
        '',
        'route,events,visitors,partial,suppressed',
        '',
      ].join('\r\n'),
    );
  });
});

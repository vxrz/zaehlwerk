import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { parse } from 'yaml';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { pgSyncBridge } from '../db/pg-sync.fixture.js';
import { sqliteAsync } from '../db/sqlite-async.fixture.js';
import { sqliteSync } from '../db/sqlite.js';
import type { ZwWarning } from '../jobs/index.js';
import type { ProfileId } from '../profiles.js';
import type { RecordInput, ZaehlwerkConfig } from './config.js';
import { ZaehlwerkConfigError } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0';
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

interface Backend {
  database: () => {
    database: ZaehlwerkConfig['database'];
    tablePrefix: string;
  };
  all: (
    db: ZaehlwerkConfig['database'],
    sql: string,
  ) => Promise<Record<string, unknown>[]>;
}

const sqlite: Backend = {
  database: () => ({
    database: new DatabaseSync(':memory:'),
    tablePrefix: 'zw_',
  }),
  all: (db, sql) =>
    Promise.resolve(
      (db as DatabaseSync).prepare(sql).all() as Record<string, unknown>[],
    ),
};

const postgres: Backend = {
  database: () => {
    if (pool === undefined) throw new Error('ZW_TEST_PG_URL is not set');
    const tablePrefix = `c${randomBytes(6).toString('hex')}_`;
    drops.push(async () => {
      const { rows } = await pool.query<{ t: string }>(
        `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${tablePrefix}'`,
      );
      for (const r of rows) await pool.query(`DROP TABLE IF EXISTS ${r.t}`);
    });
    return { database: pool, tablePrefix };
  },
  all: async (db, sql) =>
    (await (db as pg.Pool).query(sql)).rows as Record<string, unknown>[],
};

// How to read back what a database given as a custom executor holds.
const readers = new WeakMap<
  object,
  (sql: string) => Record<string, unknown>[]
>();

/** SQLite behind an asynchronous executor: needs `dialect: 'sqlite'`. */
const sqliteAsyncExecutor: Backend = {
  database: () => {
    const sync = sqliteSync(new DatabaseSync(':memory:'));
    const database = { async: sqliteAsync(sync), dialect: 'sqlite' as const };
    readers.set(database, (sql) => sync.all(sql));
    return { database, tablePrefix: 'zw_' };
  },
  all: (db, sql) => Promise.resolve(readers.get(db)?.(sql) ?? []),
};

/** PostgreSQL behind a synchronous executor: needs `dialect: 'postgres'`. */
const postgresSyncExecutor: Backend = {
  database: () => {
    if (pgUrl === undefined) throw new Error('ZW_TEST_PG_URL is not set');
    const bridge = pgSyncBridge(pgUrl);
    const tablePrefix = `c${randomBytes(6).toString('hex')}_`;
    const database = { sync: bridge, dialect: 'postgres' as const };
    readers.set(database, (sql) => bridge.all(sql));
    drops.push(async () => {
      const rows = bridge.all<{ t: string }>(
        `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${tablePrefix}'`,
      );
      for (const r of rows) bridge.run(`DROP TABLE IF EXISTS ${r.t}`);
      await bridge.close();
    });
    return { database, tablePrefix };
  },
  all: (db, sql) => Promise.resolve(readers.get(db)?.(sql) ?? []),
};

const backends: [string, Backend, boolean][] = [
  ['sqlite', sqlite, false],
  ['postgres', postgres, pgUrl === undefined],
  ['sqlite (async executor)', sqliteAsyncExecutor, false],
  ['postgres (sync executor)', postgresSyncExecutor, pgUrl === undefined],
];

const view = (extra: Partial<RecordInput> = {}): RecordInput => ({
  method: 'GET',
  route: '/processes/:id',
  status: 200,
  contentType: 'text/html',
  headers: { 'user-agent': UA },
  remoteAddress: '198.51.100.1',
  at: T('2026-12-01T09:00:00Z'),
  ...extra,
});

describe.each(backends)('createZaehlwerk on %s', (_label, backend, skip) => {
  describe.skipIf(skip)('suite', () => {
    function make(profile: ProfileId, extra: Partial<ZaehlwerkConfig> = {}) {
      const { database, tablePrefix } = backend.database();
      const warnings: ZwWarning[] = [];
      const zw = createZaehlwerk({
        profile,
        database,
        tablePrefix,
        app: 'steward',
        jobs: 'manual',
        onWarning: (w) => warnings.push(w),
        ...extra,
      });
      open.push(zw);
      const rows = (sql: string) =>
        backend.all(database, sql.replaceAll('zw_', tablePrefix));
      return { zw, warnings, rows };
    }

    it('runs the migrations on start', async () => {
      const { zw, rows } = make('product');
      await zw.ready;
      expect(await rows('SELECT COUNT(*) AS n FROM zw_events')).toEqual([
        { n: expect.anything() as unknown },
      ]);
    });

    it('records a view as its template and keeps no identifying value', async () => {
      const { zw, rows } = make('product');
      expect(
        await zw.record(
          view({
            headers: {
              'user-agent': UA,
              referer: 'https://intranet.example/wiki?q=1',
            },
          }),
        ),
      ).toEqual({ recorded: true });
      const stored = await rows('SELECT * FROM zw_events');
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        kind: 'view',
        name: '/processes/:id',
        referrer_host: 'intranet.example',
        device: 'desktop',
      });
      const text = JSON.stringify(stored);
      for (const s of ['198.51.100.1', 'Firefox', 'wiki', 'q=1'])
        expect(text).not.toContain(s);
    });

    it('says why a request was not recorded', async () => {
      const { zw, rows } = make('product', {
        routes: { exclude: ['/health*'] },
      });
      const cases: [Partial<RecordInput>, string][] = [
        [{ method: 'POST' }, 'not_a_view'],
        [{ contentType: 'application/json' }, 'not_a_view'],
        [{ status: 404 }, 'not_a_view'],
        [
          { headers: { 'user-agent': UA, 'sec-purpose': 'prefetch' } },
          'not_a_view',
        ],
        [{ route: null }, 'no_route'],
        [{ route: '/{*splat}' }, 'catch_all'],
        [{ route: '/healthz' }, 'excluded'],
        [{ headers: { 'user-agent': 'curl/8.5.0' } }, 'bot'],
      ];
      for (const [extra, reason] of cases)
        expect(await zw.record(view(extra)), reason).toEqual({
          recorded: false,
          reason,
        });
      expect(await zw.record(view({ route: '/docs/*' }))).toEqual({
        recorded: true,
      });
      expect(await rows('SELECT name FROM zw_events')).toEqual([
        { name: '/docs/*' },
      ]);
    });

    it("views: 'none' records no server views, but track still works", async () => {
      const { zw, rows } = make('product', { views: 'none' });
      expect(await zw.record(view())).toEqual({
        recorded: false,
        reason: 'not_a_view',
      });
      await zw.track('report.exported');
      expect(await rows('SELECT kind, name, visitor FROM zw_events')).toEqual([
        { kind: 'event', name: 'report.exported', visitor: null },
      ]);
    });

    it('computes the same visitor for a view, track() in withRequest and an explicit request', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T('2026-12-01T09:00:00Z'));
      const { zw, rows } = make('product', {
        identify: (req) => (req as { user: string }).user,
        props: { 'process.run_started': ['trigger'] },
      });
      const ctx = {
        headers: { 'user-agent': UA },
        remoteAddress: '198.51.100.1',
        request: { user: 'u-anna' },
      };
      await zw.record(view({ ...ctx }));
      await zw.withRequest(ctx, () =>
        zw.track('process.run_started', {
          trigger: 'manual',
          by: 'anna@example.com',
        }),
      );
      await zw.track(
        'process.run_started',
        { trigger: 'cron' },
        { request: ctx },
      );
      // Another person on the same address and browser counts apart.
      await zw.record(view({ ...ctx, request: { user: 'u-berta' } }));
      const stored = await rows(
        'SELECT kind, props, visitor FROM zw_events ORDER BY id',
      );
      const v = stored.map((r) => r.visitor);
      expect(v[0]).toBeTypeOf('string');
      expect(v[1]).toBe(v[0]);
      expect(v[2]).toBe(v[0]);
      expect(v[3]).not.toBe(v[0]);
      expect(JSON.stringify(stored)).not.toContain('anna');
    });

    it('reads the client address through trustProxy and warns once when it is off', async () => {
      const behind = (client: string) =>
        view({
          headers: { 'user-agent': UA, 'x-forwarded-for': client },
          remoteAddress: '10.0.0.1',
        });
      const off = make('public-site');
      await off.zw.record(behind('203.0.113.7'));
      await off.zw.record(behind('203.0.113.8'));
      const offRows = await off.rows('SELECT visitor FROM zw_events');
      expect(offRows[0]?.visitor).toBe(offRows[1]?.visitor);
      expect(off.warnings.map((w) => w.code)).toEqual([
        'forwarded_for_ignored',
      ]);

      const on = make('public-site', { trustProxy: 1 });
      await on.zw.record(behind('203.0.113.7'));
      await on.zw.record(behind('203.0.113.8'));
      const onRows = await on.rows('SELECT visitor FROM zw_events');
      expect(onRows[0]?.visitor).not.toBe(onRows[1]?.visitor);
      expect(on.warnings).toEqual([]);
    });

    it('end to end: record, runJobs, then ask', async () => {
      const { zw } = make('internal-betrvg');
      const visits: [string, number][] = [
        ['/processes', 6],
        ['/monitors', 5],
        ['/audit', 2],
      ];
      for (const [route, users] of visits)
        for (let u = 1; u <= users; u++)
          await zw.record(
            view({ remoteAddress: `198.51.100.${String(u)}`, route }),
          );
      const report = await zw.runJobs(T('2026-12-02T00:10:00Z'));
      expect(report.dayClose).toMatchObject({ ran: true, report: { days: 1 } });
      const a = await zw.ask('admin', {
        metrics: ['events', 'visitors'],
        dimensions: ['route'],
        period: { from: '2026-12-01', to: '2026-12-01' },
      });
      if ('error' in a) throw new Error(a.detail);
      // /audit is below k; /monitors is hidden too, so /audit cannot be
      // computed from the total. internal-betrvg leaves both rows out
      // (decision 0007).
      expect(a.suppressed_rows).toBe('hide');
      expect(a.rows).toEqual([{ route: '/processes', events: 6, visitors: 6 }]);
      expect(a.suppressed).toEqual([]);
    });

    it('a request starts an overdue day close in the background (Z13)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T('2026-12-01T13:00:00Z'));
      const { zw, warnings, rows } = make('internal-betrvg');
      for (let u = 1; u <= 5; u++)
        await zw.record(
          view({ remoteAddress: `198.51.100.${String(u)}`, at: Date.now() }),
        );
      expect(warnings).toEqual([]);
      vi.setSystemTime(T('2026-12-02T03:00:00Z'));
      await zw.record(view({ route: '/processes', at: Date.now() }));
      await zw.close(); // waits for the background run
      expect(warnings.map((w) => w.code)).toEqual(['day_close_overdue']);
      expect(await rows('SELECT name FROM zw_events')).toEqual([
        { name: '/processes' },
      ]);
      expect(
        await rows(
          "SELECT value FROM zw_meta WHERE name = 'job/day_close/last'",
        ),
      ).toEqual([{ value: '2026-12-01' }]);
    });

    it('loads invented history with a host clock, day by day (#91)', async () => {
      let t = T('2026-11-02T09:00:00Z');
      const { zw, rows } = make('internal-betrvg', { now: () => t });
      for (const day of ['2026-11-02', '2026-11-03', '2026-11-04']) {
        t = T(`${day}T09:00:00Z`);
        for (let u = 1; u <= 5; u++) {
          const request = {
            headers: { 'user-agent': UA },
            remoteAddress: `198.51.100.${String(u)}`,
          };
          await zw.record(view({ ...request, at: undefined }));
          await zw.track('setup.first_process', undefined, { request });
        }
        t += 18 * 3_600_000; // 03:00 the next day
        await zw.runJobs();
      }
      expect(await rows('SELECT day FROM zw_salt')).toEqual([]);
      expect(await rows('SELECT COUNT(*) AS n FROM zw_events')).toEqual([
        { n: expect.anything() as unknown },
      ]);
      const a = await zw.ask('admin', {
        metrics: ['events', 'visitor_days'],
        dimensions: ['name'],
        period: { from: '2026-11-02', to: '2026-11-04' },
      });
      if ('error' in a) throw new Error(a.detail);
      expect(a.rows).toEqual([
        { name: '/processes/:id', events: 15, visitor_days: 15 },
        { name: 'setup.first_process', events: 15, visitor_days: 15 },
      ]);
      // The access log is dated by the same clock.
      expect(await rows('SELECT at FROM zw_access_log')).toEqual([
        { at: expect.toSatisfy((v) => Number(v) === t) as unknown },
      ]);
    });

    it('records nothing dated on a closed day, and brings no salt back (#91)', async () => {
      let t = T('2026-12-02T03:00:00Z');
      const { zw, rows } = make('product', { now: () => t });
      await zw.record(view());
      await zw.runJobs();
      expect(await rows('SELECT day FROM zw_salt')).toEqual([]);
      expect(await zw.record(view())).toEqual({
        recorded: false,
        reason: 'day_closed',
      });
      t = T('2026-12-01T20:00:00Z'); // a clock that went back
      await zw.track('report.exported', undefined, {
        request: {
          headers: { 'user-agent': UA },
          remoteAddress: '198.51.100.9',
        },
      });
      expect(await rows('SELECT day FROM zw_salt')).toEqual([]);
      expect(await rows('SELECT name FROM zw_events')).toEqual([
        { name: '/processes/:id' },
      ]);
    });

    it('refuses an event without a person on a closed day, on every path (#228)', async () => {
      let t = T('2026-12-02T03:00:00Z');
      const { zw, rows } = make('product', {
        now: () => t,
        eventsWithoutPerson: ['monitor.check_ran'],
        props: { 'monitor.check_ran': ['result'] },
        collector: { origins: ['https://steward.example'] },
      });
      await zw.track('monitor.check_ran', { result: 'ok' });
      await zw.runJobs(); // closes 2026-12-01
      const before = await rows('SELECT name FROM zw_events');
      t = T('2026-12-01T20:00:00Z'); // a clock that went back
      // No visitor is computed, so only the day check can refuse these.
      await zw.track('monitor.check_ran', { result: 'ok' });
      expect(
        await zw.record(view({ headers: {}, remoteAddress: undefined })),
      ).toEqual({ recorded: false, reason: 'day_closed' });
      const beacon = await zw.handler(
        new Request('https://steward.example/zw/collect', {
          method: 'POST',
          headers: {
            'content-type': 'text/plain',
            origin: 'https://steward.example',
          },
          body: JSON.stringify({ route: '/processes/:id' }),
        }),
        { remoteAddress: '198.51.100.7' },
      );
      expect(beacon.status).toBeLessThan(500);
      expect(await rows('SELECT name FROM zw_events')).toEqual(before);
      // The same event dated on an open day is still recorded.
      t = T('2026-12-02T04:00:00Z');
      await zw.track('monitor.check_ran', { result: 'ok' });
      expect(await rows('SELECT name FROM zw_events')).toHaveLength(
        before.length + 1,
      );
    });

    it('refuses a clock that does not return integer milliseconds', async () => {
      const { zw } = make('product', { now: () => 1.5 });
      await expect(zw.track('report.exported')).rejects.toThrow(TypeError);
    });

    it("jobs: 'auto' starts the runner and close() stops it", async () => {
      const { zw } = make('product', { jobs: 'auto' });
      await zw.ready;
      await zw.close();
      await expect(zw.record(view())).rejects.toThrow('closed');
    });

    it('denies the HTTP API until the host configures authorize', async () => {
      const { zw } = make('product');
      const res = await zw.handler(
        new Request('http://localhost/zw/api/v1/meta'),
      );
      expect(res.status).toBe(403);
    });
  });
});

describe('createZaehlwerk startup', () => {
  it('refuses an unknown database naming the setting', () => {
    expect(() =>
      createZaehlwerk({ profile: 'product', database: {} as never }),
    ).toThrow(ZaehlwerkConfigError);
    try {
      createZaehlwerk({ profile: 'product', database: { query: 1 } });
    } catch (e) {
      expect((e as ZaehlwerkConfigError).setting).toBe('database');
    }
  });

  it('exposes basePath and passes warnings on, even to a throwing hook', () => {
    const seen: string[] = [];
    const a = createZaehlwerk({
      profile: 'product',
      database: new DatabaseSync(':memory:'),
      basePath: '/admin/analytics/',
      onWarning: (w) => seen.push(w.code),
    });
    open.push(a);
    expect(a.basePath).toBe('/admin/analytics');
    a.warn({ code: 'record_failed', message: 'x' });
    expect(seen).toEqual(['record_failed']);
    const b = createZaehlwerk({
      profile: 'product',
      database: new DatabaseSync(':memory:'),
      onWarning: () => {
        throw new Error('hook down');
      },
    });
    open.push(b);
    expect(b.basePath).toBe('/zw');
    expect(() => {
      b.warn({ code: 'record_failed', message: 'x' });
    }).not.toThrow();
  });

  // Scenario Z12, run from its YAML files: each `configure` step starts a
  // second instance on the same database.
  const dir = new URL('../../../../../spec/scenarios/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.startsWith('Z12-'));
  it('finds the Z12 scenario files', () => {
    expect(files.length).toBeGreaterThan(0);
  });
  interface Step {
    configure: Record<string, unknown>;
    expect: { error?: string; setting?: string; started?: true };
  }
  interface Scenario {
    profiles: ProfileId[];
    config?: Record<string, unknown>;
    steps: Step[];
  }
  const fns = (o: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => [k, v === 'function' ? () => null : v]),
    );
  it.each(files)('%s', async (file) => {
    const s = parse(readFileSync(new URL(file, dir), 'utf8')) as Scenario;
    for (const profile of s.profiles) {
      const database = new DatabaseSync(':memory:');
      const base = { profile, database, jobs: 'manual' as const, ...s.config };
      const own = createZaehlwerk(base);
      await own.ready;
      for (const step of s.steps) {
        const config = { ...base, ...fns(step.configure) } as ZaehlwerkConfig;
        if (step.expect.started) {
          const zw = createZaehlwerk(config);
          await zw.ready;
          await zw.close();
        } else {
          let setting: string | undefined;
          try {
            createZaehlwerk(config);
          } catch (e) {
            if (!(e instanceof ZaehlwerkConfigError)) throw e;
            expect(e.code).toBe(step.expect.error);
            setting = e.setting;
          }
          expect(setting, JSON.stringify(step.configure)).toBe(
            step.expect.setting,
          );
        }
      }
      await own.close();
    }
  });
});

describe('the hot path (#228)', () => {
  it('reads no day-close marker for an event with a visitor on an open day', async () => {
    const database = new DatabaseSync(':memory:');
    const zw = createZaehlwerk({
      profile: 'product',
      database,
      app: 'steward',
      jobs: 'manual',
      now: () => T('2026-12-01T10:00:00Z'),
    });
    open.push(zw);
    await zw.record(view()); // warms anything that reads once
    const statements: string[] = [];
    const prepare = database.prepare.bind(database);
    database.prepare = (sql: string) => {
      statements.push(sql);
      return prepare(sql);
    };
    for (let i = 0; i < 5; i++) {
      expect(await zw.record(view())).toEqual({ recorded: true });
    }
    expect(statements.filter((s) => /FROM zw_meta/.test(s))).toEqual([]);
  });
});

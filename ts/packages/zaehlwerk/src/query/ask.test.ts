import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pgAsync } from '../db/pg.js';
import { pgSyncBridge } from '../db/pg-sync.fixture.js';
import { sqliteAsync } from '../db/sqlite-async.fixture.js';
import { sqliteSync } from '../db/sqlite.js';
import type { Param } from '../db/types.js';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { loadProfiles } from '../profiles.js';
import type { ProfileId } from '../profiles.js';
import {
  asyncStore,
  postgresStore,
  sqliteStore,
  syncStore,
} from '../store/index.js';
import type { Store } from '../store/index.js';
import { createQuery } from './ask.js';
import type {
  AccessEntry,
  Answer,
  QueryConfig,
  Question,
  Refusal,
} from './types.js';

const profiles = loadProfiles();
const APP = 'steward';
const D1 = '2026-12-01';
const D2 = '2026-12-02';
const H = (day: string, hour: number) =>
  Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);

interface Db {
  store: Store;
  prefix: string;
  run(sql: string, params: Param[]): Promise<void>;
  all(sql: string): Promise<Record<string, unknown>[]>;
}

const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});
afterAll(async () => {
  await pool?.end();
});

async function sqliteDb(): Promise<Db> {
  const ex = sqliteSync(new DatabaseSync(':memory:'));
  const store = sqliteStore(ex);
  await store.migrate();
  return {
    store,
    prefix: 'zw_',
    run: (sql, params) => {
      ex.run(sql, params);
      return Promise.resolve();
    },
    all: (sql) => Promise.resolve(ex.all(sql)),
  };
}

async function postgresDb(): Promise<Db> {
  if (pool === undefined) throw new Error('ZW_TEST_PG_URL is not set');
  const ex = pgAsync(pool);
  const prefix = `t${randomBytes(6).toString('hex')}_`;
  const store = postgresStore(ex, { prefix });
  await store.migrate();
  cleanups.push(async () => {
    const rows = await ex.all<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${prefix}'`,
    );
    for (const r of rows) await ex.run(`DROP TABLE IF EXISTS ${r.table_name}`);
  });
  return {
    store,
    prefix,
    run: async (sql, params) => {
      await ex.run(sql, params);
    },
    all: (sql) => ex.all(sql),
  };
}

async function sqliteAsyncDb(): Promise<Db> {
  const ex = sqliteAsync(sqliteSync(new DatabaseSync(':memory:')));
  const store = asyncStore(ex, 'sqlite');
  await store.migrate();
  return {
    store,
    prefix: 'zw_',
    run: async (sql, params) => {
      await ex.run(sql, params);
    },
    all: (sql) => ex.all(sql),
  };
}

async function postgresSyncDb(): Promise<Db> {
  if (pgUrl === undefined) throw new Error('ZW_TEST_PG_URL is not set');
  const ex = pgSyncBridge(pgUrl);
  const prefix = `t${randomBytes(6).toString('hex')}_`;
  const store = syncStore(ex, 'postgres', { prefix });
  await store.migrate();
  cleanups.push(async () => {
    const rows = ex.all<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${prefix}'`,
    );
    for (const r of rows) ex.run(`DROP TABLE IF EXISTS ${r.table_name}`);
    await ex.close();
  });
  return {
    store,
    prefix,
    run: (sql, params) => {
      ex.run(sql, params);
      return Promise.resolve();
    },
    all: (sql) => Promise.resolve(ex.all(sql)),
  };
}

interface Dims {
  kind?: string;
  name?: string;
  props?: string;
  referrer_host?: string;
  country?: string;
  device?: string;
  app?: string;
}

async function day(
  db: Db,
  d: string,
  grouping: string,
  dims: Dims,
  visitors: number | null,
  events = visitors ?? 0,
) {
  await db.run(
    `INSERT INTO ${db.prefix}rollup_day (day, app, grouping, kind, name, props, referrer_host, country, device, events, visitors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      d,
      dims.app ?? APP,
      grouping,
      dims.kind ?? '',
      dims.name ?? '',
      dims.props ?? '',
      dims.referrer_host ?? '',
      dims.country ?? '',
      dims.device ?? '',
      events,
      visitors,
    ],
  );
}

async function hour(db: Db, bucket: number, dims: Dims, events: number) {
  await db.run(
    `INSERT INTO ${db.prefix}rollup_hour (bucket, app, kind, name, props, referrer_host, country, device, events) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      bucket,
      dims.app ?? APP,
      dims.kind ?? 'view',
      dims.name ?? '',
      dims.props ?? '{}',
      dims.referrer_host ?? '',
      dims.country ?? '',
      dims.device ?? 'desktop',
      events,
    ],
  );
}

/** The Z05 day: one view per user, so events equal visitors. */
async function z05(
  db: Db,
  d = D1,
  counts: Record<string, number> = {
    '/processes': 20,
    '/monitors': 12,
    '/settings': 8,
    '/audit': 3,
  },
) {
  for (const [route, n] of Object.entries(counts))
    await day(db, d, 'kind,name', { kind: 'view', name: route }, n);
}

function query(db: Db, profileId: ProfileId, extra: Partial<QueryConfig> = {}) {
  return createQuery({
    profileId,
    profile: profiles[profileId],
    app: APP,
    store: db.store,
    props: { 'process.run_started': ['trigger'] },
    now: () => 1_000,
    ...extra,
  });
}

/**
 * internal-betrvg with suppressed rows shown, so the suppression itself
 * (below_k, complementary, partial) stays visible to these tests. The
 * profile's own `hide` is tested on its own below.
 */
function showing(db: Db, extra: Partial<QueryConfig> = {}) {
  const base = profiles['internal-betrvg'];
  return query(db, 'internal-betrvg', {
    profile: { ...base, query: { ...base.query, suppressed_rows: 'show' } },
    ...extra,
  });
}

/** A profile with `suppressed_rows: hide`, for hour answers too. */
function hiding(db: Db, id: ProfileId) {
  const base = profiles[id];
  return query(db, id, {
    profile: { ...base, query: { ...base.query, suppressed_rows: 'hide' } },
  });
}

function answer(a: Answer | Refusal): Answer {
  if ('error' in a) throw new Error(`refused: ${a.detail}`);
  return a;
}

const byRoute: Question = {
  metrics: ['events', 'visitors'],
  dimensions: ['route'],
  period: { from: D1, to: D1 },
};

const backends: [string, () => Promise<Db>, boolean][] = [
  ['sqlite (in memory)', sqliteDb, false],
  ['postgres', postgresDb, pgUrl === undefined],
  ['sqlite (async executor)', sqliteAsyncDb, false],
  ['postgres (sync executor)', postgresSyncDb, pgUrl === undefined],
];

describe.each(backends)('query on %s', (_label, fresh, skip) => {
  describe.skipIf(skip)('suite', () => {
    it.each<ProfileId>(['product'])(
      'answers the Z05 scenario under %s',
      async (id) => {
        const db = await fresh();
        await z05(db);
        const a = answer(await query(db, id).ask('z05-admin', byRoute));
        expect(a).toEqual({
          profile: id,
          suppressed_rows: 'show',
          k: 5,
          rows: [
            { route: '/audit', events: null, visitors: null },
            { route: '/monitors', events: 12, visitors: 12 },
            { route: '/processes', events: 20, visitors: 20 },
            { route: '/settings', events: null, visitors: null },
          ],
          suppressed: [
            { cell: { route: '/audit' }, reason: 'below_k' },
            { cell: { route: '/settings' }, reason: 'complementary' },
          ],
          partial: [],
        });
      },
    );

    it('leaves suppressed rows out under internal-betrvg (Z05, decision 0007)', async () => {
      const db = await fresh();
      await z05(db);
      const a = answer(
        await query(db, 'internal-betrvg').ask('z05-admin', byRoute),
      );
      // /audit (3) is below k and /settings (8) its complementary partner:
      // neither row, nor that there are any, can be read from the answer.
      expect(a).toEqual({
        profile: 'internal-betrvg',
        suppressed_rows: 'hide',
        k: 5,
        rows: [
          { route: '/monitors', events: 12, visitors: 12 },
          { route: '/processes', events: 20, visitors: 20 },
        ],
        suppressed: [],
        partial: [],
      });
      // The day's total (43) minus the visible rows gives 11, the sum of
      // the two hidden rows, never one of them (the scenario's second step).
      await day(db, D1, '', {}, 43);
      const total = answer(
        await query(db, 'internal-betrvg').ask('z05-admin', {
          metrics: ['events', 'visitors'],
          period: { from: D1, to: D1 },
        }),
      );
      expect(total.rows).toEqual([{ events: 43, visitors: 43 }]);
    });

    it('under hide, sums only visible days without marking them partial', async () => {
      const db = await fresh();
      await z05(db);
      await z05(db, D2, {
        '/processes': 18,
        '/monitors': 11,
        '/settings': 9,
        '/audit': 6,
        '/export': 2,
      });
      const a = answer(
        await query(db, 'internal-betrvg').ask('admin', {
          metrics: ['events', 'visitor_days'],
          dimensions: ['route'],
          period: { from: D1, to: D2 },
        }),
      );
      // The same numbers as with `show`: /settings leaves D1 out, but is
      // not marked; /audit and /export are hidden on every day and gone.
      expect(a.rows).toEqual([
        { route: '/monitors', events: 23, visitor_days: 23 },
        { route: '/processes', events: 38, visitor_days: 38 },
        { route: '/settings', events: 9, visitor_days: 9 },
      ]);
      expect(a.suppressed).toEqual([]);
      expect(a.partial).toEqual([]);
    });

    it('under hide, leaves hidden days out of a filtered series', async () => {
      const db = await fresh();
      await z05(db);
      await z05(db, D2, { '/processes': 18, '/audit': 6 });
      const series = answer(
        await query(db, 'internal-betrvg').ask('admin', {
          metrics: ['events'],
          filters: { route: ['/audit'] },
          period: { from: D1, to: D2 },
          granularity: 'day',
        }),
      );
      // /audit had 3 people on D1: that day is not in the series at all.
      expect(series.rows).toEqual([{ bucket: `${D2}T00:00:00Z`, events: 6 }]);
      expect(series.suppressed).toEqual([]);
    });

    it('under hide, keeps exactly the shown rows of a two-dimension table', async () => {
      const db = await fresh();
      const cells: [string, string, number][] = [
        ['desktop', '/processes', 30],
        ['mobile', '/processes', 25],
        ['desktop', '/monitors', 20],
        ['mobile', '/monitors', 18],
        ['desktop', '/audit', 9],
        ['mobile', '/audit', 2],
      ];
      for (const [device, name, n] of cells)
        await day(
          db,
          D1,
          'device,kind,name',
          { kind: 'view', name, device },
          n,
        );
      const q: Question = {
        metrics: ['events'],
        dimensions: ['route', 'device'],
        period: { from: D1, to: D1 },
      };
      const show = answer(await query(db, 'product').ask('admin', q));
      const hide = answer(await hiding(db, 'product').ask('admin', q));
      // Along rows and columns: /audit mobile is below k, the rest of its
      // row and column follow as complementary cells.
      expect(show.suppressed.map((x) => x.reason)).toContain('complementary');
      expect(hide.rows).toEqual(show.rows.filter((r) => r.events !== null));
      expect(hide.rows).toEqual([
        { route: '/processes', device: 'desktop', events: 30 },
        { route: '/processes', device: 'mobile', events: 25 },
      ]);
      expect(hide.suppressed).toEqual([]);
      expect(hide.partial).toEqual([]);
    });

    it('under hide, applies to hour answers as well', async () => {
      const db = await fresh();
      await z05(db, D1, { '/a': 20, '/c': 12, '/b': 2 });
      for (const [name, n] of [
        ['/a', 20],
        ['/c', 12],
        ['/b', 2],
      ] as const)
        await hour(db, H(D1, 9), { name }, n);
      const a = answer(
        await hiding(db, 'product').ask('admin', {
          metrics: ['events'],
          dimensions: ['route'],
          period: { from: D1, to: D1 },
          granularity: 'hour',
        }),
      );
      // /b is below k on its day and /c its complementary partner.
      expect(a.suppressed_rows).toBe('hide');
      expect(a.rows).toEqual([
        { route: '/a', bucket: `${D1}T09:00:00Z`, events: 20 },
      ]);
      expect(a.suppressed).toEqual([]);
    });

    it('adds a line per module to route breakdowns, at the configured depth', async () => {
      const db = await fresh();
      await z05(db, D1, {
        '/a/b': 30,
        '/a/b/:id': 20,
        '/a/c': 25,
        '/a/c/:id': 2,
      });
      const hiddenAt = async (depth: number) =>
        answer(
          await query(db, 'product', { modules: { depth } }).ask(
            'admin',
            byRoute,
          ),
        ).suppressed;
      // Depth 1: one module /a; /a/b/:id is the smallest other cell.
      expect(await hiddenAt(1)).toEqual([
        { cell: { route: '/a/b/:id' }, reason: 'complementary' },
        { cell: { route: '/a/c/:id' }, reason: 'below_k' },
      ]);
      // Depth 2: /a/b and /a/c each need a second hidden route.
      expect(await hiddenAt(2)).toEqual([
        { cell: { route: '/a/b' }, reason: 'complementary' },
        { cell: { route: '/a/b/:id' }, reason: 'complementary' },
        { cell: { route: '/a/c' }, reason: 'complementary' },
        { cell: { route: '/a/c/:id' }, reason: 'below_k' },
      ]);
    });

    it('answers module hours from the hourly routes, checked on module day-cells', async () => {
      const db = await fresh();
      await day(
        db,
        D1,
        'kind,module.1',
        { kind: 'view', name: '/processes' },
        30,
      );
      await day(
        db,
        D1,
        'kind,module.1',
        { kind: 'view', name: '/settings' },
        8,
      );
      await hour(db, H(D1, 9), { name: '/processes' }, 20);
      await hour(db, H(D1, 9), { name: '/processes/:id' }, 10);
      await hour(db, H(D1, 10), { name: '/settings' }, 8);
      await hour(db, H(D1, 10), { kind: 'event', name: '/settings' }, 5);
      const a = answer(
        await query(db, 'product').ask('admin', {
          metrics: ['events'],
          dimensions: ['module'],
          period: { from: D1, to: D1 },
          granularity: 'hour',
        }),
      );
      expect(a.rows).toEqual([
        { module: '/processes', bucket: `${D1}T09:00:00Z`, events: 30 },
        { module: '/settings', bucket: `${D1}T10:00:00Z`, events: 8 },
      ]);
      expect(a.suppressed).toEqual([]);
    });

    it('reads modules of the current depth only; hours of other depths fail closed', async () => {
      const db = await fresh();
      // The day was closed at depth 2: /a holds only /a and /a/:id, and
      // /a/b (2 people) is a module of its own, below k.
      await day(db, D1, 'kind,module.2', { kind: 'view', name: '/a' }, 30);
      await day(db, D1, 'kind,module.2', { kind: 'view', name: '/a/b' }, 2);
      await hour(db, H(D1, 9), { name: '/a' }, 30);
      await hour(db, H(D1, 9), { name: '/a/b/:id' }, 2);
      const q = query(db, 'product', { modules: { depth: 1 } });
      const ask = async (granularity?: 'hour') =>
        answer(
          await q.ask('admin', {
            metrics: ['events'],
            dimensions: ['module'],
            period: { from: D1, to: D1 },
            ...(granularity === undefined ? {} : { granularity }),
          }),
        );
      // At depth 1 the day has no module cells: it answers as empty.
      expect((await ask()).rows).toEqual([]);
      // Hour cell /a would hold /a/b's 2 events; without a depth-1
      // day-cell it is suppressed, so nothing can be subtracted.
      expect(await ask('hour')).toMatchObject({
        rows: [{ module: '/a', bucket: `${D1}T09:00:00Z`, events: null }],
        suppressed: [{ cell: { module: '/a' }, reason: 'below_k' }],
      });
    });

    it('breaks a tie between equal cells in UTF-8 byte order', async () => {
      const db = await fresh();
      await z05(db, D1, {
        '/big': 20,
        '/\u{1F600}': 8,
        '/\uFF01': 8,
        '/small': 3,
      });
      const a = answer(await query(db, 'product').ask('admin', byRoute));
      expect(a.suppressed).toEqual([
        { cell: { route: '/small' }, reason: 'below_k' },
        { cell: { route: '/\uFF01' }, reason: 'complementary' },
      ]);
      // Rows come in the same byte order: U+FF01 before U+1F600.
      expect(a.rows.map((r) => r.route)).toEqual([
        '/big',
        '/small',
        '/\uFF01',
        '/\u{1F600}',
      ]);
    });

    it('shows every cell under public-site, where k is 1', async () => {
      const db = await fresh();
      await z05(db);
      const a = answer(await query(db, 'public-site').ask('admin', byRoute));
      expect(a.k).toBe(1);
      expect(a.suppressed).toEqual([]);
      expect(a.rows).toContainEqual({
        route: '/audit',
        events: 3,
        visitors: 3,
      });
    });

    it('uses a higher k from the host', async () => {
      const db = await fresh();
      await z05(db);
      const a = answer(
        await query(db, 'product', { k: 10 }).ask('admin', byRoute),
      );
      expect(a.suppressed).toEqual([
        { cell: { route: '/audit' }, reason: 'below_k' },
        { cell: { route: '/settings' }, reason: 'below_k' },
      ]);
    });

    it('adds only unsuppressed day-cells across days and lists partial cells', async () => {
      const db = await fresh();
      await z05(db);
      await z05(db, D2, {
        '/processes': 18,
        '/monitors': 11,
        '/settings': 9,
        '/audit': 6,
        '/export': 2,
      });
      const a = answer(
        await showing(db).ask('admin', {
          metrics: ['events', 'visitor_days'],
          dimensions: ['route'],
          period: { from: D1, to: D2 },
        }),
      );
      expect(a.rows).toEqual([
        { route: '/audit', events: null, visitor_days: null },
        { route: '/export', events: null, visitor_days: null },
        { route: '/monitors', events: 23, visitor_days: 23 },
        { route: '/processes', events: 38, visitor_days: 38 },
        { route: '/settings', events: 9, visitor_days: 9 },
      ]);
      // On D2, /export (2) is below k and /audit (6) is the next smallest;
      // /audit was below k on D1, so it is hidden on both days.
      expect(a.suppressed).toEqual([
        { cell: { route: '/audit' }, reason: 'below_k' },
        { cell: { route: '/export' }, reason: 'below_k' },
      ]);
      expect(a.partial).toEqual([{ cell: { route: '/settings' } }]);
    });

    it('labels a cell hidden on every day only for complementary reasons', async () => {
      const db = await fresh();
      await z05(db, D1, { '/a': 20, '/b': 6, '/c': 2 });
      await z05(db, D2, { '/a': 20, '/b': 7, '/c': 1 });
      const a = answer(
        await query(db, 'product').ask('admin', {
          metrics: ['events'],
          dimensions: ['route'],
          period: { from: D1, to: D2 },
        }),
      );
      expect(a.suppressed).toEqual([
        { cell: { route: '/b' }, reason: 'complementary' },
        { cell: { route: '/c' }, reason: 'below_k' },
      ]);
      expect(a.partial).toEqual([]);
    });

    it('answers per day with visitors and a bucket', async () => {
      const db = await fresh();
      await z05(db);
      await z05(db, D2, { '/processes': 18, '/audit': 6 });
      const a = answer(
        await showing(db).ask('admin', {
          metrics: ['visitors'],
          dimensions: ['route'],
          period: { from: D1, to: D2 },
          granularity: 'day',
        }),
      );
      expect(a.rows).toEqual([
        { route: '/audit', bucket: '2026-12-01T00:00:00Z', visitors: null },
        { route: '/monitors', bucket: '2026-12-01T00:00:00Z', visitors: 12 },
        { route: '/processes', bucket: '2026-12-01T00:00:00Z', visitors: 20 },
        { route: '/settings', bucket: '2026-12-01T00:00:00Z', visitors: null },
        { route: '/audit', bucket: '2026-12-02T00:00:00Z', visitors: 6 },
        { route: '/processes', bucket: '2026-12-02T00:00:00Z', visitors: 18 },
      ]);
      expect(a.suppressed).toEqual([
        {
          cell: { route: '/audit', bucket: '2026-12-01T00:00:00Z' },
          reason: 'below_k',
        },
        {
          cell: { route: '/settings', bucket: '2026-12-01T00:00:00Z' },
          reason: 'complementary',
        },
      ]);
    });

    it('checks k on the filtered day-cell and reads prop values', async () => {
      const db = await fresh();
      const g = 'name,prop.trigger';
      await day(
        db,
        D1,
        g,
        { name: 'process.run_started', props: '{"trigger":"manual"}' },
        9,
        14,
      );
      await day(
        db,
        D1,
        g,
        { name: 'process.run_started', props: '{"trigger":"schedule"}' },
        30,
        90,
      );
      await day(
        db,
        D1,
        g,
        { name: 'process.run_started', props: '{"trigger":"api"}' },
        2,
        4,
      );
      await day(
        db,
        D1,
        g,
        { name: 'other', props: '{"trigger":"manual"}' },
        50,
        50,
      );
      await day(db, D1, 'name', { name: 'process.run_started' }, 40, 108);
      const q = query(db, 'product');
      const a = answer(
        await q.ask('admin', {
          metrics: ['events'],
          dimensions: ['prop.trigger'],
          filters: { name: ['process.run_started'] },
          period: { from: D1, to: D1 },
        }),
      );
      expect(a.rows).toEqual([
        { 'prop.trigger': 'api', events: null },
        { 'prop.trigger': 'manual', events: null },
        { 'prop.trigger': 'schedule', events: 90 },
      ]);
      const one = answer(
        await q.ask('admin', {
          metrics: ['events'],
          filters: { name: ['process.run_started'], 'prop.trigger': ['api'] },
          period: { from: D1, to: D1 },
        }),
      );
      expect(one.rows).toEqual([{ events: null }]);
      expect(one.suppressed).toEqual([{ cell: {}, reason: 'below_k' }]);
    });

    it('keeps a cell hidden when a filter picks it alone', async () => {
      const db = await fresh();
      await z05(db);
      await day(db, D1, '', {}, 43);
      const q = showing(db);
      const one = (route: string) =>
        q.ask('admin', {
          metrics: ['events'],
          filters: { route: [route] },
          period: { from: D1, to: D1 },
        });
      // Without this, total 43 - 20 - 12 - /settings would give /audit.
      expect(answer(await one('/settings'))).toMatchObject({
        rows: [{ events: null }],
        suppressed: [{ cell: {}, reason: 'complementary' }],
      });
      expect(answer(await one('/audit'))).toMatchObject({
        rows: [{ events: null }],
        suppressed: [{ cell: {}, reason: 'below_k' }],
      });
      expect(answer(await one('/processes')).rows).toEqual([{ events: 20 }]);
      expect(answer(await one('/nowhere')).rows).toEqual([]);
    });

    it('suppresses a filtered breakdown as part of the whole table', async () => {
      const db = await fresh();
      const g = 'device,kind,name';
      const cells: [string, string, number][] = [
        ['desktop', '/processes', 30],
        ['mobile', '/processes', 10],
        ['desktop', '/audit', 9],
        ['mobile', '/audit', 2],
      ];
      for (const [device, name, n] of cells)
        await day(db, D1, g, { kind: 'view', name, device }, n);
      const q = query(db, 'product');
      const full = answer(
        await q.ask('admin', {
          metrics: ['events'],
          dimensions: ['route', 'device'],
          period: { from: D1, to: D1 },
        }),
      );
      for (const device of ['desktop', 'mobile']) {
        const part = answer(
          await q.ask('admin', {
            metrics: ['events'],
            dimensions: ['route'],
            filters: { device: [device] },
            period: { from: D1, to: D1 },
          }),
        );
        const expected = full.rows
          .filter((r) => r.device === device)
          .map(({ route, events }) => ({ route, events }));
        expect(part.rows).toEqual(expected);
      }
    });

    it('ignores other apps and other groupings', async () => {
      const db = await fresh();
      await z05(db);
      await day(
        db,
        D1,
        'kind,name',
        { kind: 'view', name: '/elsewhere', app: 'other' },
        99,
      );
      await day(
        db,
        D1,
        'device,kind,name',
        { kind: 'view', name: '/processes', device: 'mobile' },
        7,
      );
      await day(
        db,
        D1,
        'kind,name',
        { kind: 'event', name: 'process.run_started' },
        40,
      );
      const a = answer(await query(db, 'product').ask('admin', byRoute));
      expect(a.rows.map((r) => r.route)).toEqual([
        '/audit',
        '/monitors',
        '/processes',
        '/settings',
      ]);
    });

    it('answers hour buckets from day-cells and suppresses within each hour', async () => {
      const db = await fresh();
      await z05(db);
      const view = (name: string, device = 'desktop') => ({ name, device });
      await hour(db, H(D1, 9), view('/processes'), 12);
      await hour(db, H(D1, 9), view('/processes', 'mobile'), 8);
      await hour(db, H(D1, 12), view('/audit'), 3);
      await hour(db, H(D1, 14), view('/processes'), 2);
      await hour(db, H(D1, 14), view('/monitors'), 4);
      // Hour 14: /settings is hidden by its day-cell, so the smallest other
      // cell, /processes (2), is hidden with it.
      await hour(db, H(D1, 14), view('/settings'), 1);
      await hour(db, H(D1, 15), { kind: 'event', name: '/processes' }, 50);
      // D2 is not closed yet: no day-cells.
      await hour(db, H(D2, 0), view('/processes'), 30);
      const a = answer(
        await query(db, 'product').ask('admin', {
          metrics: ['events'],
          dimensions: ['route'],
          period: { from: D1, to: D2 },
          granularity: 'hour',
        }),
      );
      expect(a.rows).toEqual([
        { route: '/processes', bucket: '2026-12-01T09:00:00Z', events: 20 },
        { route: '/audit', bucket: '2026-12-01T12:00:00Z', events: null },
        { route: '/monitors', bucket: '2026-12-01T14:00:00Z', events: 4 },
        { route: '/processes', bucket: '2026-12-01T14:00:00Z', events: null },
        { route: '/settings', bucket: '2026-12-01T14:00:00Z', events: null },
        { route: '/processes', bucket: '2026-12-02T00:00:00Z', events: null },
      ]);
      expect(a.suppressed).toEqual([
        {
          cell: { route: '/audit', bucket: '2026-12-01T12:00:00Z' },
          reason: 'below_k',
        },
        {
          cell: { route: '/processes', bucket: '2026-12-01T14:00:00Z' },
          reason: 'complementary',
        },
        {
          cell: { route: '/settings', bucket: '2026-12-01T14:00:00Z' },
          reason: 'complementary',
        },
        {
          cell: { route: '/processes', bucket: '2026-12-02T00:00:00Z' },
          reason: 'below_k',
        },
      ]);
    });

    it('keeps an hour cell hidden when a filter picks it alone', async () => {
      const db = await fresh();
      await z05(db);
      await hour(db, H(D1, 14), { name: '/processes' }, 2);
      await hour(db, H(D1, 14), { name: '/monitors' }, 4);
      await hour(db, H(D1, 14), { name: '/settings' }, 1);
      const a = answer(
        await query(db, 'product').ask('admin', {
          metrics: ['events'],
          filters: { route: ['/processes'] },
          period: { from: D1, to: D1 },
          granularity: 'hour',
        }),
      );
      expect(a.rows).toEqual([
        { bucket: '2026-12-01T14:00:00Z', events: null },
      ]);
      expect(a.suppressed).toEqual([
        { cell: { bucket: '2026-12-01T14:00:00Z' }, reason: 'complementary' },
      ]);
    });

    it('answers hour buckets under public-site without day-cells', async () => {
      const db = await fresh();
      await hour(db, H(D1, 9), { name: '/' }, 1);
      const a = answer(
        await query(db, 'public-site').ask('admin', {
          metrics: ['events'],
          period: { from: D1, to: D1 },
          granularity: 'hour',
        }),
      );
      expect(a.rows).toEqual([{ bucket: '2026-12-01T09:00:00Z', events: 1 }]);
    });

    it('logs every question, refused ones too, and hands it to onAccess', async () => {
      const db = await fresh();
      await z05(db);
      const seen: AccessEntry[] = [];
      const q = showing(db, {
        onAccess: (e) => {
          seen.push(e);
        },
      });
      await q.ask('z05-admin', byRoute);
      const refused = await q.ask('z05-admin', {
        ...byRoute,
        granularity: 'hour',
      });
      expect(refused).toMatchObject({ error: 'not_allowed_by_profile' });
      expect(seen).toEqual([
        {
          at: 1_000,
          app: APP,
          actor: 'z05-admin',
          action: 'stats',
          question: byRoute,
          outcome: 'answered',
        },
        {
          at: 1_000,
          app: APP,
          actor: 'z05-admin',
          action: 'stats',
          question: { ...byRoute, granularity: 'hour' },
          outcome: 'not_allowed_by_profile',
        },
      ]);
      const rows = await db.all(
        `SELECT at, app, actor, action, question, outcome FROM ${db.prefix}access_log ORDER BY id`,
      );
      expect(
        rows.map((r) => ({
          ...r,
          at: Number(r.at),
          question: JSON.parse(String(r.question)) as unknown,
        })),
      ).toEqual([
        {
          at: 1_000,
          app: APP,
          actor: 'z05-admin',
          action: 'stats',
          question: byRoute,
          outcome: 'answered',
        },
        {
          at: 1_000,
          app: APP,
          actor: 'z05-admin',
          action: 'stats',
          question: { ...byRoute, granularity: 'hour' },
          outcome: 'not_allowed_by_profile',
        },
      ]);
    });

    it('answers views and events apart with kind, suppressed like any cell', async () => {
      const db = await fresh();
      // Day-cells for the grouping `kind` (the Z05 variant of spec/scenarios).
      await day(db, D1, 'kind', { kind: 'view' }, 40);
      await day(db, D1, 'kind', { kind: 'event' }, 3);
      await day(db, D1, 'kind,name', { kind: 'view', name: '/a' }, 40);
      await day(db, D1, 'kind,name', { kind: 'event', name: 'x' }, 3);
      const a = answer(
        await showing(db).ask('admin', {
          metrics: ['events', 'visitors'],
          dimensions: ['kind'],
          period: { from: D1, to: D1 },
        }),
      );
      // With only two kinds, hiding one hides the other too.
      expect(a.rows).toEqual([
        { kind: 'event', events: null, visitors: null },
        { kind: 'view', events: null, visitors: null },
      ]);
      expect(a.suppressed).toEqual([
        { cell: { kind: 'event' }, reason: 'below_k' },
        { cell: { kind: 'view' }, reason: 'complementary' },
      ]);
      await day(db, D2, 'kind', { kind: 'view' }, 40);
      await day(db, D2, 'kind', { kind: 'event' }, 9);
      const ok = answer(
        await showing(db).ask('admin', {
          metrics: ['events', 'visitors'],
          dimensions: ['kind'],
          period: { from: D2, to: D2 },
        }),
      );
      expect(ok.rows).toEqual([
        { kind: 'event', events: 9, visitors: 9 },
        { kind: 'view', events: 40, visitors: 40 },
      ]);
      expect(ok.suppressed).toEqual([]);
      // A filter picks cells only after suppression: events stay hidden.
      const f = answer(
        await showing(db).ask('admin', {
          metrics: ['events'],
          dimensions: ['name'],
          filters: { kind: ['event'] },
          period: { from: D1, to: D1 },
        }),
      );
      expect(f.rows).toEqual([{ name: 'x', events: null }]);
    });

    it('answers kind by the hour from the hourly rollups', async () => {
      const db = await fresh();
      await day(db, D1, 'kind', { kind: 'view' }, 40);
      await day(db, D1, 'kind', { kind: 'event' }, 8);
      await hour(db, H(D1, 9), { kind: 'view', name: '/a' }, 7);
      await hour(db, H(D1, 9), { kind: 'view', name: '/b' }, 5);
      await hour(db, H(D1, 9), { kind: 'event', name: 'x' }, 2);
      const a = answer(
        await query(db, 'product').ask('admin', {
          metrics: ['events'],
          dimensions: ['kind'],
          period: { from: D1, to: D1 },
          granularity: 'hour',
        }),
      );
      expect(a.rows).toEqual([
        { kind: 'event', bucket: '2026-12-01T09:00:00Z', events: 2 },
        { kind: 'view', bucket: '2026-12-01T09:00:00Z', events: 12 },
      ]);
      expect(a.suppressed).toEqual([]);
      // A day-cell below k hides its hours, and the other kind with it.
      await day(db, D2, 'kind', { kind: 'view' }, 40);
      await day(db, D2, 'kind', { kind: 'event' }, 2);
      await hour(db, H(D2, 9), { kind: 'view', name: '/a' }, 7);
      await hour(db, H(D2, 9), { kind: 'event', name: 'x' }, 2);
      const b = answer(
        await query(db, 'product').ask('admin', {
          metrics: ['events'],
          dimensions: ['kind'],
          period: { from: D2, to: D2 },
          granularity: 'hour',
        }),
      );
      expect(b.rows).toEqual([
        { kind: 'event', bucket: '2026-12-02T09:00:00Z', events: null },
        { kind: 'view', bucket: '2026-12-02T09:00:00Z', events: null },
      ]);
    });

    it('refuses route together with kind and logs the refusal', async () => {
      const db = await fresh();
      const r = await query(db, 'product').ask('admin', {
        metrics: ['events'],
        dimensions: ['route', 'kind'],
        period: { from: D1, to: D1 },
      });
      expect(r).toMatchObject({ error: 'invalid_question' });
      const rows = await db.all(`SELECT outcome FROM ${db.prefix}access_log`);
      expect(rows).toEqual([{ outcome: 'invalid_question' }]);
    });

    it('gives no answer when onAccess throws', async () => {
      const db = await fresh();
      await z05(db);
      const q = query(db, 'product', {
        onAccess: () => Promise.reject(new Error('audit down')),
      });
      await expect(q.ask('admin', byRoute)).rejects.toThrow('audit down');
    });

    it('gives no answer when the access log cannot be written', async () => {
      const db = await fresh();
      await z05(db);
      const store: Store = {
        ...db.store,
        insertAccess: () => Promise.reject(new Error('disk full')),
      };
      await expect(
        query(db, 'product', { store }).ask('admin', byRoute),
      ).rejects.toThrow('disk full');
    });

    it('writes no access log under public-site unless the host turns it on', async () => {
      const db = await fresh();
      const seen: AccessEntry[] = [];
      await query(db, 'public-site', {
        onAccess: (e) => {
          seen.push(e);
        },
      }).ask('admin', byRoute);
      expect(await db.all(`SELECT id FROM ${db.prefix}access_log`)).toEqual([]);
      expect(seen).toHaveLength(1);
      await query(db, 'public-site', { accessLog: true }).ask('admin', byRoute);
      expect(
        await db.all(`SELECT id FROM ${db.prefix}access_log`),
      ).toHaveLength(1);
    });
  });
});

describe('createQuery', () => {
  const store = { insertAccess: () => Promise.resolve() } as unknown as Store;
  const make = (id: ProfileId, extra: Partial<QueryConfig> = {}) =>
    createQuery({
      profileId: id,
      profile: profiles[id],
      app: APP,
      store,
      ...extra,
    });

  it('refuses a k below the profile minimum', () => {
    expect(() => make('internal-betrvg', { k: 4 })).toThrow(/at least 5/);
    expect(() => make('product', { k: 0 })).toThrow();
    expect(() => make('product', { k: 2.5 })).toThrow();
    expect(make('product', { k: 2 }).k).toBe(2);
    expect(make('internal-betrvg').k).toBe(5);
  });

  it('refuses to turn off a required access log', () => {
    expect(() => make('internal-betrvg', { accessLog: false })).toThrow(
      /requires the access log/,
    );
    expect(() => make('product', { accessLog: false })).toThrow();
    expect(() => make('public-site', { accessLog: false })).not.toThrow();
  });

  it('refuses country questions unless the profile allows it and the host enabled it', async () => {
    const seen: AccessEntry[] = [];
    const ask = (id: ProfileId, country: boolean) =>
      make(id, {
        country,
        onAccess: (e) => {
          seen.push(e);
        },
      }).ask('admin', {
        metrics: ['events'],
        dimensions: ['country'],
        period: { from: D1, to: D1 },
      });
    await expect(ask('public-site', false)).resolves.toMatchObject({
      error: 'not_allowed_by_profile',
    });
    await expect(ask('internal-betrvg', true)).resolves.toMatchObject({
      error: 'not_allowed_by_profile',
    });
    expect(seen.map((e) => e.outcome)).toEqual([
      'not_allowed_by_profile',
      'not_allowed_by_profile',
    ]);
  });

  describe('period cap', () => {
    const emptyStore = {
      insertAccess: () => Promise.resolve(),
      readRollupDay: () => Promise.resolve([]),
    } as unknown as Store;
    const capped = (extra: Partial<QueryConfig> = {}) =>
      make('public-site', { store: emptyStore, ...extra });
    const period = (from: string, to: string): Question => ({
      metrics: ['events'],
      dimensions: ['route'],
      period: { from, to },
    });

    it('answers a period of exactly 366 days and refuses 367 by default', async () => {
      const ask = capped();
      expect(
        await ask.ask('admin', period('2025-01-01', '2025-12-31')),
      ).not.toHaveProperty('error');
      expect(
        await ask.ask('admin', period('2024-01-01', '2024-12-31')),
      ).not.toHaveProperty('error');
      const r = await ask.ask('admin', period('2024-01-01', '2025-01-01'));
      expect(r).toMatchObject({ error: 'invalid_question' });
      expect((r as Refusal).detail).toMatch(/367 days.*366.*maxPeriodDays/);
    });

    it('applies the configured maxPeriodDays at its exact boundary', async () => {
      const ask = capped({ maxPeriodDays: 10 });
      expect(
        await ask.ask('admin', period('2026-01-01', '2026-01-10')),
      ).not.toHaveProperty('error');
      expect(
        await ask.ask('admin', period('2026-01-01', '2026-01-11')),
      ).toMatchObject({ error: 'invalid_question' });
    });

    it('allows longer periods once maxPeriodDays is raised', async () => {
      const long = period('2020-01-01', '2026-12-31');
      expect(await capped().ask('admin', long)).toMatchObject({
        error: 'invalid_question',
      });
      expect(
        await capped({ maxPeriodDays: 3000 }).ask('admin', long),
      ).not.toHaveProperty('error');
    });

    it('refuses year 0 to 9999 at once, without reading or expanding', async () => {
      const readRollupDay = vi.fn(() => Promise.resolve([]));
      const ask = capped({
        store: {
          insertAccess: () => Promise.resolve(),
          readRollupDay,
        } as unknown as Store,
      });
      const r = await ask.ask('admin', period('0000-01-01', '9999-12-31'));
      expect(r).toMatchObject({ error: 'invalid_question' });
      expect((r as Refusal).detail).toMatch(/maxPeriodDays/);
      expect(readRollupDay).not.toHaveBeenCalled();
    });

    it('checks the period shape first, then the cap, then later rules', async () => {
      const ask = capped();
      const detail = async (q: unknown) =>
        ((await ask.ask('admin', q as Question)) as Refusal).detail;
      expect(
        await detail({ metrics: ['events'], period: { from: '2020-01-01' } }),
      ).toMatch(/period needs from and to/);
      expect(await detail(period('9999-12-31', '0000-01-01'))).toMatch(
        /on or before/,
      );
      // Oversize and also visitors over several days: the cap is reported.
      expect(
        await detail({
          metrics: ['visitors'],
          period: { from: '0000-01-01', to: '9999-12-31' },
        }),
      ).toMatch(/maxPeriodDays/);
    });

    it('refuses a maxPeriodDays that is not a positive integer', () => {
      for (const bad of [Number.NaN, 0, -1, 1.5])
        expect(() => capped({ maxPeriodDays: bad })).toThrow(
          /maxPeriodDays must be a positive integer/,
        );
    });
  });

  it('requires an actor', async () => {
    await expect(make('public-site').ask('', byRoute)).rejects.toThrow(
      TypeError,
    );
  });
});

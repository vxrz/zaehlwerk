import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { pgAsync } from '../db/pg.js';
import { sqliteSync } from '../db/sqlite.js';
import type { Param } from '../db/types.js';
import { ingest } from '../ingest/index.js';
import type { EventRow } from '../ingest/index.js';
import { createQuery } from '../query/index.js';
import { loadProfiles } from '../profiles.js';
import type { ProfileId } from '../profiles.js';
import { postgresStore, sqliteStore } from '../store/index.js';
import type { Store } from '../store/index.js';
import {
  META_DAY_CLOSE_LAST,
  META_ROLLUP_HOUR_LAST,
  ROLLUP_GRACE_MS,
  retention,
  rollup,
  subtractMonths,
} from './index.js';

const profiles = loadProfiles();
const APP = 'steward';
const HOUR = 3_600_000;
const T = (iso: string) => Date.parse(iso);

interface Db {
  store: Store;
  /** A second store on the same database, for concurrent runs. */
  other(): Store;
  prefix: string;
  run(sql: string, params?: Param[]): Promise<void>;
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
    other: () => sqliteStore(ex),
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
    other: () => postgresStore(pgAsync(pool), { prefix }),
    prefix,
    run: async (sql, params) => {
      await ex.run(sql, params);
    },
    all: (sql) => ex.all(sql),
  };
}

function ev(ts: number, extra: Partial<EventRow> = {}): EventRow {
  return {
    ts,
    app: APP,
    kind: 'view',
    name: '/processes',
    props: null,
    visitor: 'v1',
    referrer_host: null,
    country: null,
    device: 'desktop',
    ...extra,
  };
}

async function add(db: Db, ts: number, n = 1, extra: Partial<EventRow> = {}) {
  for (let i = 0; i < n; i++) await db.store.insertEvent(ev(ts, extra));
}

async function hourRows(db: Db) {
  return db.all(
    `SELECT bucket, app, kind, name, props, referrer_host, country, device, events FROM ${db.prefix}rollup_hour ORDER BY bucket, app, kind, name, props, referrer_host, country, device`,
  );
}

async function meta(db: Db, name: string) {
  const rows = await db.all(
    `SELECT value FROM ${db.prefix}meta WHERE name = '${name}'`,
  );
  return rows[0]?.value;
}

async function setMeta(db: Db, name: string, value: string) {
  await db.run(
    `INSERT INTO ${db.prefix}meta (name, value, updated_at) VALUES (?, ?, ?)`,
    [name, value, 0],
  );
}

async function count(db: Db, table: string) {
  const rows = await db.all(`SELECT COUNT(*) AS n FROM ${db.prefix}${table}`);
  return Number(rows[0]?.n);
}

const product = profiles.product;
const NOW = T('2026-12-01T12:30:00Z');
const opts = (now = NOW, profile = product) => ({ now, profile });

const backends: [string, () => Promise<Db>, boolean][] = [
  ['sqlite (in memory)', sqliteDb, false],
  ['postgres', postgresDb, pgUrl === undefined],
];

describe('subtractMonths', () => {
  it('goes back whole calendar months in UTC and clamps the day', () => {
    expect(subtractMonths(T('2026-03-31T10:00:00Z'), 1)).toBe(
      T('2026-02-28T10:00:00Z'),
    );
    expect(subtractMonths(T('2026-01-15T00:00:00Z'), 13)).toBe(
      T('2024-12-15T00:00:00Z'),
    );
    expect(subtractMonths(T('2028-03-31T00:00:00Z'), 1)).toBe(
      T('2028-02-29T00:00:00Z'),
    );
    expect(subtractMonths(T('2026-12-01T00:00:00Z'), 0)).toBe(
      T('2026-12-01T00:00:00Z'),
    );
  });
});

describe.each(backends)('jobs on %s', (_label, fresh, skip) => {
  describe.skipIf(skip)('suite', () => {
    describe('rollup', () => {
      it('writes counts per combination of dimensions for closed hours', async () => {
        const db = await fresh();
        const h9 = T('2026-12-01T09:00:00Z');
        const h10 = T('2026-12-01T10:00:00Z');
        await add(db, h9, 3);
        await add(db, h9, 2, { name: '/audit' });
        await add(db, h9, 1, { device: 'mobile' });
        await add(db, h9, 1, { referrer_host: 'example.org', country: 'DE' });
        // props written in a different key order canonicalise to one row
        await add(db, h9, 1, {
          kind: 'event',
          name: 'run',
          props: { b: 2, a: 'x' },
        });
        await add(db, h9, 1, {
          kind: 'event',
          name: 'run',
          props: { a: 'x', b: 2 },
        });
        await add(db, h10, 4);
        await add(db, h10, 1, { app: 'other' });
        const r = await rollup(db.store, opts());
        expect(r).toEqual({
          skipped: false,
          hours: 2,
          from: h9,
          to: T('2026-12-01T11:00:00Z'),
        });
        const d = { referrer_host: '', country: '', device: 'desktop' };
        expect(await hourRows(db)).toEqual([
          {
            bucket: h9,
            app: APP,
            kind: 'event',
            name: 'run',
            props: '{"a":"x","b":2}',
            ...d,
            events: 2,
          },
          {
            bucket: h9,
            app: APP,
            kind: 'view',
            name: '/audit',
            props: '',
            ...d,
            events: 2,
          },
          {
            bucket: h9,
            app: APP,
            kind: 'view',
            name: '/processes',
            props: '',
            ...d,
            events: 3,
          },
          {
            bucket: h9,
            app: APP,
            kind: 'view',
            name: '/processes',
            props: '',
            referrer_host: '',
            country: '',
            device: 'mobile',
            events: 1,
          },
          {
            bucket: h9,
            app: APP,
            kind: 'view',
            name: '/processes',
            props: '',
            referrer_host: 'example.org',
            country: 'DE',
            device: 'desktop',
            events: 1,
          },
          {
            bucket: h10,
            app: 'other',
            kind: 'view',
            name: '/processes',
            props: '',
            ...d,
            events: 1,
          },
          {
            bucket: h10,
            app: APP,
            kind: 'view',
            name: '/processes',
            props: '',
            ...d,
            events: 4,
          },
        ]);
        expect(await meta(db, META_ROLLUP_HOUR_LAST)).toBe(
          String(T('2026-12-01T11:00:00Z')),
        );
      });

      it('leaves the open hour and the grace period alone', async () => {
        const db = await fresh();
        const h11 = T('2026-12-01T11:00:00Z');
        const h12 = T('2026-12-01T12:00:00Z');
        await add(db, h11, 2);
        await add(db, h12, 5);
        // 12:30: hour 11 is closed, hour 12 is open
        let r = await rollup(db.store, opts(T('2026-12-01T12:30:00Z')));
        expect(r.hours).toBe(1);
        // 13:04:59: hour 12 ended 5 minutes minus 1 second ago, still in grace
        r = await rollup(
          db.store,
          opts(T('2026-12-01T13:00:00Z') + ROLLUP_GRACE_MS - 1),
        );
        expect(r.hours).toBe(0);
        expect((await hourRows(db)).map((x) => x.bucket)).toEqual([h11]);
        // 13:05:00: closed
        r = await rollup(
          db.store,
          opts(T('2026-12-01T13:00:00Z') + ROLLUP_GRACE_MS),
        );
        expect(r).toMatchObject({ hours: 1, from: h12, to: h12 });
        expect((await hourRows(db)).map((x) => x.bucket)).toEqual([h11, h12]);
      });

      it('does nothing, and sets no watermark, when no hour is closed', async () => {
        const db = await fresh();
        await add(db, T('2026-12-01T12:10:00Z'));
        const r = await rollup(db.store, opts());
        expect(r).toEqual({ skipped: false, hours: 0, from: null, to: null });
        expect(await meta(db, META_ROLLUP_HOUR_LAST)).toBeUndefined();
        expect(await count(db, 'rollup_hour')).toBe(0);
      });

      it('a repeat changes nothing', async () => {
        const db = await fresh();
        await add(db, T('2026-12-01T09:00:00Z'), 3);
        await add(db, T('2026-12-01T10:00:00Z'), 2);
        await rollup(db.store, opts());
        const before = await hourRows(db);
        const mark = await meta(db, META_ROLLUP_HOUR_LAST);
        const r = await rollup(db.store, opts());
        expect(r.hours).toBe(0);
        expect(await hourRows(db)).toEqual(before);
        expect(await meta(db, META_ROLLUP_HOUR_LAST)).toBe(mark);
      });

      it('never recomputes an hour below the watermark', async () => {
        const db = await fresh();
        const h9 = T('2026-12-01T09:00:00Z');
        await add(db, h9, 3);
        await rollup(db.store, opts());
        // raw events purged, a late one arrives for the same hour
        await db.run(`DELETE FROM ${db.prefix}events`);
        await add(db, h9 + 5, 1);
        await rollup(db.store, opts(NOW + 5 * HOUR));
        const rows = await hourRows(db);
        expect(rows).toHaveLength(1);
        expect(Number(rows[0]?.events)).toBe(3);
      });

      it('drops a late event for an hour already rolled up', async () => {
        const db = await fresh();
        const h9 = T('2026-12-01T09:00:00Z');
        await add(db, h9, 3);
        await rollup(db.store, opts());
        const before = await hourRows(db);
        await add(db, h9 + 60_000, 2);
        // an hour inside the empty tail the watermark moved over
        await add(db, T('2026-12-01T10:30:00Z'), 1);
        await rollup(db.store, opts(NOW + 3 * HOUR));
        expect(await hourRows(db)).toEqual(before);
        await rollup(db.store, opts(NOW + 4 * HOUR));
        expect(await hourRows(db)).toEqual(before);
      });

      it('catches up on several hours after downtime', async () => {
        const db = await fresh();
        await add(db, T('2026-12-01T01:00:00Z'), 1);
        await rollup(db.store, opts(T('2026-12-01T02:30:00Z')));
        // down for days; events in scattered hours
        await add(db, T('2026-12-01T04:20:00Z'), 2);
        await add(db, T('2026-12-02T23:59:59Z'), 3);
        await add(db, T('2026-12-03T08:00:00Z'), 4);
        const now = T('2026-12-04T00:05:00Z');
        const r = await rollup(db.store, opts(now));
        expect(r.hours).toBe(3);
        expect(
          (await hourRows(db)).map((x) => [x.bucket, Number(x.events)]),
        ).toEqual([
          [T('2026-12-01T01:00:00Z'), 1],
          [T('2026-12-01T04:00:00Z'), 2],
          [T('2026-12-02T23:00:00Z'), 3],
          [T('2026-12-03T08:00:00Z'), 4],
        ]);
        // the watermark moved over the empty tail up to the last closed hour
        expect(await meta(db, META_ROLLUP_HOUR_LAST)).toBe(
          String(T('2026-12-03T23:00:00Z')),
        );
        expect(r.to).toBe(T('2026-12-03T23:00:00Z'));
      });

      it('after a crash between hours, a repeat gives the same rows (Z08)', async () => {
        const reference = await fresh();
        const crashy = await fresh();
        for (const db of [reference, crashy]) {
          await add(db, T('2026-12-01T08:00:00Z'), 2);
          await add(db, T('2026-12-01T09:00:00Z'), 3);
          await add(db, T('2026-12-01T10:00:00Z'), 4, { name: '/audit' });
        }
        await rollup(reference.store, opts());
        let calls = 0;
        const crashing: Store = {
          ...crashy.store,
          jobs: {
            ...crashy.store.jobs,
            rollupHour: (...a) => {
              if (++calls === 2) return Promise.reject(new Error('crash'));
              return crashy.store.jobs.rollupHour(...a);
            },
          },
        };
        await expect(rollup(crashing, opts())).rejects.toThrow('crash');
        expect(await count(crashy, 'rollup_hour')).toBe(1);
        expect(await meta(crashy, META_ROLLUP_HOUR_LAST)).toBe(
          String(T('2026-12-01T08:00:00Z')),
        );
        await rollup(crashy.store, opts());
        expect(await hourRows(crashy)).toEqual(await hourRows(reference));
        expect(await meta(crashy, META_ROLLUP_HOUR_LAST)).toBe(
          await meta(reference, META_ROLLUP_HOUR_LAST),
        );
      });

      it('two concurrent runs give the same rows', async () => {
        const reference = await fresh();
        const db = await fresh();
        for (const d of [reference, db]) {
          for (let h = 0; h < 6; h++)
            await add(d, T('2026-12-01T00:00:00Z') + h * HOUR, h + 1);
        }
        await rollup(reference.store, opts());
        await Promise.all([
          rollup(db.store, opts()),
          rollup(db.other(), opts()),
          rollup(db.other(), opts()),
        ]);
        expect(await hourRows(db)).toEqual(await hourRows(reference));
        expect(await meta(db, META_ROLLUP_HOUR_LAST)).toBe(
          await meta(reference, META_ROLLUP_HOUR_LAST),
        );
      });

      it('only moves the watermark forward', async () => {
        const db = await fresh();
        await db.store.jobs.advanceMeta('k', 500, 1);
        await db.store.jobs.advanceMeta('k', 300, 2);
        expect(await meta(db, 'k')).toBe('500');
        await db.store.jobs.advanceMeta('k', 900, 3);
        expect(await meta(db, 'k')).toBe('900');
      });

      it('is skipped under internal-betrvg', async () => {
        const db = await fresh();
        await add(db, T('2026-12-01T09:00:00Z'), 3);
        const r = await rollup(
          db.store,
          opts(NOW, profiles['internal-betrvg']),
        );
        expect(r).toEqual({ skipped: true, hours: 0, from: null, to: null });
        expect(await count(db, 'rollup_hour')).toBe(0);
        expect(await meta(db, META_ROLLUP_HOUR_LAST)).toBeUndefined();
      });

      it('scopes rows and watermark to one app when asked', async () => {
        const db = await fresh();
        const h9 = T('2026-12-01T09:00:00Z');
        await add(db, h9, 2);
        await add(db, h9, 5, { app: 'other' });
        await rollup(db.store, { ...opts(), app: 'other' });
        expect((await hourRows(db)).map((r) => r.app)).toEqual(['other']);
        expect(await meta(db, `${META_ROLLUP_HOUR_LAST}/other`)).toBe(
          String(T('2026-12-01T11:00:00Z')),
        );
        expect(await meta(db, META_ROLLUP_HOUR_LAST)).toBeUndefined();
      });

      it('rejects a non-integer now', async () => {
        const db = await fresh();
        await expect(rollup(db.store, opts(1.5))).rejects.toThrow(TypeError);
      });
    });

    describe('retention', () => {
      const NOW_R = T('2026-12-15T12:00:00Z');

      async function seedRollups(db: Db) {
        const rows: [number, string][] = [
          // product hour lifetime: 13 months -> cutoff 2025-11-15T12:00
          [T('2025-11-15T11:00:00Z'), 'old'],
          [T('2025-11-15T12:00:00Z'), 'edge'],
          [T('2026-11-30T23:00:00Z'), 'new'],
        ];
        for (const [bucket, name] of rows) {
          await db.run(
            `INSERT INTO ${db.prefix}rollup_hour (bucket, app, kind, name, events) VALUES (?, ?, 'view', ?, 1)`,
            [bucket, APP, name],
          );
        }
        // day lifetime: 25 months -> cutoff 2024-11-15
        for (const day of ['2024-11-14', '2024-11-15', '2026-12-01']) {
          await db.run(
            `INSERT INTO ${db.prefix}rollup_day (day, app, grouping, events) VALUES (?, ?, '', 1)`,
            [day, APP],
          );
        }
      }

      it('deletes rollups older than their lifetime at month boundaries', async () => {
        const db = await fresh();
        await seedRollups(db);
        const r = await retention(db.store, opts(NOW_R));
        expect(r).toMatchObject({ rollupHour: 1, rollupDay: 1, events: 0 });
        expect((await hourRows(db)).map((x) => x.name)).toEqual([
          'edge',
          'new',
        ]);
        expect(
          (
            await db.all(`SELECT day FROM ${db.prefix}rollup_day ORDER BY day`)
          ).map((x) => x.day),
        ).toEqual(['2024-11-15', '2026-12-01']);
      });

      it('a shorter override is honoured', async () => {
        const db = await fresh();
        await seedRollups(db);
        const r = await retention(db.store, {
          ...opts(NOW_R),
          retention: { rollupHourMonths: 1, rollupDayMonths: 12 },
        });
        expect(r).toMatchObject({ rollupHour: 2, rollupDay: 2 });
        expect(await count(db, 'rollup_hour')).toBe(1);
        expect(await count(db, 'rollup_day')).toBe(1);
      });

      it('refuses an override longer than the profile allows, naming it', async () => {
        const db = await fresh();
        await seedRollups(db);
        const run = (o: object) =>
          retention(db.store, { ...opts(NOW_R), retention: o });
        await expect(run({ rollupHourMonths: 14 })).rejects.toThrow(
          /retention\.rollupHourMonths.*at most 13/,
        );
        await expect(run({ rollupDayMonths: 26 })).rejects.toThrow(
          /retention\.rollupDayMonths/,
        );
        await expect(run({ rawDays: 31 })).rejects.toThrow(
          /retention\.rawDays/,
        );
        await expect(
          retention(db.store, {
            ...opts(NOW_R, profiles['internal-betrvg']),
            retention: { rawDays: 1 },
          }),
        ).rejects.toThrow(/retention\.rawDays/);
        await expect(run({ rollupDayMonths: -1 })).rejects.toThrow(RangeError);
        expect(await count(db, 'rollup_hour')).toBe(3);
        expect(await count(db, 'rollup_day')).toBe(3);
      });

      it('deletes old raw events once they are rolled up and their day is closed', async () => {
        const db = await fresh();
        // raw_retention 30 days -> cutoff 2026-11-15T12:00
        await add(db, T('2026-11-10T10:00:00Z'), 2);
        await add(db, T('2026-11-15T11:00:00Z'), 1);
        await add(db, T('2026-11-16T10:00:00Z'), 3);
        await rollup(db.store, opts(NOW_R));
        await setMeta(db, META_DAY_CLOSE_LAST, '2026-12-14');
        const r = await retention(db.store, opts(NOW_R));
        expect(r.events).toBe(3);
        expect(await count(db, 'events')).toBe(3);
      });

      it('keeps raw events that are not rolled up yet', async () => {
        const db = await fresh();
        await add(db, T('2026-11-10T10:00:00Z'), 2);
        await add(db, T('2026-11-12T10:00:00Z'), 1);
        await setMeta(db, META_DAY_CLOSE_LAST, '2026-12-14');
        // no watermark at all: nothing may go
        expect((await retention(db.store, opts(NOW_R))).events).toBe(0);
        // watermark covers 2026-11-10 only
        await setMeta(
          db,
          META_ROLLUP_HOUR_LAST,
          String(T('2026-11-10T10:00:00Z')),
        );
        expect((await retention(db.store, opts(NOW_R))).events).toBe(2);
        expect(await count(db, 'events')).toBe(1);
      });

      it('keeps raw events of days that day close has not closed', async () => {
        const db = await fresh();
        await add(db, T('2026-11-10T10:00:00Z'), 2);
        await add(db, T('2026-11-12T10:00:00Z'), 1);
        await rollup(db.store, opts(NOW_R));
        // no day-close marker: keep everything
        expect((await retention(db.store, opts(NOW_R))).events).toBe(0);
        // closed up to and including 2026-11-10
        await setMeta(db, META_DAY_CLOSE_LAST, '2026-11-10');
        expect((await retention(db.store, opts(NOW_R))).events).toBe(2);
        expect(await count(db, 'events')).toBe(1);
      });

      it('leaves raw events to day close where the profile says day_close', async () => {
        const db = await fresh();
        await add(db, T('2020-01-01T10:00:00Z'), 2);
        await setMeta(db, META_DAY_CLOSE_LAST, '2026-12-14');
        const r = await retention(
          db.store,
          opts(NOW_R, profiles['internal-betrvg']),
        );
        expect(r.events).toBe(0);
        expect(await count(db, 'events')).toBe(2);
      });

      it('without hourly rollups only day close gates raw events', async () => {
        const db = await fresh();
        await add(db, T('2026-11-10T10:00:00Z'), 2);
        const noHour = {
          ...product,
          rollups: {
            ...product.rollups,
            hour: { enabled: false, retention_months: 0 },
          },
        };
        await setMeta(db, META_DAY_CLOSE_LAST, '2026-11-10');
        const r = await retention(db.store, opts(NOW_R, noHour));
        expect(r.events).toBe(2);
      });
    });

    describe('end to end', () => {
      it('ingest, rollup, then ask by hour under product', async () => {
        const db = await fresh();
        const id: ProfileId = 'product';
        const ctx = {
          profile: profiles[id],
          app: APP,
          props: {},
          salts: db.store.salts,
        };
        const at = (h: number, m: number) =>
          T('2026-12-01T00:00:00Z') + h * HOUR + m * 60_000;
        const views: [string, number, number][] = [
          ['/processes', 9, 6],
          ['/monitors', 10, 5],
        ];
        for (const [route, h, users] of views) {
          for (let u = 1; u <= users; u++) {
            const row = await ingest(
              {
                kind: 'view',
                route,
                userId: `u${String(u)}`,
                at: at(h, u),
              },
              ctx,
            );
            if (row !== null) await db.store.insertEvent(row);
          }
        }
        const report = await rollup(db.store, opts(T('2026-12-01T12:30:00Z')));
        expect(report.hours).toBe(2);
        // day close (#27) is not here yet: write the day-cells it would
        for (const [name, visitors] of [
          ['/processes', 6],
          ['/monitors', 5],
        ] as const) {
          await db.run(
            `INSERT INTO ${db.prefix}rollup_day (day, app, grouping, kind, name, events, visitors) VALUES ('2026-12-01', ?, 'kind,name', 'view', ?, ?, ?)`,
            [APP, name, visitors, visitors],
          );
        }
        const q = createQuery({
          profileId: id,
          profile: profiles[id],
          app: APP,
          store: db.store,
          now: () => 1,
          k: 5,
        });
        const a = await q.ask('admin', {
          metrics: ['events'],
          dimensions: ['route'],
          period: { from: '2026-12-01', to: '2026-12-01' },
          granularity: 'hour',
        });
        if ('error' in a) throw new Error(a.detail);
        expect(a.rows).toEqual([
          { route: '/processes', bucket: '2026-12-01T09:00:00Z', events: 6 },
          { route: '/monitors', bucket: '2026-12-01T10:00:00Z', events: 5 },
        ]);
      });
    });
  });
});

import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { pgAsync } from '../db/pg.js';
import { sqliteSync } from '../db/sqlite.js';
import { META_DAY_CLOSE_LAST } from '../jobs/keys.js';
import { loadProfiles } from '../profiles.js';
import type { Profile } from '../profiles.js';
import { postgresStore, sqliteStore } from '../store/index.js';
import type { Store } from '../store/index.js';
import { createQuery } from './ask.js';
import type { Answer, Question, Refusal } from './types.js';
import { bucketOf, p75, planVitals } from './vitals.js';

const profiles = loadProfiles();
const APP = 'steward';
const D1 = '2026-12-01';
const D2 = '2026-12-02';
const ROUTE = '/processes/:id';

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

interface Db {
  store: Store;
  close(day: string): Promise<void>;
  count(table: string): Promise<number>;
}

async function sqliteDb(): Promise<Db> {
  const ex = sqliteSync(new DatabaseSync(':memory:'));
  const store = sqliteStore(ex);
  await store.migrate();
  return {
    store,
    close: async (day) => {
      await store.jobs.advanceDay(META_DAY_CLOSE_LAST, day, 0);
    },
    count: (table) =>
      Promise.resolve(
        Number(
          ex.get<{ n: number }>(`SELECT COUNT(*) AS n FROM zw_${table}`)?.n,
        ),
      ),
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
    close: async (day) => {
      await store.jobs.advanceDay(META_DAY_CLOSE_LAST, day, 0);
    },
    count: async (table) =>
      Number(
        (
          await ex.get<{ n: unknown }>(
            `SELECT COUNT(*) AS n FROM ${prefix}${table}`,
          )
        )?.n,
      ),
  };
}

const dialects: [string, () => Promise<Db>][] = [['sqlite', sqliteDb]];
if (pgUrl !== undefined) dialects.push(['postgres', postgresDb]);

/** `n` visitors (`prefix` + i), each sending one LCP sample of `value`. */
async function samples(
  store: Store,
  day: string,
  route: string,
  prefix: string,
  n: number,
  value: number,
): Promise<void> {
  for (let i = 0; i < n; i++)
    await store.insertVitals({
      day,
      app: APP,
      route,
      visitor: `${prefix}${String(i)}`,
      values: [{ metric: 'lcp', bucket: bucketOf('lcp', value) }],
    });
}

const product = profiles.product;
const ask = (
  store: Store,
  question: Question,
  profile: Profile = product,
  extra: { k?: number; vitals?: boolean } = {},
) =>
  createQuery({
    profileId: 'product',
    profile,
    app: APP,
    store,
    vitals: true,
    now: () => 0,
    ...extra,
  }).ask('admin-1', question);
const lcp = (extra: Partial<Question> = {}): Question => ({
  metrics: ['lcp_p75'],
  dimensions: ['route'],
  period: { from: D1, to: D1 },
  ...extra,
});

describe('Web Vitals buckets', () => {
  it('counts a value in the first bucket whose bound it does not exceed', () => {
    expect(bucketOf('lcp', 0)).toBe(500);
    expect(bucketOf('lcp', 500)).toBe(500);
    expect(bucketOf('lcp', 501)).toBe(1000);
    expect(bucketOf('lcp', 999_999)).toBe(60000);
    expect(bucketOf('inp', 40)).toBe(50);
    expect(bucketOf('cls', 101)).toBe(150);
  });

  it('answers the bound of the bucket holding rank ceil(3n/4)', () => {
    expect(p75(new Map())).toBeNull();
    expect(p75(new Map([[1500, 1]]))).toBe(1500);
    // n = 4: rank 3.
    expect(
      p75(
        new Map([
          [3000, 1],
          [1000, 2],
          [2000, 1],
        ]),
      ),
    ).toBe(2000);
    // n = 7: rank 6.
    expect(
      p75(
        new Map([
          [1500, 4],
          [2500, 1],
          [3500, 1],
          [8000, 1],
        ]),
      ),
    ).toBe(3500);
  });
});

describe('Web Vitals questions', () => {
  const refused = (q: unknown, profile: Profile = product, on = true) => {
    try {
      planVitals(q as Question, profile, on);
    } catch (e) {
      return (e as { code: string }).code;
    }
    return 'planned';
  };

  it('are refused under a profile without web_vitals', () => {
    expect(refused(lcp(), profiles['internal-betrvg'])).toBe(
      'not_allowed_by_profile',
    );
  });

  it('are refused while collector.vitals is off, as /meta lists them', () => {
    expect(refused(lcp(), product, false)).toBe('not_allowed_by_profile');
  });

  it('ask one vitals metric, per route, by day or the period', () => {
    expect(refused(lcp())).toBe('planned');
    expect(refused(lcp({ granularity: 'day' }))).toBe('planned');
    expect(refused(lcp({ dimensions: [], filters: { route: [ROUTE] } }))).toBe(
      'planned',
    );
    for (const q of [
      lcp({ metrics: ['lcp_p75', 'inp_p75'] }),
      lcp({ metrics: ['lcp_p75', 'events'] }),
      lcp({ dimensions: ['device'] }),
      lcp({ dimensions: ['route', 'device'] }),
      lcp({ dimensions: [] }),
      lcp({ filters: { device: ['desktop'] } }),
      lcp({ filters: { route: [ROUTE, '/audit'] } }),
      lcp({ granularity: 'hour' }),
      lcp({ period: { from: D2, to: D1 } }),
    ])
      expect(refused(q), JSON.stringify(q)).toBe('invalid_question');
  });
});

describe.each(dialects)('Web Vitals storage (%s)', (_name, open) => {
  it('counts the first sample of each visitor per cell only', async () => {
    const db = await open();
    const v = (visitor: string, value: number) =>
      db.store.insertVitals({
        day: D1,
        app: APP,
        route: ROUTE,
        visitor,
        values: [
          { metric: 'lcp', bucket: bucketOf('lcp', value) },
          { metric: 'cls', bucket: bucketOf('cls', 30) },
        ],
      });
    expect(await v('a', 1200)).toBe(true);
    expect(await v('a', 1300)).toBe(true);
    expect(await v('b', 3100)).toBe(true);
    expect(await v('a', 9000)).toBe(true);
    // Nothing is answered before day close.
    expect(await db.store.readVitals(APP, D1, D1, 'lcp')).toEqual([]);
    await db.close(D1);
    const read = await db.store.readVitals(APP, D1, D1, 'lcp');
    // a's later samples (1300 and 9000) are dropped: one per visitor.
    expect(read.sort((a, b) => a.bucket - b.bucket)).toEqual([
      { day: D1, route: ROUTE, bucket: 1500, samples: 1 },
      { day: D1, route: ROUTE, bucket: 3500, samples: 1 },
    ]);
    expect(await db.store.readVitals(APP, D1, D1, 'cls')).toEqual([
      { day: D1, route: ROUTE, bucket: 50, samples: 2 },
    ]);
  });

  it('writes nothing once the day is closed', async () => {
    const db = await open();
    await db.close(D1);
    const written = await db.store.insertVitals({
      day: D1,
      app: APP,
      route: ROUTE,
      visitor: 'late',
      values: [{ metric: 'lcp', bucket: 500 }],
    });
    expect(written).toBe(false);
    expect(await db.count('vitals')).toBe(0);
    expect(await db.count('vitals_seen')).toBe(0);
  });

  it('deletes the visitor hashes at day close and the histograms with the daily rollups', async () => {
    const db = await open();
    await samples(db.store, D1, ROUTE, 'v', 2, 1000);
    await samples(db.store, D2, ROUTE, 'w', 2, 1000);
    expect(await db.count('vitals_seen')).toBe(4);
    expect(
      await db.store.jobs.closeDay(
        D1,
        META_DAY_CLOSE_LAST,
        () => [],
        'none',
        0,
      ),
    ).toBe(0);
    expect(await db.count('vitals_seen')).toBe(2);
    await db.store.jobs.purgeThrough(D2, 'none');
    expect(await db.count('vitals_seen')).toBe(0);
    await db.store.jobs.deleteRollupDayBefore(D2, APP);
    expect(await db.count('vitals')).toBe(1);
  });
});

describe('Web Vitals answers', () => {
  it('need samples from k visitors per day-cell, one per visitor', async () => {
    const db = await sqliteDb();
    await samples(db.store, D1, ROUTE, 'a', 4, 1200);
    await samples(db.store, D1, ROUTE, 'b', 1, 7000);
    await samples(db.store, D1, '/audit', 'c', 4, 900);
    // One visitor reloading six times counts once.
    for (let i = 0; i < 6; i++)
      await samples(db.store, D1, '/settings', 'same', 1, 400);
    await db.close(D1);
    const answer = (await ask(db.store, lcp())) as Answer;
    expect(answer.rows).toEqual([
      { route: '/audit', lcp_p75: null },
      { route: ROUTE, lcp_p75: 1500 },
      { route: '/settings', lcp_p75: null },
    ]);
    expect(answer.suppressed).toEqual([
      { cell: { route: '/audit' }, reason: 'below_k' },
      { cell: { route: '/settings' }, reason: 'below_k' },
    ]);
    expect(answer.partial).toEqual([]);
  });

  it('use the profile floor min_k where k is lower', async () => {
    const db = await sqliteDb();
    await samples(db.store, D1, ROUTE, 'a', 4, 1200);
    await samples(db.store, D1, '/audit', 'c', 5, 900);
    await db.close(D1);
    const site = profiles['public-site'];
    const answer = (await ask(db.store, lcp(), site, { k: 1 })) as Answer;
    expect(answer.k).toBe(5);
    expect(answer.rows).toEqual([
      { route: '/audit', lcp_p75: 1000 },
      { route: ROUTE, lcp_p75: null },
    ]);
    // A higher k still wins.
    const high = (await ask(db.store, lcp(), product, { k: 6 })) as Answer;
    expect(high.k).toBe(6);
    expect(high.rows.every((r) => r.lcp_p75 === null)).toBe(true);
  });

  it('leave out days below k and list the row as partial', async () => {
    const db = await sqliteDb();
    await samples(db.store, D1, ROUTE, 'a', 5, 1200);
    await samples(db.store, D2, ROUTE, 'b', 2, 9000);
    await db.close(D2);
    const period = { from: D1, to: D2 };
    const whole = (await ask(db.store, lcp({ period }))) as Answer;
    expect(whole.rows).toEqual([{ route: ROUTE, lcp_p75: 1500 }]);
    expect(whole.partial).toEqual([{ cell: { route: ROUTE } }]);
    const daily = (await ask(
      db.store,
      lcp({ period, granularity: 'day' }),
    )) as Answer;
    expect(daily.rows).toEqual([
      { route: ROUTE, bucket: `${D1}T00:00:00Z`, lcp_p75: 1500 },
      { route: ROUTE, bucket: `${D2}T00:00:00Z`, lcp_p75: null },
    ]);
  });

  it('leave suppressed rows out under suppressed_rows: hide', async () => {
    const db = await sqliteDb();
    await samples(db.store, D1, ROUTE, 'a', 5, 1200);
    await samples(db.store, D1, '/audit', 'c', 2, 900);
    await db.close(D1);
    const hide: Profile = { ...product, query: { suppressed_rows: 'hide' } };
    const answer = (await ask(db.store, lcp(), hide)) as Answer;
    expect(answer.rows).toEqual([{ route: ROUTE, lcp_p75: 1500 }]);
    expect(answer.suppressed).toEqual([]);
  });

  it('answer one route by filter and refuse a malformed question', async () => {
    const db = await sqliteDb();
    await samples(db.store, D1, ROUTE, 'a', 5, 1200);
    await samples(db.store, D1, '/audit', 'c', 5, 900);
    await db.close(D1);
    const one = (await ask(
      db.store,
      lcp({ dimensions: [], filters: { route: ['/audit'] } }),
    )) as Answer;
    expect(one.rows).toEqual([{ lcp_p75: 1000 }]);
    const bad = (await ask(db.store, lcp({ granularity: 'hour' }))) as Refusal;
    expect(bad.error).toBe('invalid_question');
  });
});

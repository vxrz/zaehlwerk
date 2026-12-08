import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/zaehlwerk.js';
import type { Zaehlwerk } from '../core/zaehlwerk.js';
import { sqliteSync } from '../db/sqlite.js';
import { dayClose } from '../jobs/index.js';
import { loadProfiles } from '../profiles.js';
import type { ProfileId } from '../profiles.js';
import { sqliteStore } from '../store/index.js';
import type { Store } from '../store/index.js';
import { createQuery, dayThrough } from './ask.js';
import type { Answer, Question } from './types.js';

// Decision 0013: days not closed yet are answered from their raw events.

const T = (iso: string) => Date.parse(iso);
const APP = 'steward';
const profiles = loadProfiles();

async function freshStore(): Promise<Store> {
  const store = sqliteStore(sqliteSync(new DatabaseSync(':memory:')));
  await store.migrate();
  return store;
}

/** `n` people viewing `route` at `iso`, each with their own hash. */
async function views(
  store: Store,
  iso: string,
  route: string,
  n: number,
  device: 'desktop' | 'mobile' = 'desktop',
  tag = route,
) {
  for (let i = 1; i <= n; i++)
    await store.insertEvent({
      ts: T(iso),
      app: APP,
      kind: 'view',
      name: route,
      props: null,
      visitor: `${tag}#${String(i)}`,
      referrer_host: null,
      country: null,
      device,
    });
}

function query(store: Store, id: ProfileId, at: () => number) {
  return createQuery({
    profileId: id,
    profile: profiles[id],
    app: APP,
    store,
    k: 5,
    now: at,
  });
}

async function answer(
  q: ReturnType<typeof query>,
  question: Partial<Question> = {},
): Promise<Answer> {
  const a = await q.ask('admin', {
    metrics: ['events', 'visitors'],
    dimensions: ['route'],
    period: { from: '2026-12-01', to: '2026-12-01' },
    ...question,
  });
  if ('error' in a) throw new Error(a.detail);
  return a;
}

describe('dayThrough', () => {
  it('is the start of the current hour or day, by the time resolution', () => {
    const now = T('2026-12-01T10:42:13Z');
    expect(dayThrough(now, profiles.product)).toBe(T('2026-12-01T10:00:00Z'));
    expect(dayThrough(now, profiles['internal-betrvg'])).toBe(
      T('2026-12-01T00:00:00Z'),
    );
  });
});

describe('the day so far', () => {
  it('counts raw events before the current hour, with exact visitors', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a', 6);
    await views(store, '2026-12-01T09:20:00Z', '/b', 5);
    await views(store, '2026-12-01T10:05:00Z', '/a', 3, 'desktop', 'late');
    let now = T('2026-12-01T10:30:00Z');
    const q = query(store, 'product', () => now);
    const early = await answer(q);
    expect(early.rows).toEqual([
      { route: '/a', events: 6, visitors: 6 },
      { route: '/b', events: 5, visitors: 5 },
    ]);
    expect(early.partial_day).toEqual({
      day: '2026-12-01',
      through: '2026-12-01T10:00:00Z',
    });
    now = T('2026-12-01T11:00:00Z');
    const later = await answer(q);
    expect(later.rows).toContainEqual({ route: '/a', events: 9, visitors: 9 });
    expect(later.partial_day?.through).toBe('2026-12-01T11:00:00Z');
  });

  it('suppresses below k on the day so far, with complementary cells', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a', 6);
    await views(store, '2026-12-01T09:10:00Z', '/b', 2);
    await views(store, '2026-12-01T09:10:00Z', '/c', 8);
    const a = await answer(
      query(store, 'product', () => T('2026-12-01T12:00:00Z')),
    );
    expect(a.rows).toEqual([
      { route: '/a', events: null, visitors: null },
      { route: '/b', events: null, visitors: null },
      { route: '/c', events: 8, visitors: 8 },
    ]);
    expect(a.suppressed).toEqual([
      { cell: { route: '/a' }, reason: 'complementary' },
      { cell: { route: '/b' }, reason: 'below_k' },
    ]);
  });

  it('gives the same cells before and after day close', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a/x', 6, 'desktop');
    await views(store, '2026-12-01T09:10:00Z', '/a/y', 7, 'mobile');
    await views(store, '2026-12-01T13:10:00Z', '/b', 3, 'mobile');
    await views(store, '2026-12-01T13:10:00Z', '/b', 9, 'desktop', 'b2');
    const q = query(store, 'product', () => T('2026-12-02T00:01:00Z'));
    const questions: Partial<Question>[] = [
      { dimensions: ['route'] },
      { dimensions: ['device'] },
      { dimensions: ['route', 'device'] },
      { dimensions: ['module'] },
      { dimensions: ['route'], filters: { device: ['mobile'] } },
      { dimensions: ['kind'], granularity: 'day' },
    ];
    const before = [];
    for (const question of questions) before.push(await answer(q, question));
    await dayClose(store, {
      now: T('2026-12-02T00:10:00Z'),
      profile: profiles.product,
    });
    expect(await store.lastClosedDay()).toBe('2026-12-01');
    for (const [i, question] of questions.entries())
      expect(await answer(q, question)).toEqual(before[i]);
  });

  it('answers nothing of today under time_resolution day', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T00:00:00Z', '/a', 9);
    const q = query(store, 'internal-betrvg', () => T('2026-12-01T18:00:00Z'));
    const a = await answer(q, { granularity: 'day' });
    expect(a.rows).toEqual([]);
    expect(a.partial_day).toEqual({
      day: '2026-12-01',
      through: '2026-12-01T00:00:00Z',
    });
  });

  it('answers a day that ended but is not closed yet in full', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T00:00:00Z', '/a', 9);
    const q = query(store, 'internal-betrvg', () => T('2026-12-02T00:30:00Z'));
    const a = await answer(q, { granularity: 'day' });
    expect(a.rows).toEqual([
      { bucket: '2026-12-01T00:00:00Z', route: '/a', events: 9, visitors: 9 },
    ]);
    expect(a.partial_day).toBeUndefined();
  });

  it('suppresses hours of today by their day-cell so far', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a', 6);
    await views(store, '2026-12-01T09:10:00Z', '/b', 2);
    // Hourly rollups as the rollup job writes them for hour 9.
    await store.jobs.rollupHour(
      T('2026-12-01T09:00:00Z'),
      'job/rollup/last',
      T('2026-12-01T10:10:00Z'),
    );
    const a = await answer(
      query(store, 'product', () => T('2026-12-01T10:10:00Z')),
      { metrics: ['events'], granularity: 'hour' },
    );
    // /b is below k on the day so far; /a, the only other cell, goes too.
    expect(a.rows).toEqual([
      { bucket: '2026-12-01T09:00:00Z', route: '/a', events: null },
      { bucket: '2026-12-01T09:00:00Z', route: '/b', events: null },
    ]);
    expect(a.suppressed).toEqual([
      {
        cell: { bucket: '2026-12-01T09:00:00Z', route: '/a' },
        reason: 'complementary',
      },
      {
        cell: { bucket: '2026-12-01T09:00:00Z', route: '/b' },
        reason: 'below_k',
      },
    ]);
  });

  it('reads again when day close runs meanwhile, never counting a day twice', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a', 6);
    let closing = true;
    let reads = 0;
    const racing: Store = {
      ...store,
      async readOpenDays(app, from, to) {
        reads++;
        // Day close commits between the marker read and the raw read; the
        // raw events stay (product keeps them), so the day would count twice.
        if (closing) {
          closing = false;
          await dayClose(store, {
            now: T('2026-12-02T00:10:00Z'),
            profile: profiles.product,
          });
        }
        return store.readOpenDays(app, from, to);
      },
    };
    const a = await answer(
      query(racing, 'product', () => T('2026-12-02T00:20:00Z')),
    );
    expect(a.rows).toEqual([{ route: '/a', events: 6, visitors: 6 }]);
    expect(reads).toBe(1);
  });

  it('marks only answers whose period includes today', async () => {
    const store = await freshStore();
    const q = query(store, 'product', () => T('2026-12-03T10:00:00Z'));
    expect((await answer(q)).partial_day).toBeUndefined();
    const today = await answer(q, {
      metrics: ['events'],
      period: { from: '2026-12-01', to: '2026-12-03' },
    });
    expect(today.partial_day).toEqual({
      day: '2026-12-03',
      through: '2026-12-03T10:00:00Z',
    });
  });
});

describe('meta', () => {
  const open: Zaehlwerk[] = [];
  afterEach(async () => {
    for (const zw of open.splice(0)) await zw.close();
  });

  it.each([
    ['product', '2026-12-01T10:00:00Z'],
    ['internal-betrvg', '2026-12-01T00:00:00Z'],
  ] as const)('reports how far %s reads today', async (profile, through) => {
    const zw = createZaehlwerk({
      profile,
      database: new DatabaseSync(':memory:'),
      app: APP,
      jobs: 'manual',
      authorize: () => true,
      now: () => T('2026-12-01T10:42:00Z'),
    });
    open.push(zw);
    const res = await zw.handler(
      new Request(`https://app.example${zw.basePath}/api/v1/meta`),
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.today_through).toBe(through);
  });
});

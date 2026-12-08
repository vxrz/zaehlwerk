import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveConfig } from '../core/config.js';
import { createHandler } from '../core/http.js';
import { createZaehlwerk } from '../core/zaehlwerk.js';
import type { Zaehlwerk } from '../core/zaehlwerk.js';
import { sqliteSync } from '../db/sqlite.js';
import { dayClose } from '../jobs/index.js';
import { loadProfiles } from '../profiles.js';
import type { Profile, ProfileId } from '../profiles.js';
import { sqliteStore } from '../store/index.js';
import type { Store } from '../store/index.js';
import { QueryBusy, createQuery, dayThrough } from './ask.js';
import type { AccessEntry, Answer, Question } from './types.js';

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

function query(
  store: Store,
  id: ProfileId,
  at: () => number,
  profile: Profile = profiles[id],
) {
  return createQuery({
    profileId: id,
    profile,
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

  it('moves on once the hourly rollup may close the hour, after its grace', () => {
    expect(dayThrough(T('2026-12-01T10:04:59Z'), profiles.product)).toBe(
      T('2026-12-01T09:00:00Z'),
    );
    expect(dayThrough(T('2026-12-01T10:05:00Z'), profiles.product)).toBe(
      T('2026-12-01T10:00:00Z'),
    );
    const betrvg = profiles['internal-betrvg'];
    expect(dayThrough(T('2026-12-02T00:04:59Z'), betrvg)).toBe(
      T('2026-12-01T00:00:00Z'),
    );
    expect(dayThrough(T('2026-12-02T00:05:00Z'), betrvg)).toBe(
      T('2026-12-02T00:00:00Z'),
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
    // Events only: visitors of the day so far are withheld.
    expect(early.rows).toEqual([
      { route: '/a', events: 6, visitors: null },
      { route: '/b', events: 5, visitors: null },
    ]);
    expect(early.suppressed).toEqual([
      { cell: { route: '/a' }, reason: 'partial_day' },
      { cell: { route: '/b' }, reason: 'partial_day' },
    ]);
    expect(early.partial_day).toEqual({
      day: '2026-12-01',
      through: '2026-12-01T10:00:00Z',
    });
    now = T('2026-12-01T11:10:00Z');
    const later = await answer(q);
    expect(later.rows).toContainEqual({
      route: '/a',
      events: 9,
      visitors: null,
    });
    expect(later.partial_day?.through).toBe('2026-12-01T11:00:00Z');
    // Once the day has ended it is answered in full, visitors included.
    now = T('2026-12-02T00:05:00Z');
    expect((await answer(q)).rows).toEqual([
      { route: '/a', events: 9, visitors: 9 },
      { route: '/b', events: 5, visitors: 5 },
    ]);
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
      { route: '/c', events: 8, visitors: null },
    ]);
    expect(a.suppressed).toEqual([
      { cell: { route: '/a' }, reason: 'complementary' },
      { cell: { route: '/b' }, reason: 'below_k' },
      { cell: { route: '/c' }, reason: 'partial_day' },
    ]);
  });

  it('withholds visitors of today only; closed days keep them', async () => {
    const store = await freshStore();
    await views(store, '2026-11-30T09:10:00Z', '/a', 6, 'desktop', 'old');
    await dayClose(store, {
      now: T('2026-12-01T00:10:00Z'),
      profile: profiles.product,
    });
    await views(store, '2026-12-01T09:10:00Z', '/a', 7);
    const at = () => T('2026-12-01T12:00:00Z');
    const period = { from: '2026-11-30', to: '2026-12-01' };
    const byDay = await answer(query(store, 'product', at), {
      metrics: ['events', 'visitors', 'visitor_days'],
      period,
      granularity: 'day',
    });
    expect(byDay.rows).toEqual([
      {
        bucket: '2026-11-30T00:00:00Z',
        route: '/a',
        events: 6,
        visitors: 6,
        visitor_days: 6,
      },
      {
        bucket: '2026-12-01T00:00:00Z',
        route: '/a',
        events: 7,
        visitors: null,
        visitor_days: null,
      },
    ]);
    expect(byDay.suppressed).toEqual([
      {
        cell: { bucket: '2026-12-01T00:00:00Z', route: '/a' },
        reason: 'partial_day',
      },
    ]);
    // A cell over the whole period counts today too, so it shows events only.
    const total = await answer(query(store, 'product', at), {
      metrics: ['events', 'visitor_days'],
      period,
    });
    expect(total.rows).toEqual([
      { route: '/a', events: 13, visitor_days: null },
    ]);
    expect(total.suppressed).toEqual([
      { cell: { route: '/a' }, reason: 'partial_day' },
    ]);
    // Events only: nothing is withheld, nothing is listed.
    const events = await answer(query(store, 'product', at), {
      metrics: ['events'],
      period,
    });
    expect(events.suppressed).toEqual([]);
    // Under hide the row stays, with null visitors and no list.
    const hiding: Profile = {
      ...profiles.product,
      query: { ...profiles.product.query, suppressed_rows: 'hide' },
    };
    const hidden = await answer(query(store, 'product', at, hiding), {
      metrics: ['events', 'visitor_days'],
      period,
    });
    expect(hidden.rows).toEqual([
      { route: '/a', events: 13, visitor_days: null },
    ]);
    expect(hidden.suppressed).toEqual([]);
    expect(hidden.partial_day?.day).toBe('2026-12-01');
  });

  it('gives the same cells before and after day close', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a/x', 6, 'desktop');
    await views(store, '2026-12-01T09:10:00Z', '/a/y', 7, 'mobile');
    await views(store, '2026-12-01T13:10:00Z', '/b', 3, 'mobile');
    await views(store, '2026-12-01T13:10:00Z', '/b', 9, 'desktop', 'b2');
    const q = query(store, 'product', () => T('2026-12-02T00:06:00Z'));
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

  /** A store whose day-close marker reads as `marks` gives them, then real. */
  function moving(store: Store, marks: (string | undefined)[]) {
    let reads = 0;
    const s: Store = {
      ...store,
      lastClosedDay: async () =>
        marks.length > 0 ? marks.shift() : store.lastClosedDay(),
      async readOpenDays(app, from, to) {
        reads++;
        return store.readOpenDays(app, from, to);
      },
    };
    return { store: s, reads: () => reads };
  }

  it('answers from the rollups once day close has closed the day it kept moving on', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a', 6);
    await dayClose(store, {
      now: T('2026-12-02T00:10:00Z'),
      profile: profiles.product,
    });
    // Three reads see the marker move; product keeps the raw events, so
    // taking any of them would count the day twice.
    const m = moving(store, [
      undefined,
      '2026-11-29',
      undefined,
      '2026-11-29',
      undefined,
      '2026-11-29',
    ]);
    const a = await answer(
      query(m.store, 'product', () => T('2026-12-02T00:20:00Z')),
    );
    expect(m.reads()).toBe(3);
    expect(a.rows).toEqual([{ route: '/a', events: 6, visitors: 6 }]);
    expect(a.partial_day).toBeUndefined();
  });

  it('refuses to answer, retryably, when day close keeps moving', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T09:10:00Z', '/a', 6);
    const marks: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) marks.push(undefined, '2026-11-29');
    const m = moving(store, marks);
    const seen: AccessEntry[] = [];
    const q = createQuery({
      profileId: 'product',
      profile: profiles.product,
      app: APP,
      store: m.store,
      k: 5,
      now: () => T('2026-12-02T00:20:00Z'),
      onAccess: (e) => {
        seen.push(e);
      },
    });
    await expect(
      q.ask('admin', {
        metrics: ['events'],
        period: { from: '2026-12-01', to: '2026-12-01' },
      }),
    ).rejects.toBeInstanceOf(QueryBusy);
    expect(m.reads()).toBe(3);
    // The audit record says it was not answered, never `answered`.
    expect(seen.map((e) => e.outcome)).toEqual(['unavailable']);
    const log = await store.readAccess(APP, 10);
    expect(log.map((r) => [r.actor, r.outcome])).toEqual([
      ['admin', 'unavailable'],
    ]);
    // The access-log API can filter for it.
    expect(
      (await store.readAccess(APP, 10, undefined, { outcome: 'unavailable' }))
        .length,
    ).toBe(1);
  });

  it('counts the hours the hourly rollup may close, so hours and day agree', async () => {
    const store = await freshStore();
    await views(store, '2026-12-01T08:10:00Z', '/a', 6);
    await views(store, '2026-12-01T09:10:00Z', '/a', 6, 'desktop', 'nine');
    // At 10:03 hour 9 is still within the rollup's grace.
    const q = query(store, 'product', () => T('2026-12-01T10:03:00Z'));
    const a = await answer(q, { metrics: ['events'] });
    expect(a.rows).toEqual([{ route: '/a', events: 6 }]);
    expect(a.partial_day?.through).toBe('2026-12-01T09:00:00Z');
  });

  it('marks only answers whose period includes today', async () => {
    const store = await freshStore();
    const q = query(store, 'product', () => T('2026-12-03T10:10:00Z'));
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

describe('the HTTP API when day close keeps moving', () => {
  it('answers 503 with Retry-After, so the dashboard can ask again', async () => {
    const store = await freshStore();
    const cfg = resolveConfig({
      profile: 'product',
      database: new DatabaseSync(':memory:'),
      app: APP,
      jobs: 'manual',
      authorize: () => true,
    });
    const handler = createHandler({
      cfg,
      query: {
        k: 5,
        dimensions: ['route'],
        ask: () => Promise.reject(new QueryBusy()),
        logRead: () => Promise.resolve(),
      },
      store,
      status: () => Promise.reject(new Error('not asked')),
      begin: () => Promise.resolve(),
      isClosed: () => false,
      rejected: () => Promise.resolve(0),
    });
    const res = await handler(
      new Request(
        `https://app.example${cfg.basePath}/api/v1/stats?metrics=events&from=2026-12-01&to=2026-12-01`,
      ),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('1');
    expect(await res.json()).toEqual({ error: 'unavailable' });
  });
});

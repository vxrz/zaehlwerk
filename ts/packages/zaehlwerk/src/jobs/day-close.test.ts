import { describe, expect, it } from 'vitest';
import { DayClosedError, ingest } from '../ingest/index.js';
import type { TrackInput, ViewInput } from '../ingest/index.js';
import { createQuery } from '../query/index.js';
import type { Question } from '../query/index.js';
import { loadProfiles } from '../profiles.js';
import type { Profile, ProfileId } from '../profiles.js';
import { rollupProps } from '../store/jobs-storage.js';
import type { DayGroup } from '../store/jobs-storage.js';
import { buildDayRows, groupings } from './day-close.js';
import { APP, T, add, backends, count, meta, useDbs } from './db.fixture.js';
import type { Db } from './db.fixture.js';
import { META_DAY_CLOSE_LAST, dayClose, rollup } from './index.js';

useDbs();
const profiles = loadProfiles();
const product = profiles.product;
const betrvg = profiles['internal-betrvg'];
const UA = 'Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0';

const close = (db: Db, iso: string, profile: Profile = product) =>
  dayClose(db.store, { now: T(iso), profile });

async function dayRows(db: Db, grouping?: string) {
  const where = grouping === undefined ? '' : ` WHERE grouping = '${grouping}'`;
  const rows = await db.all(
    `SELECT day, app, grouping, kind, name, props, referrer_host, country, device, events, visitors FROM ${db.prefix}rollup_day${where} ORDER BY day, app, grouping, kind, name, props, referrer_host, country, device`,
  );
  return rows.map((r) => ({
    day: String(r.day),
    grouping: String(r.grouping),
    kind: String(r.kind),
    name: String(r.name),
    props: String(r.props),
    referrer_host: String(r.referrer_host),
    country: String(r.country),
    device: String(r.device),
    events: Number(r.events),
    visitors: r.visitors === null ? null : Number(r.visitors),
  }));
}

/** Feeds views and track calls through ingestion, as a host would. */
async function feed(
  db: Db,
  profile: Profile,
  inputs: (ViewInput | TrackInput)[],
  props: Record<string, string[]> = {},
) {
  const ctx = { profile, app: APP, props, salts: db.store.salts };
  for (const input of inputs) {
    const row = await ingest(input, ctx);
    if (row !== null) await db.store.insertEvent(row);
  }
}

/** One view per user, as the scenarios' `as_users` does. */
function users(
  prefix: string,
  n: number,
  at: string,
  route: string,
): ViewInput[] {
  return Array.from({ length: n }, (_, i) => {
    const num = String(i + 1);
    return {
      kind: 'view',
      route,
      userId: `${prefix}${num.padStart(2, '0')}`,
      ip: `198.51.100.${num}`,
      userAgent: UA,
      at: T(at),
    };
  });
}

function group(extra: Partial<DayGroup>): DayGroup {
  return {
    app: APP,
    kind: 'view',
    name: '/processes',
    props: '',
    referrer_host: '',
    country: '',
    device: 'desktop',
    visitor: 'v1',
    events: 1,
    ...extra,
  };
}

describe('groupings', () => {
  it('lists every sorted subset of up to four members', () => {
    const g = groupings(['name', 'kind', 'device']).map((m) => m.join(','));
    expect(g.sort()).toEqual(
      [
        '',
        'device',
        'device,kind',
        'device,kind,name',
        'device,name',
        'kind',
        'kind,name',
        'name',
      ].sort(),
    );
    const many = groupings([
      'country',
      'device',
      'kind',
      'name',
      'prop.a',
      'prop.b',
    ]);
    expect(Math.max(...many.map((m) => m.length))).toBe(4);
    for (const m of many) {
      expect([...m].sort()).toEqual(m);
    }
  });
});

describe('rollupProps', () => {
  it('adds $zw.utm_source, keys sorted, only when the host records it', () => {
    expect(rollupProps('{"t":"cron"}', 'newsletter', true)).toBe(
      '{"$zw.utm_source":"newsletter","t":"cron"}',
    );
    expect(rollupProps('', 'newsletter', true)).toBe(
      '{"$zw.utm_source":"newsletter"}',
    );
    // Turned off later: the column may still hold values; no key is written.
    expect(rollupProps('{"t":"cron"}', 'newsletter', false)).toBe(
      '{"t":"cron"}',
    );
    expect(rollupProps('', '', true)).toBe('');
  });
});

describe('buildDayRows', () => {
  it('follows the grouping contract for props and visitors', () => {
    const rows = buildDayRows(
      [
        group({
          kind: 'event',
          name: 'run',
          props: '{"n":3,"t":"cron"}',
          visitor: 'a',
        }),
        group({
          kind: 'event',
          name: 'run',
          props: '{"n":"3"}',
          visitor: 'b',
          events: 2,
        }),
        group({ kind: 'event', name: 'run', props: '', visitor: 'a' }),
        group({ visitor: null }),
      ],
      ['device', 'kind', 'name'],
      new Set(['x']),
      true,
    );
    const pick = (grouping: string) =>
      rows
        .filter((r) => r.grouping === grouping)
        .map((r) => ({
          props: r.props,
          events: r.events,
          visitors: r.visitors,
        }));
    expect(pick('')).toEqual([{ props: '', events: 5, visitors: 2 }]);
    // 3 and "3" are one dimension value; an absent key is ''.
    expect(pick('prop.n')).toEqual([
      { props: '', events: 2, visitors: 1 },
      { props: '{"n":"3"}', events: 3, visitors: 2 },
    ]);
    expect(pick('prop.n,prop.t')).toContainEqual({
      props: '{"n":"3","t":"cron"}',
      events: 1,
      visitors: 1,
    });
    // An allow-listed key no event carries still gets its groupings.
    expect(pick('prop.x')).toEqual([{ props: '', events: 5, visitors: 2 }]);
    const route = rows.filter((r) => r.grouping === 'kind,name');
    expect(route.map((r) => [r.kind, r.name, r.device, r.events])).toEqual([
      ['event', 'run', '', 4],
      ['view', '/processes', '', 1],
    ]);
    expect(rows.some((r) => r.grouping.includes('referrer_host'))).toBe(false);
  });

  it('keeps the UTM source under $zw.utm_source in props, keys sorted', () => {
    const rows = buildDayRows(
      [
        group({
          kind: 'event',
          name: 'run',
          props: '{"t":"cron"}',
          visitor: 'a',
        }),
        group({ utm_source: 'newsletter', visitor: 'a' }),
        group({ utm_source: 'newsletter', visitor: 'b' }),
        group({ utm_source: '', visitor: 'c' }),
      ],
      ['kind', 'name', 'utm_source'],
      new Set(),
      true,
    );
    const pick = (grouping: string) =>
      rows
        .filter((r) => r.grouping === grouping)
        .map((r) => [r.props, r.events, r.visitors]);
    expect(pick('utm_source')).toEqual([
      ['', 2, 2],
      ['{"$zw.utm_source":"newsletter"}', 2, 2],
    ]);
    expect(pick('prop.t,utm_source')).toContainEqual([
      '{"$zw.utm_source":"newsletter"}',
      2,
      2,
    ]);
    expect(pick('prop.t,utm_source')).toContainEqual(['{"t":"cron"}', 1, 1]);
    // A grouping without the member never carries it.
    expect(pick('kind,name').every(([p]) => p === '')).toBe(true);
    expect(rows.some((r) => r.grouping.includes('prop.$'))).toBe(false);
  });

  it('stores null visitors for a profile without a visitor hash', () => {
    const rows = buildDayRows(
      [group({ visitor: null })],
      ['name'],
      new Set(),
      false,
    );
    expect(rows.map((r) => r.visitors)).toEqual([null, null]);
  });
});

describe.each(backends)('day close on %s', (_label, fresh, skip) => {
  describe.skipIf(skip)('suite', () => {
    it('writes every grouping the profile allows, then deletes the salt (Z07, product)', async () => {
      const db = await fresh();
      await feed(db, product, [
        ...users('z07-a', 3, '2026-12-01T09:05:00Z', '/processes/:id'),
        {
          kind: 'view',
          route: '/audit',
          userId: 'z07-a01',
          referrer: 'https://intranet.example/wiki',
          at: T('2026-12-01T10:00:00Z'),
        },
      ]);
      expect(await count(db, 'salt')).toBe(1);
      const r = await close(db, '2026-12-02T00:05:00Z');
      expect(r).toEqual({ days: 1, from: '2026-12-01', to: '2026-12-01' });
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
      expect(await count(db, 'salt')).toBe(0);
      // product keeps raw events (30 days) with their hashes.
      expect(await count(db, 'events')).toBe(4);
      const groupingsWritten = new Set(
        (await dayRows(db)).map((x) => x.grouping),
      );
      expect(groupingsWritten).toEqual(
        new Set(
          groupings([
            'country',
            'device',
            'kind',
            'module.1',
            'name',
            'referrer_host',
          ])
            // module only with kind and never with name (decision 0008)
            .filter(
              (m) =>
                !m.includes('module.1') ||
                (m.includes('kind') && !m.includes('name')),
            )
            .map((m) => m.join(',')),
        ),
      );
      // A module is a day-cell of its own; its value is stored in `name`.
      expect(await dayRows(db, 'kind,module.1')).toMatchObject([
        { kind: 'view', name: '/audit', events: 1, visitors: 1 },
        { kind: 'view', name: '/processes', events: 3, visitors: 3 },
      ]);
      expect(await dayRows(db, '')).toMatchObject([{ events: 4, visitors: 3 }]);
      // `kind` is a grouping of its own, without `name`.
      expect(await dayRows(db, 'kind')).toMatchObject([
        { kind: 'view', name: '', events: 4, visitors: 3 },
      ]);
      expect(await dayRows(db, 'kind,name,referrer_host')).toMatchObject([
        {
          kind: 'view',
          name: '/audit',
          referrer_host: 'intranet.example',
          events: 1,
          visitors: 1,
        },
        {
          kind: 'view',
          name: '/processes/:id',
          referrer_host: '',
          events: 3,
          visitors: 3,
        },
      ]);
    });

    it('purges raw events and visitor hashes under internal-betrvg (Z07)', async () => {
      const db = await fresh();
      await feed(
        db,
        betrvg,
        users('z07-b', 2, '2026-12-01T13:00:00Z', '/audit'),
      );
      expect(await count(db, 'events')).toBe(2);
      await close(db, '2026-12-02T00:05:00Z', betrvg);
      expect(await count(db, 'events')).toBe(0);
      expect(await count(db, 'salt')).toBe(0);
      expect(await dayRows(db, 'kind,name')).toMatchObject([
        { day: '2026-12-01', name: '/audit', events: 2, visitors: 2 },
      ]);
      const all = await dayRows(db);
      expect(all.some((x) => /referrer_host|country/.test(x.grouping))).toBe(
        false,
      );
    });

    it('nulls visitor hashes but keeps raw events where only the hash ends at day close', async () => {
      const db = await fresh();
      const hashOnly: Profile = {
        ...product,
        visitor: { ...product.visitor, hash_kept: 'until_day_close' },
      };
      await add(db, T('2026-12-01T09:00:00Z'), 2);
      await add(db, T('2026-12-02T09:00:00Z'), 1);
      await close(db, '2026-12-02T00:05:00Z', hashOnly);
      const rows = await db.all(
        `SELECT ts, visitor FROM ${db.prefix}events ORDER BY ts`,
      );
      expect(rows.map((x) => x.visitor)).toEqual([null, null, 'v1']);
      expect(await dayRows(db, '')).toMatchObject([{ events: 2, visitors: 1 }]);
    });

    it('waits for the grace period after midnight', async () => {
      const db = await fresh();
      await feed(db, betrvg, users('g', 1, '2026-12-01T23:59:00Z', '/audit'));
      const r = await close(db, '2026-12-02T00:04:59Z', betrvg);
      expect(r.days).toBe(0);
      expect(await count(db, 'rollup_day')).toBe(0);
      expect(await count(db, 'events')).toBe(1);
      expect(await count(db, 'salt')).toBe(1);
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-11-30');
    });

    it('a repeat changes nothing', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:00:00Z'), 3);
      await close(db, '2026-12-02T00:05:00Z');
      const before = await dayRows(db);
      const again = await close(db, '2026-12-02T00:05:00Z');
      expect(again.days).toBe(0);
      await close(db, '2026-12-02T08:00:00Z');
      expect(await dayRows(db)).toEqual(before);
    });

    it('catches up on several days after downtime, and records the last day', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:00:00Z'), 1);
      await add(db, T('2026-12-02T09:00:00Z'), 2);
      await add(db, T('2026-12-04T09:00:00Z'), 3);
      await add(db, T('2026-12-06T09:00:00Z'), 4); // today: stays open
      const r = await close(db, '2026-12-06T10:00:00Z');
      expect(r).toEqual({ days: 3, from: '2026-12-01', to: '2026-12-04' });
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-05');
      expect((await dayRows(db, '')).map((x) => [x.day, x.events])).toEqual([
        ['2026-12-01', 1],
        ['2026-12-02', 2],
        ['2026-12-04', 3],
      ]);
    });

    it('records the last day even with no events at all', async () => {
      const db = await fresh();
      await close(db, '2026-12-02T00:05:00Z');
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
    });

    it('never recomputes a closed day; late arrivals are purged uncounted', async () => {
      const db = await fresh();
      await feed(db, betrvg, users('l', 2, '2026-12-01T10:00:00Z', '/audit'));
      await close(db, '2026-12-02T00:05:00Z', betrvg);
      // A late event with a visitor would need the closed day's salt: it is
      // refused, and the salt does not come back.
      await expect(
        feed(db, betrvg, users('m', 1, '2026-12-01T23:59:00Z', '/audit')),
      ).rejects.toThrow(DayClosedError);
      expect(await count(db, 'salt')).toBe(0);
      // A late row that reached the table anyway is purged uncounted.
      await add(db, T('2026-12-01T23:59:00Z'), 1, { name: '/audit' });
      await close(db, '2026-12-02T01:00:00Z', betrvg);
      expect(await count(db, 'salt')).toBe(0);
      expect(await count(db, 'events')).toBe(0);
      expect(await dayRows(db, '')).toMatchObject([{ events: 2, visitors: 2 }]);
    });

    // Only the async pg backend runs the two in parallel; on the synchronous
    // and queued backends this checks idempotence, not locking.
    it('two concurrent runs give the same rows as one', async () => {
      const one = await fresh();
      const two = await fresh();
      for (const db of [one, two]) {
        await add(db, T('2026-12-01T09:00:00Z'), 3, { visitor: 'a' });
        await add(db, T('2026-12-02T09:00:00Z'), 2, {
          visitor: 'b',
          name: '/x',
        });
      }
      await close(one, '2026-12-03T00:05:00Z', betrvg);
      const opts = { now: T('2026-12-03T00:05:00Z'), profile: betrvg };
      const reports = await Promise.all([
        dayClose(two.store, opts),
        dayClose(two.other(), opts),
      ]);
      expect(reports[0].days + reports[1].days).toBe(2);
      expect(await dayRows(two)).toEqual(await dayRows(one));
      expect(await count(two, 'events')).toBe(0);
    });

    it('rejects a non-integer now', async () => {
      const db = await fresh();
      await expect(
        dayClose(db.store, { now: 1.5, profile: product }),
      ).rejects.toThrow(TypeError);
    });

    it('leaves no visitor hash or salt under internal-betrvg (scan)', async () => {
      const db = await fresh();
      await feed(
        db,
        betrvg,
        [
          ...users('z03-u', 3, '2026-12-01T08:00:00Z', '/processes/:id'),
          {
            kind: 'event',
            name: 'process.run_started',
            props: { trigger: 'manual' },
            userId: 'z03-u01',
            at: T('2026-12-01T14:05:00Z'),
          },
        ],
        { 'process.run_started': ['trigger'] },
      );
      const hashes = (
        await db.all(`SELECT DISTINCT visitor FROM ${db.prefix}events`)
      ).map((x) => String(x.visitor));
      expect(hashes).toHaveLength(3);
      await close(db, '2026-12-02T00:05:00Z', betrvg);
      expect(await count(db, 'salt')).toBe(0);
      expect(await count(db, 'events')).toBe(0);
      const tables = (
        await db.all(
          db.prefix === 'zw_'
            ? `SELECT name FROM sqlite_master WHERE type = 'table'`
            : `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${db.prefix}'`,
        )
      ).map((x) => String(x.name));
      expect(tables.length).toBeGreaterThan(5);
      for (const t of tables) {
        const text = JSON.stringify(
          await db.all(`SELECT * FROM ${t}`),
        ).toLowerCase();
        for (const h of hashes)
          expect(text, `${t} holds a visitor hash`).not.toContain(h);
        for (const id of ['z03-u01', '198.51.100.1', 'zwconformance'])
          expect(text, `${t} holds ${id}`).not.toContain(id);
      }
      expect(await dayRows(db, 'kind,name,prop.trigger')).toMatchObject([
        {
          kind: 'event',
          name: 'process.run_started',
          props: '{"trigger":"manual"}',
          events: 1,
        },
        { kind: 'view', name: '/processes/:id', props: '', events: 3 },
      ]);
    });

    // spec/scenarios/Z05-module.yaml, run directly (no generic scenario runner yet).
    it('Z05-module: a module is its own day-cell, and its hidden route stays hidden', async () => {
      const db = await fresh();
      const profile = product;
      await feed(db, profile, [
        ...users('z05m-a', 20, '2026-12-01T09:00:00Z', '/processes'),
        ...users('z05m-b', 12, '2026-12-01T09:10:00Z', '/processes/:id'),
        ...users('z05m-c', 3, '2026-12-01T09:20:00Z', '/processes/:id/runs'),
        ...users('z05m-d', 8, '2026-12-01T09:30:00Z', '/settings'),
      ]);
      await rollup(db.store, { now: T('2026-12-02T00:05:00Z'), profile });
      await dayClose(db.store, { now: T('2026-12-02T00:05:00Z'), profile });
      const q = createQuery({
        profileId: 'product',
        profile,
        app: APP,
        store: db.store,
        now: () => 1,
      });
      const ask = async (question: Partial<Question>) =>
        q.ask('z05m-admin', {
          metrics: ['events', 'visitors'],
          period: { from: '2026-12-01', to: '2026-12-01' },
          ...question,
        });
      // The users of /processes are 20 + 12 + 3 different people: 35.
      expect(await ask({ dimensions: ['module'] })).toMatchObject({
        rows: [
          { module: '/processes', events: 35, visitors: 35 },
          { module: '/settings', events: 8, visitors: 8 },
        ],
        suppressed: [],
      });
      // The module line hides /processes/:id too: 35 - 20 is two routes.
      expect(await ask({ dimensions: ['route'] })).toMatchObject({
        rows: [
          { route: '/processes', events: 20, visitors: 20 },
          { route: '/processes/:id', events: null, visitors: null },
          { route: '/processes/:id/runs', events: null, visitors: null },
          { route: '/settings', events: null, visitors: null },
        ],
        suppressed: [
          { cell: { route: '/processes/:id' }, reason: 'complementary' },
          { cell: { route: '/processes/:id/runs' }, reason: 'below_k' },
          { cell: { route: '/settings' }, reason: 'complementary' },
        ],
      });
      expect(
        await ask({ metrics: ['events'], filters: { module: ['/processes'] } }),
      ).toMatchObject({ rows: [{ events: 35 }], suppressed: [] });
      const refused: Partial<Question>[] = [
        { dimensions: ['module', 'route'] },
        { dimensions: ['module'], filters: { kind: ['view'] } },
        { dimensions: ['module'], filters: { name: ['/settings'] } },
      ];
      for (const bad of refused)
        expect(await ask(bad)).toMatchObject({ error: 'invalid_question' });
    });

    it('writes modules at the configured depth, from views only', async () => {
      const db = await fresh();
      await feed(db, product, [
        ...users('d2-a', 2, '2026-12-01T09:00:00Z', '/processes/:id/runs'),
        ...users('d2-b', 2, '2026-12-01T09:00:00Z', '/admin/users/:id'),
        ...users('d2-c', 1, '2026-12-01T09:00:00Z', '/'),
        {
          kind: 'event',
          name: '/admin/users',
          userId: 'd2-e',
          at: T('2026-12-01T10:00:00Z'),
        },
      ]);
      await dayClose(db.store, {
        now: T('2026-12-02T00:05:00Z'),
        profile: product,
        modules: { depth: 2 },
      });
      // The depth is part of the member: only module.2 cells are written.
      expect(await dayRows(db, 'kind,module.2')).toMatchObject([
        { kind: 'view', name: '/', events: 1, visitors: 1 },
        { kind: 'view', name: '/admin/users', events: 2, visitors: 2 },
        { kind: 'view', name: '/processes', events: 2, visitors: 2 },
      ]);
      expect(await dayRows(db, 'kind,module.1')).toEqual([]);
      expect(await dayRows(db, 'kind,module.2,name')).toEqual([]);
      expect(await dayRows(db, 'module.2')).toEqual([]);
    });

    describe.each([
      ['shown', product],
      [
        'hidden',
        {
          ...product,
          query: { ...product.query, suppressed_rows: 'hide' },
        },
      ],
    ] as const)(
      'utm_source with referrer_host, rows below k %s',
      (_mode, profile) => {
        it.each(['day', 'hour'] as const)(
          'suppresses on %s answers',
          async (granularity) => {
            const db = await fresh();
            const ctx = {
              profile,
              app: APP,
              props: {},
              salts: db.store.salts,
              utmSource: {},
            };
            const at = '2026-12-01T09:00:00Z';
            const cell = (
              prefix: string,
              n: number,
              utm: string | undefined,
              ref: string | undefined,
            ) =>
              users(prefix, n, at, '/pricing').map((v) => ({
                ...v,
                ...(utm === undefined ? {} : { utmSource: utm }),
                ...(ref === undefined ? {} : { referrer: ref }),
              }));
            const news = 'https://news.example/a';
            const other = 'https://other.example/';
            // Two cells below k; each line through one of them hides its
            // smallest other cell, which closes a rectangle of four.
            const inputs: ViewInput[] = [
              ...cell('z19-a', 2, 'newsletter', undefined),
              ...cell('z19-b', 9, 'newsletter', news),
              ...cell('z19-c', 6, 'newsletter', other),
              ...cell('z19-d', 6, 'partner', undefined),
              ...cell('z19-e', 8, 'partner', news),
              ...cell('z19-f', 3, 'partner', other),
              ...cell('z19-g', 7, undefined, undefined),
              ...cell('z19-h', 7, undefined, news),
              ...cell('z19-i', 7, undefined, other),
            ];
            for (const input of inputs) {
              const row = await ingest(input, ctx);
              if (row !== null) await db.store.insertEvent(row);
            }
            const now = T('2026-12-02T00:05:00Z');
            await rollup(db.store, { now, profile, utmSource: true });
            await dayClose(db.store, { now, profile, utmSource: true });
            const a = await createQuery({
              profileId: 'product',
              profile,
              app: APP,
              store: db.store,
              now: () => 1,
              k: 5,
              utmSource: true,
            }).ask('z19-admin', {
              metrics: ['events'],
              dimensions: ['utm_source', 'referrer_host'],
              period: { from: '2026-12-01', to: '2026-12-01' },
              granularity,
            });
            if ('error' in a) throw new Error(a.detail);
            const rows = a.rows
              .map((r) => [r.utm_source, r.referrer_host, r.events])
              .sort();
            const cells = a.suppressed
              .map((s) => [s.cell.utm_source, s.cell.referrer_host, s.reason])
              .sort();
            if (profile.query.suppressed_rows === 'hide') {
              // Left out, and nothing lists them (decision 0007).
              expect(rows).toEqual([
                ['', '', 7],
                ['', 'news.example', 7],
                ['', 'other.example', 7],
                ['newsletter', 'news.example', 9],
                ['partner', 'news.example', 8],
              ]);
              expect(cells).toEqual([]);
              return;
            }
            expect(rows).toEqual([
              ['', '', 7],
              ['', 'news.example', 7],
              ['', 'other.example', 7],
              ['newsletter', '', null],
              ['newsletter', 'news.example', 9],
              ['newsletter', 'other.example', null],
              ['partner', '', null],
              ['partner', 'news.example', 8],
              ['partner', 'other.example', null],
            ]);
            expect(cells).toEqual([
              ['newsletter', '', 'below_k'],
              ['newsletter', 'other.example', 'complementary'],
              ['partner', '', 'complementary'],
              ['partner', 'other.example', 'below_k'],
            ]);
          },
        );
      },
    );

    it('Z19: the UTM source from views through rollups to ask, k enforced', async () => {
      const db = await fresh();
      const ctx = {
        profile: product,
        app: APP,
        props: {},
        salts: db.store.salts,
        utmSource: {},
      };
      const sourced = (n: number, prefix: string, utm?: string) =>
        users(prefix, n, '2026-12-01T09:00:00Z', '/processes').map((v) =>
          utm === undefined ? v : { ...v, utmSource: utm },
        );
      for (const input of [
        ...sourced(7, 'z19-n', 'Newsletter'),
        ...sourced(2, 'z19-p', 'partner'),
        ...sourced(5, 'z19-x'),
        ...sourced(1, 'z19-e', 'jane@mail.example'),
      ]) {
        const row = await ingest(input, ctx);
        if (row !== null) await db.store.insertEvent(row);
      }
      const now = T('2026-12-02T00:05:00Z');
      await rollup(db.store, { now, profile: product, utmSource: true });
      await dayClose(db.store, { now, profile: product, utmSource: true });
      const ask = (on: boolean, granularity: 'hour' | 'day') =>
        createQuery({
          profileId: 'product',
          profile: product,
          app: APP,
          store: db.store,
          now: () => 1,
          k: 5,
          utmSource: on,
        }).ask('z19-admin', {
          // Hour buckets answer events only; one view per person here.
          metrics: [granularity === 'hour' ? 'events' : 'visitors'],
          dimensions: ['utm_source'],
          period: { from: '2026-12-01', to: '2026-12-01' },
          granularity,
        });
      // From rollup_day, and from rollup_hour aggregated in memory.
      for (const granularity of ['day', 'hour'] as const) {
        const a = await ask(true, granularity);
        if ('error' in a) throw new Error(a.detail);
        const rows = a.rows.map((r) => ({
          utm_source: r.utm_source,
          visitors: granularity === 'hour' ? r.events : r.visitors,
        }));
        expect(rows).toEqual(
          expect.arrayContaining([
            { utm_source: 'newsletter', visitors: 7 },
            { utm_source: '', visitors: null },
            { utm_source: 'partner', visitors: null },
          ]),
        );
        expect(rows).toHaveLength(3);
        // partner (2) is below k; the next smallest, no source (5 + 1
        // dropped), hides it from the total.
        expect(
          a.suppressed.map((x) => [x.cell.utm_source, x.reason]).sort(),
        ).toEqual([
          ['', 'complementary'],
          ['partner', 'below_k'],
        ]);
      }
      const off = await ask(false, 'day');
      expect(off).toMatchObject({ error: 'not_allowed_by_profile' });
      // No raw query string, no invalid value anywhere.
      const kept = await db.all(
        `SELECT DISTINCT utm_source FROM ${db.prefix}events ORDER BY utm_source`,
      );
      expect(kept.map((r) => r.utm_source)).toEqual(
        expect.arrayContaining([null, 'newsletter', 'partner']),
      );
      expect(kept).toHaveLength(3);
    });

    describe.each(['product', 'internal-betrvg'] as const)(
      'end to end under %s',
      (id: ProfileId) => {
        const profile = profiles[id];
        const query = (db: Db) =>
          createQuery({
            profileId: id,
            profile,
            app: APP,
            store: db.store,
            now: () => 1,
            k: 5,
          });

        it('Z05: from views through day close to ask', async () => {
          const db = await fresh();
          await feed(db, profile, [
            ...users('z05-p', 20, '2026-12-01T09:00:00Z', '/processes'),
            ...users('z05-m', 12, '2026-12-01T10:00:00Z', '/monitors'),
            ...users('z05-s', 8, '2026-12-01T11:00:00Z', '/settings'),
            ...users('z05-a', 3, '2026-12-01T12:00:00Z', '/audit'),
          ]);
          await rollup(db.store, { now: T('2026-12-02T00:05:00Z'), profile });
          await dayClose(db.store, { now: T('2026-12-02T00:05:00Z'), profile });
          const a = await query(db).ask('z05-admin', {
            metrics: ['events', 'visitors'],
            dimensions: ['route'],
            period: { from: '2026-12-01', to: '2026-12-01' },
          });
          if ('error' in a) throw new Error(a.detail);
          expect(a.k).toBe(5);
          if (profile.query.suppressed_rows === 'hide') {
            // spec/scenarios/Z05-k-anonymity.internal-betrvg.yaml: the hidden
            // rows are left out, and nothing lists them (decision 0007).
            expect(a.rows).toEqual([
              { route: '/monitors', events: 12, visitors: 12 },
              { route: '/processes', events: 20, visitors: 20 },
            ]);
            expect(a.suppressed).toEqual([]);
            return;
          }
          expect(a.rows).toEqual(
            expect.arrayContaining([
              { route: '/processes', events: 20, visitors: 20 },
              { route: '/monitors', events: 12, visitors: 12 },
              { route: '/settings', events: null, visitors: null },
              { route: '/audit', events: null, visitors: null },
            ]),
          );
          expect(a.rows).toHaveLength(4);
          expect(a.suppressed).toEqual(
            expect.arrayContaining([
              { cell: { route: '/audit' }, reason: 'below_k' },
              { cell: { route: '/settings' }, reason: 'complementary' },
            ]),
          );
        });

        // spec/scenarios/Z05-kind.<profile>.yaml, run directly (no generic scenario runner yet).
        it('Z05-kind: views and events apart, with the same suppression', async () => {
          const db = await fresh();
          const track = (prefix: string, n: number, at: string): TrackInput[] =>
            Array.from({ length: n }, (_, i) => {
              const num = String(i + 1);
              return {
                kind: 'event',
                name: 'report.exported',
                userId: `${prefix}${num.padStart(2, '0')}`,
                ip: `198.51.100.${num}`,
                userAgent: UA,
                at: T(at),
              };
            });
          await feed(db, profile, [
            ...users('z05k-v', 20, '2026-12-01T09:00:00Z', '/processes'),
            ...track('z05k-e', 12, '2026-12-01T10:00:00Z'),
            ...users('z05k-w', 20, '2026-12-02T09:00:00Z', '/processes'),
            ...track('z05k-f', 3, '2026-12-02T10:00:00Z'),
          ]);
          await rollup(db.store, { now: T('2026-12-03T00:05:00Z'), profile });
          await dayClose(db.store, { now: T('2026-12-03T00:05:00Z'), profile });
          const ask = async (q: Partial<Question>, d: string) => {
            const a = await query(db).ask('z05k-admin', {
              metrics: ['events', 'visitors'],
              period: { from: d, to: d },
              ...q,
            });
            if ('error' in a) throw new Error(a.detail);
            return a;
          };
          const d1 = await ask({ dimensions: ['kind'] }, '2026-12-01');
          expect(d1.rows).toEqual([
            { kind: 'event', events: 12, visitors: 12 },
            { kind: 'view', events: 20, visitors: 20 },
          ]);
          expect(d1.suppressed).toEqual([]);
          const hide = profile.query.suppressed_rows === 'hide';
          const d2 = await ask({ dimensions: ['kind'] }, '2026-12-02');
          expect(d2.rows).toEqual(
            hide
              ? []
              : [
                  { kind: 'event', events: null, visitors: null },
                  { kind: 'view', events: null, visitors: null },
                ],
          );
          expect(d2.suppressed).toEqual(
            hide
              ? []
              : [
                  { cell: { kind: 'event' }, reason: 'below_k' },
                  { cell: { kind: 'view' }, reason: 'complementary' },
                ],
          );
          const f = await ask(
            {
              metrics: ['events'],
              dimensions: ['name'],
              filters: { kind: ['event'] },
            },
            '2026-12-02',
          );
          expect(f.rows).toEqual(
            hide ? [] : [{ name: 'report.exported', events: null }],
          );
          expect(f.suppressed).toEqual(
            hide
              ? []
              : [{ cell: { name: 'report.exported' }, reason: 'below_k' }],
          );
          const both = await query(db).ask('z05k-admin', {
            metrics: ['events'],
            dimensions: ['route'],
            filters: { kind: ['view'] },
            period: { from: '2026-12-01', to: '2026-12-01' },
          });
          expect(both).toMatchObject({ error: 'invalid_question' });
        });

        it('Z06: visitor-days add up the distinct visitors of each day', async () => {
          const db = await fresh();
          // The same six people on two days: their hashes differ per day.
          await feed(db, profile, [
            ...users('z06-u', 6, '2026-12-01T09:00:00Z', '/processes'),
            ...users('z06-u', 6, '2026-12-01T15:00:00Z', '/processes'),
            ...users('z06-u', 6, '2026-12-02T09:00:00Z', '/processes'),
          ]);
          await dayClose(db.store, { now: T('2026-12-03T00:05:00Z'), profile });
          const a = await query(db).ask('z06-admin', {
            metrics: ['events', 'visitor_days'],
            dimensions: ['route'],
            period: { from: '2026-12-01', to: '2026-12-02' },
          });
          if ('error' in a) throw new Error(a.detail);
          expect(a.rows).toEqual([
            { route: '/processes', events: 18, visitor_days: 12 },
          ]);
          const v = await query(db).ask('z06-admin', {
            metrics: ['visitors'],
            dimensions: ['route'],
            period: { from: '2026-12-01', to: '2026-12-02' },
          });
          expect(v).toMatchObject({ error: 'invalid_question' });
        });
      },
    );
  });
});

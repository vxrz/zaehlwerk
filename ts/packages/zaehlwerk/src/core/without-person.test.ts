import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import type { ProfileId } from '../profiles.js';
import type { RequestContext, ZaehlwerkConfig } from './config.js';
import { ZaehlwerkConfigError } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const DAY = { from: '2026-12-01', to: '2026-12-01' };
const JOB = 'monitor.check_ran';
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

const request = (n: number): RequestContext => ({
  headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0' },
  remoteAddress: `198.51.100.${String(n)}`,
  request: { user: `u-${String(n)}` },
});

function make(
  profile: ProfileId,
  k: number,
  db = new DatabaseSync(':memory:'),
  extra: Partial<ZaehlwerkConfig> = {},
) {
  let clock = T('2026-12-01T09:00:00Z');
  const zw = createZaehlwerk({
    profile,
    database: db,
    app: 'ops',
    k,
    jobs: 'manual',
    eventsWithoutPerson: [JOB],
    props: { [JOB]: ['result'] },
    now: () => clock,
    ...extra,
  });
  open.push(zw);
  const at = (iso: string) => {
    clock = T(iso);
  };
  const rows = (sql: string) =>
    db.prepare(sql).all() as Record<string, unknown>[];
  return { zw, at, db, rows };
}

async function ask(zw: Zaehlwerk, question: Record<string, unknown>) {
  const a = await zw.ask('admin', { period: DAY, ...question } as never);
  if ('error' in a) throw new Error(a.detail);
  return a;
}

// Every profile at its default k and at its minimum (#98).
const SETTINGS: [ProfileId, number][] = [
  ['public-site', 1],
  ['product', 1],
  ['product', 5],
  ['internal-betrvg', 5],
];

describe.each(SETTINGS)(
  'events with no person behind them: %s, k = %i',
  (profile, k) => {
    it('records them without a visitor and never reads the request', async () => {
      const identify = vi.fn(() => 'u-1');
      const country = vi.fn(() => 'DE');
      const { zw, rows } = make(profile, k, undefined, {
        ...(profile === 'public-site' ? {} : { identify }),
        ...(profile === 'product' ? { country } : {}),
      });
      await zw.withRequest(request(1), () =>
        zw.track(JOB, { result: 'ok', host: 'db-1' }),
      );
      await zw.track(JOB, { result: 'failed' }, { request: request(2) });
      expect(identify).not.toHaveBeenCalled();
      expect(country).not.toHaveBeenCalled();
      const stored = rows(
        'SELECT name, props, visitor, country FROM zw_events ORDER BY id',
      );
      expect(stored).toEqual([
        { name: JOB, props: '{"result":"ok"}', visitor: null, country: null },
        {
          name: JOB,
          props: '{"result":"failed"}',
          visitor: null,
          country: null,
        },
      ]);
    });

    it('shows their row below k, by name and by name filter', async () => {
      const { zw, at } = make(profile, k);
      for (let i = 0; i < 3; i++) await zw.track(JOB, { result: 'ok' });
      at('2026-12-01T10:00:00Z');
      await zw.track('process.run_started', undefined, { request: request(1) });
      for (let n = 1; n <= 6; n++)
        await zw.track('report.exported', undefined, { request: request(n) });
      await zw.runJobs(T('2026-12-02T00:10:00Z'));

      // Below k, process.run_started is hidden; report.exported, not the
      // row with no person behind it, is hidden with it.
      const byName = await ask(zw, {
        metrics: ['events', 'visitors'],
        dimensions: ['name'],
      });
      const job = { name: JOB, events: 3, visitors: 0 };
      const byKey = (rows: readonly object[]) =>
        rows.map((r) => JSON.stringify(r)).sort();
      expect(byKey(byName.rows)).toEqual(
        byKey(
          k === 1
            ? [
                { name: 'report.exported', events: 6, visitors: 6 },
                job,
                { name: 'process.run_started', events: 1, visitors: 1 },
              ]
            : profile === 'internal-betrvg'
              ? [job]
              : [
                  job,
                  { name: 'process.run_started', events: null, visitors: null },
                  { name: 'report.exported', events: null, visitors: null },
                ],
        ),
      );

      const filtered = await ask(zw, {
        metrics: ['events'],
        dimensions: ['prop.result'],
        filters: { name: [JOB] },
      });
      expect(filtered.rows).toEqual([{ 'prop.result': 'ok', events: 3 }]);
    });

    it('keeps k for a row that mixes them with events of a person', async () => {
      const { zw } = make(profile, k);
      for (let i = 0; i < 3; i++) await zw.track(JOB);
      await zw.track('process.run_started', undefined, { request: request(1) });
      await zw.runJobs(T('2026-12-02T00:10:00Z'));
      const byKind = await ask(zw, {
        metrics: ['events', 'visitors'],
        dimensions: ['kind'],
      });
      expect(byKind.rows).toEqual(
        k === 1
          ? [{ kind: 'event', events: 4, visitors: 1 }]
          : profile === 'internal-betrvg'
            ? []
            : [{ kind: 'event', events: null, visitors: null }],
      );
    });

    it('hides their row too when no other row can protect a hidden one', async () => {
      const { zw } = make(profile, k);
      await zw.track(JOB);
      await zw.track('process.run_started', undefined, { request: request(1) });
      await zw.runJobs(T('2026-12-02T00:10:00Z'));
      const a = await ask(zw, { metrics: ['events'], dimensions: ['name'] });
      expect(a.rows.length).toBe(
        k === 1 ? 2 : profile === 'internal-betrvg' ? 0 : 2,
      );
      if (k > 1 && profile !== 'internal-betrvg')
        expect(a.suppressed).toEqual(
          expect.arrayContaining([
            { cell: { name: JOB }, reason: 'complementary' },
          ]),
        );
    });

    it('keeps k for a declared name on days it was recorded with people', async () => {
      const db = new DatabaseSync(':memory:');
      const before = createZaehlwerk({
        profile,
        database: db,
        app: 'ops',
        k,
        jobs: 'manual',
        now: () => T('2026-12-01T09:00:00Z'),
      });
      open.push(before);
      await before.track(JOB, undefined, { request: request(1) });
      await before.runJobs(T('2026-12-02T00:10:00Z'));
      await before.close();
      open.pop();
      const { zw } = make(profile, k, db);
      const a = await ask(zw, { metrics: ['events'], dimensions: ['name'] });
      expect(a.rows).toEqual(
        k === 1
          ? [{ name: JOB, events: 1 }]
          : profile === 'internal-betrvg'
            ? []
            : [{ name: JOB, events: null }],
      );
    });

    it('lists the names in the compliance description', () => {
      const d = describeConfiguration({
        profile,
        k,
        eventsWithoutPerson: ['webhook.received', JOB],
      });
      expect(d.events.without_person).toEqual([JOB, 'webhook.received']);
      expect(d.events.declared).toEqual([JOB, 'webhook.received']);
      expect(describeConfiguration({ profile, k }).events).not.toHaveProperty(
        'without_person',
      );
    });
  },
);

describe('events with no person behind them: hours', () => {
  it('shows their hour cells and hides another cell to protect one below k', async () => {
    const { zw, at } = make('product', 5);
    await zw.track(JOB);
    await zw.track(JOB);
    at('2026-12-01T09:10:00Z');
    for (let n = 1; n <= 2; n++)
      await zw.track('process.run_started', undefined, { request: request(n) });
    for (let n = 1; n <= 7; n++)
      await zw.track('process.viewed', undefined, { request: request(n) });
    for (let n = 1; n <= 9; n++)
      await zw.track('report.exported', undefined, { request: request(n) });
    at('2026-12-02T00:10:00Z');
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    const a = await ask(zw, {
      metrics: ['events'],
      dimensions: ['name'],
      granularity: 'hour',
    });
    const hour = '2026-12-01T09:00:00Z';
    expect(a.rows).toEqual(
      expect.arrayContaining([
        { bucket: hour, name: JOB, events: 2 },
        { bucket: hour, name: 'process.run_started', events: null },
        { bucket: hour, name: 'process.viewed', events: null },
        { bucket: hour, name: 'report.exported', events: 9 },
      ]),
    );
    expect(a.suppressed).toEqual(
      expect.arrayContaining([
        {
          cell: { bucket: hour, name: 'process.run_started' },
          reason: 'below_k',
        },
        {
          cell: { bucket: hour, name: 'process.viewed' },
          reason: 'complementary',
        },
      ]),
    );
  });
});

describe('eventsWithoutPerson configuration', () => {
  const refused = (value: unknown) => {
    try {
      createZaehlwerk({
        profile: 'product',
        database: new DatabaseSync(':memory:'),
        eventsWithoutPerson: value as string[],
      });
    } catch (e) {
      return e instanceof ZaehlwerkConfigError ? e.setting : e;
    }
    return undefined;
  };

  it('refuses a route, an empty name and a value that is not a list', () => {
    expect(refused(['/processes/:id'])).toBe('eventsWithoutPerson');
    expect(refused([''])).toBe('eventsWithoutPerson');
    expect(refused('monitor.check_ran')).toBe('eventsWithoutPerson');
  });

  it('lists the names in meta as known events', async () => {
    const zw = createZaehlwerk({
      profile: 'product',
      database: new DatabaseSync(':memory:'),
      events: ['report.exported'],
      eventsWithoutPerson: [JOB, 'report.exported'],
      authorize: () => true,
    });
    open.push(zw);
    const res = await zw.handler(
      new Request('http://app.example/zw/api/v1/meta'),
    );
    const meta = (await res.json()) as { events: string[] };
    expect([...meta.events].sort()).toEqual([JOB, 'report.exported']);
  });
});

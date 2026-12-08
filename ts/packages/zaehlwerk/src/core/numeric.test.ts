import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import { renderCompliance } from '../compliance/render.js';
import { buildDayRows } from '../jobs/day-close.js';
import { loadProfiles } from '../profiles.js';
import type { CustomProfile, Profile } from '../profiles.js';
import type { Answer, Refusal } from '../query/types.js';
import type { RequestContext, ZaehlwerkConfig } from './config.js';
import { ZaehlwerkConfigError } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const EV = 'report.exported';
const NUMERIC = { [EV]: { duration_ms: { unit: 'ms', min: 0, max: 60_000 } } };
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0';
const MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148';

const request = (user: string, ua = DESKTOP): RequestContext => ({
  headers: { 'user-agent': ua },
  remoteAddress: '198.51.100.7',
  request: { user },
});

function make(extra: Partial<ZaehlwerkConfig> = {}) {
  const db = new DatabaseSync(':memory:');
  let clock = T('2026-12-01T09:00:00Z');
  const zw = createZaehlwerk({
    profile: 'product',
    database: db,
    app: 'ops',
    k: 3,
    jobs: 'manual',
    props: { [EV]: ['format'] },
    numericProps: NUMERIC,
    identify: (r) => (r as { user: string }).user,
    now: () => clock,
    ...extra,
  });
  open.push(zw);
  const at = (iso: string) => {
    clock = T(iso);
  };
  const rows = (sql: string) =>
    db.prepare(sql).all() as Record<string, unknown>[];
  const run = (sql: string) => db.prepare(sql).run();
  return { zw, at, rows, run };
}

/** `count` people, each tracking one export; `duration` per person or none. */
async function exports(
  zw: Zaehlwerk,
  format: string,
  people: string[],
  duration?: (i: number) => unknown,
  ua = DESKTOP,
) {
  for (const [i, user] of people.entries())
    await zw.track(
      EV,
      duration === undefined
        ? { format }
        : { format, duration_ms: duration(i) },
      { request: request(user, ua) },
    );
}

const users = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefix}-${String(i)}`);

async function ask(
  zw: Zaehlwerk,
  question: Record<string, unknown>,
  period = { from: '2026-12-01', to: '2026-12-01' },
): Promise<Answer> {
  const a = await zw.ask('admin', { period, ...question } as never);
  if ('error' in a) throw new Error(a.detail);
  return a;
}

describe('numeric props: configuration', () => {
  const config = (extra: Partial<ZaehlwerkConfig>): ZaehlwerkConfig => ({
    profile: 'product',
    database: new DatabaseSync(':memory:'),
    jobs: 'manual',
    numericProps: NUMERIC,
    ...extra,
  });
  const refused = (extra: Partial<ZaehlwerkConfig>, setting: string) => {
    let error: unknown;
    try {
      open.push(createZaehlwerk(config(extra)));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ZaehlwerkConfigError);
    expect((error as ZaehlwerkConfigError).setting).toBe(setting);
  };

  it('is refused where the profile does not allow it', () => {
    refused({ profile: 'internal-betrvg' }, 'numericProps');
  });

  it('a custom profile may allow it, and one that leaves it out does not', () => {
    open.push(
      createZaehlwerk(
        config({
          profile: {
            id: 'works-tools',
            for: 'Tools under a works agreement',
            extends: 'internal-betrvg',
            numeric_props: { allowed: true },
          },
        }),
      ),
    );
    // A profile without extends written before numeric_props existed.
    const product: Partial<Profile> = { ...loadProfiles().product };
    delete product.numeric_props;
    refused(
      { profile: { id: 'own', ...product, for: 'Own rules' } as CustomProfile },
      'numericProps',
    );
  });

  it.each([
    [{ [EV]: { d: { unit: 'ms', min: 5, max: 5 } } }, `numericProps.${EV}.d`],
    [{ [EV]: { d: { unit: 'ms', min: 0.5, max: 5 } } }, `numericProps.${EV}.d`],
    [{ [EV]: { d: { unit: 'ms', min: 0, max: 2e9 } } }, `numericProps.${EV}.d`],
    [
      { [EV]: { d: { unit: 'Milli Sekunden', min: 0, max: 5 } } },
      `numericProps.${EV}.d`,
    ],
    [
      { [EV]: { d: { unit: 'ms', min: 0, max: 5, step: 1 } } },
      `numericProps.${EV}.d`,
    ],
    [{ [EV]: {} }, `numericProps.${EV}`],
    [{ '/reports': { d: { unit: 'ms', min: 0, max: 5 } } }, 'numericProps'],
    [
      { [EV]: { format: { unit: 'ms', min: 0, max: 5 } } },
      `numericProps.${EV}.format`,
    ],
    [
      {
        [EV]: { d: { unit: 'ms', min: 0, max: 5 } },
        'report.printed': { d: { unit: 's', min: 0, max: 5 } },
      },
      'numericProps.report.printed.d',
    ],
  ])('refuses %j', (numericProps, setting) => {
    refused({ numericProps, props: { [EV]: ['format'] } }, setting);
  });
});

describe('numeric props: ingestion and day close', () => {
  it('keeps integers clamped to the bounds in nums, never in props', async () => {
    const { zw, rows } = make();
    const values: unknown[] = [1200, -5, 99_999, 12.5, '300', null];
    for (const [i, v] of values.entries())
      await zw.track(
        EV,
        { format: 'csv', duration_ms: v },
        {
          request: request(`u-${String(i)}`),
        },
      );
    expect(
      rows('SELECT props, nums FROM zw_events ORDER BY id').map((r) => [
        r.props,
        r.nums,
      ]),
    ).toEqual([
      ['{"format":"csv"}', '{"duration_ms":1200}'],
      ['{"format":"csv"}', '{"duration_ms":0}'],
      ['{"format":"csv"}', '{"duration_ms":60000}'],
      ['{"format":"csv"}', null],
      ['{"format":"csv"}', null],
      ['{"format":"csv"}', null],
    ]);
  });

  it('writes sum, events and distinct visitors per day-cell and key', async () => {
    const { zw, rows } = make();
    await exports(zw, 'csv', ['a', 'a', 'b'], (i) => 100 * (i + 1));
    await exports(zw, 'pdf', ['c']);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    expect(
      rows(
        "SELECT grouping, props, num_key, total, events, visitors, top, abs_total FROM zw_rollup_day_num WHERE grouping IN ('', 'prop.format') ORDER BY grouping, props",
      ),
    ).toEqual([
      {
        grouping: '',
        props: '',
        num_key: 'duration_ms',
        total: 600,
        events: 3,
        visitors: 2,
        top: 300,
        abs_total: 600,
      },
      {
        grouping: 'prop.format',
        props: '{"format":"csv"}',
        num_key: 'duration_ms',
        total: 600,
        events: 3,
        visitors: 2,
        top: 300,
        abs_total: 600,
      },
    ]);
    // The hourly rollup never sees a value.
    expect(
      rows('SELECT DISTINCT props FROM zw_rollup_hour ORDER BY props'),
    ).toEqual([{ props: '{"format":"csv"}' }, { props: '{"format":"pdf"}' }]);
  });

  it('retention deletes the numeric rows with the daily rollups', async () => {
    const { zw, rows } = make({ retention: { rollupDayMonths: 1 } });
    await exports(zw, 'csv', users('r', 3), () => 10);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    expect(rows('SELECT COUNT(*) AS n FROM zw_rollup_day_num')[0]?.n).not.toBe(
      0,
    );
    await zw.runJobs(T('2027-02-15T00:10:00Z'));
    expect(rows('SELECT COUNT(*) AS n FROM zw_rollup_day_num')).toEqual([
      { n: 0 },
    ]);
    expect(rows('SELECT COUNT(*) AS n FROM zw_rollup_day')).toEqual([{ n: 0 }]);
  });
});

describe('numeric props: answers', () => {
  /** csv: 4 people with values; pdf: 4 people, 1 with a value; xlsx: 5 with; html: 3 without. */
  async function day1(zw: Zaehlwerk) {
    await exports(zw, 'csv', users('c', 4), () => 100);
    await exports(zw, 'pdf', users('p', 1), () => 500);
    await exports(zw, 'pdf', users('q', 3));
    await exports(zw, 'xlsx', users('x', 5), () => 50);
    await exports(zw, 'html', users('h', 3));
  }

  it('hides a value below k on its own, and one more in its line', async () => {
    const { zw } = make();
    await day1(zw);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    const metrics = [
      'events',
      'visitors',
      'sum:duration_ms',
      'avg:duration_ms',
    ];
    const a = await ask(zw, { metrics, dimensions: ['prop.format'] });
    expect(a.rows).toEqual([
      {
        'prop.format': 'csv',
        events: 4,
        visitors: 4,
        'sum:duration_ms': null,
        'avg:duration_ms': null,
      },
      {
        'prop.format': 'html',
        events: 3,
        visitors: 3,
        'sum:duration_ms': 0,
        'avg:duration_ms': null,
      },
      {
        'prop.format': 'pdf',
        events: 4,
        visitors: 4,
        'sum:duration_ms': null,
        'avg:duration_ms': null,
      },
      {
        'prop.format': 'xlsx',
        events: 5,
        visitors: 5,
        'sum:duration_ms': 250,
        'avg:duration_ms': 50,
      },
    ]);
    expect(a.suppressed).toEqual([]);
    expect(a.values_suppressed).toEqual([
      {
        cell: { 'prop.format': 'csv' },
        metric: 'sum:duration_ms',
        reason: 'complementary',
      },
      {
        cell: { 'prop.format': 'csv' },
        metric: 'avg:duration_ms',
        reason: 'complementary',
      },
      {
        cell: { 'prop.format': 'pdf' },
        metric: 'sum:duration_ms',
        reason: 'below_k',
      },
      {
        cell: { 'prop.format': 'pdf' },
        metric: 'avg:duration_ms',
        reason: 'below_k',
      },
    ]);
    expect(a.values_partial).toEqual([]);
    // The counts are what the same question without the values answers.
    const plain = await ask(zw, {
      metrics: ['events', 'visitors'],
      dimensions: ['prop.format'],
    });
    expect(plain.rows).toEqual(
      a.rows.map((r) => {
        const counts = { ...r };
        delete counts['sum:duration_ms'];
        delete counts['avg:duration_ms'];
        return counts;
      }),
    );
    expect(plain).not.toHaveProperty('values_suppressed');
    // The total has 10 people behind its value.
    const total = await ask(zw, {
      metrics: ['sum:duration_ms', 'avg:duration_ms'],
    });
    expect(total.rows).toEqual([
      { 'sum:duration_ms': 1150, 'avg:duration_ms': 115 },
    ]);
  });

  it('adds up the shown days and marks a value that leaves days out', async () => {
    const { zw, at } = make();
    await day1(zw);
    at('2026-12-02T09:00:00Z');
    await exports(zw, 'xlsx', users('x', 1), () => 70);
    await exports(zw, 'xlsx', users('y', 3));
    await exports(zw, 'csv', users('c', 3), () => 20);
    await zw.runJobs(T('2026-12-03T00:10:00Z'));
    const a = await ask(
      zw,
      { metrics: ['events', 'sum:duration_ms'], dimensions: ['prop.format'] },
      { from: '2026-12-01', to: '2026-12-02' },
    );
    const xlsx = a.rows.find((r) => r['prop.format'] === 'xlsx');
    // Day 2's xlsx value has one person behind it and is left out.
    expect(xlsx).toEqual({
      'prop.format': 'xlsx',
      events: 9,
      'sum:duration_ms': 250,
    });
    expect(a.values_partial).toContainEqual({
      cell: { 'prop.format': 'xlsx' },
      metric: 'sum:duration_ms',
    });
  });

  it('with hide, lists nothing and gives null for none', async () => {
    const { zw } = make({
      profile: {
        id: 'quiet',
        for: 'Rows below k left out',
        extends: 'product',
        query: { suppressed_rows: 'hide' },
      },
    });
    await day1(zw);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    const a = await ask(zw, {
      metrics: ['events', 'sum:duration_ms'],
      dimensions: ['prop.format'],
    });
    expect(a.rows).toEqual([
      { 'prop.format': 'csv', events: 4, 'sum:duration_ms': null },
      { 'prop.format': 'html', events: 3, 'sum:duration_ms': null },
      { 'prop.format': 'pdf', events: 4, 'sum:duration_ms': null },
      { 'prop.format': 'xlsx', events: 5, 'sum:duration_ms': 250 },
    ]);
    expect(a.values_suppressed).toEqual([]);
    expect(a.values_partial).toEqual([]);
  });

  it('refuses hour buckets, undeclared keys and profiles that do not allow them', async () => {
    const { zw } = make();
    const refusal = async (q: Record<string, unknown>) =>
      (await zw.ask('admin', {
        period: { from: '2026-12-01', to: '2026-12-01' },
        ...q,
      } as never)) as Refusal;
    expect(
      (await refusal({ metrics: ['sum:duration_ms'], granularity: 'hour' }))
        .error,
    ).toBe('invalid_question');
    expect((await refusal({ metrics: ['avg:format'] })).error).toBe(
      'not_allowed_by_profile',
    );
    expect((await refusal({ metrics: ['max:duration_ms'] })).error).toBe(
      'invalid_question',
    );
  });

  it('lists the metrics and keys in meta and in the compliance documents', async () => {
    const { zw } = make({ authorize: () => true });
    const res = await zw.handler(
      new Request('http://app.example/zw/api/v1/meta'),
    );
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta.metrics).toEqual([
      'events',
      'visitors',
      'visitor_days',
      'sum:duration_ms',
      'avg:duration_ms',
    ]);
    expect(meta.numeric).toEqual({
      duration_ms: { unit: 'ms', min: 0, max: 60_000 },
    });
    const plain = make({ numericProps: undefined, authorize: () => true }).zw;
    const none = (await (
      await plain.handler(new Request('http://app.example/zw/api/v1/meta'))
    ).json()) as Record<string, unknown>;
    expect(none).not.toHaveProperty('numeric');
    expect(none.metrics).toEqual(['events', 'visitors', 'visitor_days']);

    const d = describeConfiguration({
      profile: 'product',
      numericProps: NUMERIC,
    });
    expect(d.events.numeric).toEqual(NUMERIC);
    expect(d.events.declared).toContain(EV);
    expect(
      describeConfiguration({ profile: 'product' }).events,
    ).not.toHaveProperty('numeric');
    expect(renderCompliance(d, { locale: 'en' })).toContain(
      'numeric values `duration_ms` (ms, 0 to 60000), each cut to its bounds',
    );
    expect(renderCompliance(d, { locale: 'de' })).toContain(
      'Zahlenwerte (`duration_ms`) werden nur als Summen und Durchschnitte angezeigt',
    );
  });
});

describe('numeric props: the share rule and the limits', () => {
  const metrics = ['events', 'visitors', 'sum:duration_ms', 'avg:duration_ms'];
  const DELTA = { [EV]: { delta: { unit: 'rows', min: -1000, max: 1000 } } };

  it('hides a value one visitor makes up more than half of, and one more', async () => {
    const { zw } = make();
    // csv: 3 people with 100 each, and one with 6 exports at the bound.
    await exports(zw, 'csv', users('c', 3), () => 100);
    await exports(zw, 'csv', Array<string>(6).fill('big'), () => 60_000);
    await exports(zw, 'xlsx', users('x', 3), () => 50);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    const a = await ask(zw, { metrics, dimensions: ['prop.format'] });
    expect(a.rows).toEqual([
      {
        'prop.format': 'csv',
        events: 9,
        visitors: 4,
        'sum:duration_ms': null,
        'avg:duration_ms': null,
      },
      {
        'prop.format': 'xlsx',
        events: 3,
        visitors: 3,
        'sum:duration_ms': null,
        'avg:duration_ms': null,
      },
    ]);
    // The counts are as without the values.
    expect(a.suppressed).toEqual([]);
    expect(a.values_suppressed).toEqual([
      {
        cell: { 'prop.format': 'csv' },
        metric: 'sum:duration_ms',
        reason: 'dominated',
      },
      {
        cell: { 'prop.format': 'csv' },
        metric: 'avg:duration_ms',
        reason: 'dominated',
      },
      {
        cell: { 'prop.format': 'xlsx' },
        metric: 'sum:duration_ms',
        reason: 'complementary',
      },
      {
        cell: { 'prop.format': 'xlsx' },
        metric: 'avg:duration_ms',
        reason: 'complementary',
      },
    ]);
  });

  it('weighs negative values by their size, per visitor', async () => {
    const { zw, rows } = make({ numericProps: DELTA });
    const send = (user: string, delta: number) =>
      zw.track(EV, { format: 'csv', delta }, { request: request(user) });
    // a +1000, b -900, c +10: the sum is 110, but a makes up 1000 of 1910.
    await send('a', 1000);
    await send('b', -900);
    await send('c', 10);
    // d +600 and -600 on the same day nets 0: d makes up nothing.
    await send('d', 600);
    await send('d', -600);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    expect(
      rows(
        "SELECT total, events, visitors, top, abs_total FROM zw_rollup_day_num WHERE grouping = 'prop.format'",
      ),
    ).toEqual([
      { total: 110, events: 5, visitors: 4, top: 1000, abs_total: 1910 },
    ]);
    const a = await ask(zw, {
      metrics: ['sum:delta'],
      dimensions: ['prop.format'],
    });
    expect(a.rows).toEqual([{ 'prop.format': 'csv', 'sum:delta': null }]);
    expect(a.values_suppressed).toEqual([
      {
        cell: { 'prop.format': 'csv' },
        metric: 'sum:delta',
        reason: 'dominated',
      },
    ]);

    // +500, -500, +400, -400: no one over half of 1800; the sum is 0.
    const other = make({ numericProps: DELTA });
    for (const [user, delta] of [
      ['e', 500],
      ['f', -500],
      ['g', 400],
      ['h', -400],
    ] as const)
      await other.zw.track(
        EV,
        { format: 'csv', delta },
        { request: request(user) },
      );
    await other.zw.runJobs(T('2026-12-02T00:10:00Z'));
    const b = await ask(other.zw, {
      metrics: ['sum:delta', 'avg:delta'],
      dimensions: ['prop.format'],
    });
    expect(b.rows).toEqual([
      { 'prop.format': 'csv', 'sum:delta': 0, 'avg:delta': 0 },
    ]);
    expect(b.values_suppressed).toEqual([]);
  });

  it('takes the share from the profile; a custom profile may only lower it', async () => {
    const lowered = (pct: number): CustomProfile => ({
      id: 'strict',
      for: 'Stricter numbers',
      extends: 'product',
      numeric_props: { max_share_pct: pct },
    });
    // csv: 3 people with 100, one with 200: 40 % of 500.
    const day = async (zw: Zaehlwerk) => {
      await exports(zw, 'csv', users('c', 3), () => 100);
      await exports(zw, 'csv', ['d'], () => 200);
      await zw.runJobs(T('2026-12-02T00:10:00Z'));
      return (await ask(zw, { metrics: ['sum:duration_ms'] })).rows;
    };
    expect(await day(make().zw)).toEqual([{ 'sum:duration_ms': 500 }]);
    expect(await day(make({ profile: lowered(30) }).zw)).toEqual([
      { 'sum:duration_ms': null },
    ]);
    for (const pct of [60, 0, 100]) {
      let error: unknown;
      try {
        make({ profile: lowered(pct) });
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(ZaehlwerkConfigError);
      expect((error as ZaehlwerkConfigError).setting).toBe(
        'profile.numeric_props.max_share_pct',
      );
    }
  });

  it('keeps no sum above 2^53 - 1 at day close', () => {
    const group = (visitor: string, events: number) => ({
      app: 'ops',
      kind: 'event',
      name: EV,
      props: '',
      referrer_host: '',
      country: '',
      device: 'desktop',
      visitor,
      nums: '{"duration_ms":1000000000}',
      events,
    });
    const at = (rows: ReturnType<typeof buildDayRows>) =>
      rows.find((r) => r.grouping === '')?.nums?.duration_ms;
    // 9_007_199 events at 1e9 stay below 2^53 - 1; one more does not.
    expect(
      at(buildDayRows([group('a', 9_007_199)], [], new Set(), true)),
    ).toEqual({
      total: 9_007_199_000_000_000,
      events: 9_007_199,
      visitors: 1,
      top: 9_007_199_000_000_000,
      absTotal: 9_007_199_000_000_000,
    });
    expect(
      at(
        buildDayRows(
          [group('a', 9_007_199), group('b', 1)],
          [],
          new Set(),
          true,
        ),
      ),
    ).toEqual({
      total: null,
      events: 9_007_200,
      visitors: 2,
      top: null,
      absTotal: null,
    });
  });

  it('hides a sum above 2^53 - 1, of one day or over several', async () => {
    const { zw, at, run } = make();
    await exports(zw, 'csv', users('c', 3), () => 100);
    at('2026-12-02T09:00:00Z');
    await exports(zw, 'csv', users('c', 3), () => 100);
    await zw.runJobs(T('2026-12-03T00:10:00Z'));
    // Each day's sum just fits; together they do not.
    run(
      'UPDATE zw_rollup_day_num SET total = 5000000000000000, top = 1000000000000000, abs_total = 5000000000000000',
    );
    const q = { metrics: ['sum:duration_ms', 'avg:duration_ms'] };
    const one = await ask(zw, q);
    expect(one.rows).toEqual([
      {
        'sum:duration_ms': 5_000_000_000_000_000,
        'avg:duration_ms': 5_000_000_000_000_000 / 3,
      },
    ]);
    const both = await ask(zw, q, { from: '2026-12-01', to: '2026-12-02' });
    expect(both.rows).toEqual([
      { 'sum:duration_ms': null, 'avg:duration_ms': null },
    ]);
    expect(both.values_suppressed).toEqual([
      { cell: {}, metric: 'sum:duration_ms', reason: 'too_large' },
      { cell: {}, metric: 'avg:duration_ms', reason: 'too_large' },
    ]);
    // A day whose sum day close could not keep exactly.
    run(
      "UPDATE zw_rollup_day_num SET total = NULL, top = NULL, abs_total = NULL WHERE day = '2026-12-02'",
    );
    const day2 = await ask(zw, q, { from: '2026-12-02', to: '2026-12-02' });
    expect(day2.values_suppressed).toEqual([
      { cell: {}, metric: 'sum:duration_ms', reason: 'too_large' },
      { cell: {}, metric: 'avg:duration_ms', reason: 'too_large' },
    ]);
  });

  it('day close rewrites a day without keys left over from an earlier run', async () => {
    const { zw, rows, run } = make();
    await zw.ready;
    for (const day of ['2026-11-30', '2026-12-01'])
      run(
        `INSERT INTO zw_rollup_day_num (day, app, grouping, num_key, total, events, visitors, top, abs_total) VALUES ('${day}', 'ops', '', 'stale', 1, 1, 1, 1, 1)`,
      );
    await exports(zw, 'csv', users('c', 3), () => 100);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    expect(
      rows(
        "SELECT day FROM zw_rollup_day_num WHERE num_key = 'stale' ORDER BY day",
      ),
    ).toEqual([{ day: '2026-11-30' }]);
  });
});

/** A small deterministic generator, so a failure can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('numeric props: brute force over random days', () => {
  const FORMATS = ['csv', 'pdf', 'xlsx', 'html'];
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i', async (seed) => {
    const r = rng(seed);
    const { zw } = make();
    // Ground truth: per (format, device), each sender's total.
    const truth = new Map<string, Map<string, number>>();
    const n = 30 + Math.floor(r() * 50);
    for (let i = 0; i < n; i++) {
      const format = FORMATS[Math.floor(r() * FORMATS.length)] as string;
      const mobile = r() < 0.4;
      const user = `s${String(seed)}-${String(i)}`;
      const sends = r() < 0.6;
      // Some people send often and at the bound, to test the share rule.
      const big = r() < 0.1;
      const times = big ? 1 + Math.floor(r() * 4) : 1;
      const v = big ? 60_000 : Math.floor(r() * 1000);
      await exports(
        zw,
        format,
        Array.from({ length: times }, () => user),
        sends ? () => v : undefined,
        mobile ? MOBILE : DESKTOP,
      );
      if (sends) {
        const key = `${format}\u0000${mobile ? 'mobile' : 'desktop'}`;
        const senders = truth.get(key) ?? new Map<string, number>();
        senders.set(user, (senders.get(user) ?? 0) + v * times);
        truth.set(key, senders);
      }
    }
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    const a = await ask(zw, {
      metrics: ['visitors', 'sum:duration_ms'],
      dimensions: ['prop.format', 'device'],
    });
    const value = new Map<string, number | null>();
    for (const row of a.rows) {
      const key = `${String(row['prop.format'])}\u0000${String(row.device)}`;
      const v = row['sum:duration_ms'] as number | null;
      value.set(key, v);
      const senders = [...(truth.get(key)?.values() ?? [])];
      if (v !== null && senders.length > 0) {
        // A shown value is exact, has at least k people behind it and no
        // one over the profile's share (50 %).
        const sum = senders.reduce((x, y) => x + y, 0);
        expect(v).toBe(sum);
        expect(senders.length).toBeGreaterThanOrEqual(3);
        expect(Math.max(...senders) * 100).toBeLessThanOrEqual(50 * sum);
      }
      if (!truth.has(key) && row.visitors !== null) expect(v).toBe(0);
    }
    // In every line of two or more cells holding the key (a line of one
    // tells nothing within the breakdown), never exactly one hidden.
    const held = [...truth.keys()];
    const lines = [
      held,
      ...FORMATS.map((f) => held.filter((k) => k.startsWith(`${f}\u0000`))),
      ...['mobile', 'desktop'].map((d) =>
        held.filter((k) => k.endsWith(`\u0000${d}`)),
      ),
    ];
    for (const line of lines.filter((l) => l.length > 1)) {
      const hidden = line.filter((k) => value.get(k) === null);
      expect(hidden.length).not.toBe(1);
    }
  });
});

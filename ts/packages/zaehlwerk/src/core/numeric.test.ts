import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import { renderCompliance } from '../compliance/render.js';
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
  return { zw, at, rows };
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
        "SELECT grouping, props, num_key, total, events, visitors FROM zw_rollup_day_num WHERE grouping IN ('', 'prop.format') ORDER BY grouping, props",
      ),
    ).toEqual([
      {
        grouping: '',
        props: '',
        num_key: 'duration_ms',
        total: 600,
        events: 3,
        visitors: 2,
      },
      {
        grouping: 'prop.format',
        props: '{"format":"csv"}',
        num_key: 'duration_ms',
        total: 600,
        events: 3,
        visitors: 2,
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
    // Ground truth: per (format, device), the people who sent a value.
    const truth = new Map<string, Set<string>>();
    const n = 30 + Math.floor(r() * 50);
    for (let i = 0; i < n; i++) {
      const format = FORMATS[Math.floor(r() * FORMATS.length)] as string;
      const mobile = r() < 0.4;
      const user = `s${String(seed)}-${String(i)}`;
      const sends = r() < 0.6;
      await exports(
        zw,
        format,
        [user],
        sends ? () => Math.floor(r() * 1000) : undefined,
        mobile ? MOBILE : DESKTOP,
      );
      if (sends) {
        const key = `${format}\u0000${mobile ? 'mobile' : 'desktop'}`;
        truth.set(key, (truth.get(key) ?? new Set()).add(user));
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
      // A shown value has at least k people behind it.
      if (v !== null && truth.has(key))
        expect(truth.get(key)?.size ?? 0).toBeGreaterThanOrEqual(3);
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

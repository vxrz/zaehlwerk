import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import type { RequestContext, ZaehlwerkConfig } from './config.js';
import { ZaehlwerkConfigError } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const DAY = { from: '2026-12-01', to: '2026-12-01' };
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

const request = (n: number): RequestContext => ({
  headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0' },
  remoteAddress: `198.51.100.${String(n)}`,
  request: { user: `u-${String(n)}` },
});

const GOALS = {
  opened: { event: 'report.opened' },
  exported: { event: 'report.exported' },
  shared: { event: 'report.shared' },
};
const EVENTS = ['e', 'report.opened', 'report.exported', 'report.shared'];

function make(
  extra: Partial<ZaehlwerkConfig> = {},
  db = new DatabaseSync(':memory:'),
) {
  const zw = createZaehlwerk({
    profile: 'product',
    database: db,
    app: 'ops',
    jobs: 'manual',
    identify: (req) => (req as { user: string }).user,
    authorize: () => true,
    events: EVENTS,
    goals: GOALS,
    funnels: { reports: ['opened', 'exported'] },
    now: () => T('2026-12-01T09:00:00Z'),
    ...extra,
  });
  open.push(zw);
  return { zw, db };
}

/** People 1..n do `name` on 2026-12-01. */
async function each(zw: Zaehlwerk, name: string, n: number) {
  for (let i = 1; i <= n; i++)
    await zw.track(name, undefined, { request: request(i) });
}

function refused(config: Partial<ZaehlwerkConfig>): string {
  try {
    describeConfiguration({ profile: 'product', events: EVENTS, ...config });
  } catch (e) {
    if (e instanceof ZaehlwerkConfigError) return e.setting;
    throw e;
  }
  return 'started';
}

describe('goals and funnels: configuration', () => {
  it('refuses goals and funnels it cannot count, naming the setting', () => {
    expect(refused({ goals: { Bad: { event: 'e' } } })).toBe('goals.Bad');
    expect(
      refused({ goals: { g: { event: 'e', route: '/x' } as never } }),
    ).toBe('goals.g');
    expect(refused({ goals: { g: { route: 'x' } } })).toBe('goals.g.route');
    expect(refused({ goals: { g: { event: '/x' } } })).toBe('goals.g.event');
    expect(
      refused({ goals: { g: { event: 'e', prop: { plan: 'pro' } } } }),
    ).toBe('goals.g.prop');
    expect(
      refused({
        props: { e: ['plan', 'seats'] },
        goals: { g: { event: 'e', prop: { plan: 'pro', seats: '3' } } },
      }),
    ).toBe('goals.g.prop');
    expect(refused({ goals: GOALS, funnels: { f: ['opened'] } })).toBe(
      'funnels.f',
    );
    expect(
      refused({ goals: GOALS, funnels: { f: ['opened', 'opened'] } }),
    ).toBe('funnels.f');
    expect(refused({ goals: GOALS, funnels: { f: ['opened', 'nope'] } })).toBe(
      'funnels.f',
    );
    expect(
      refused({
        goals: GOALS,
        eventsWithoutPerson: ['report.shared'],
        funnels: { f: ['opened', 'shared'] },
      }),
    ).toBe('funnels.f');
  });

  it('refuses a goal on an event it does not know', () => {
    const goals = { g: { event: 'report.typo' } };
    expect(refused({ goals })).toBe('goals.g.event');
    expect(refused({ goals, events: ['report.typo'] })).toBe('started');
    expect(refused({ goals, events: [], props: { 'report.typo': [] } })).toBe(
      'started',
    );
    expect(
      refused({ goals, events: [], eventsWithoutPerson: ['report.typo'] }),
    ).toBe('started');
    try {
      describeConfiguration({ profile: 'product', goals });
    } catch (e) {
      expect(String(e)).toContain('report.typo is not a known event');
    }
  });

  it('caps goals at 50 and funnels at 20', () => {
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `g${String(i)}`);
    const goalsOf = (n: number) =>
      Object.fromEntries(ids(n).map((id) => [id, { route: `/${id}` }]));
    expect(refused({ goals: goalsOf(50) })).toBe('started');
    expect(refused({ goals: goalsOf(51) })).toBe('goals');
    const funnelsOf = (n: number) =>
      Object.fromEntries(
        ids(n).map((id) => [`f${id}`, ['g0', id === 'g0' ? 'g1' : id]]),
      );
    expect(refused({ goals: goalsOf(20), funnels: funnelsOf(20) })).toBe(
      'started',
    );
    expect(refused({ goals: goalsOf(21), funnels: funnelsOf(21) })).toBe(
      'funnels',
    );
  });

  it('refuses funnels where no visitor hash links the steps', () => {
    const goals = GOALS;
    const funnels = { f: ['opened', 'exported'] };
    const profile = (identity: string[]) => ({
      id: 'hashless',
      for: 'Apps without a visitor hash',
      extends: 'product' as const,
      visitor: { identity },
    });
    // A user id counts only when the host passes identify.
    expect(
      refused({ profile: profile(['user_id']) as never, goals, funnels }),
    ).toBe('funnels');
    expect(
      refused({
        profile: profile(['user_id']) as never,
        identify: () => 'u',
        goals,
        funnels,
      }),
    ).toBe('started');
    // Goals alone need no hash.
    expect(refused({ profile: profile(['user_id']) as never, goals })).toBe(
      'started',
    );
  });

  it('needs the profile to allow funnels and k of at least its min_k', () => {
    const funnels = { f: ['opened', 'exported'] };
    expect(refused({ goals: GOALS, funnels, k: 4 })).toBe('funnels');
    expect(refused({ goals: GOALS, funnels, k: 5 })).toBe('started');
    expect(
      refused({
        profile: {
          id: 'no-funnels',
          for: 'Apps without funnels',
          extends: 'product',
          funnels: { allowed: false },
        },
        goals: GOALS,
        funnels,
      }),
    ).toBe('funnels');
    // internal-betrvg refuses them; a custom profile on it may allow them.
    expect(refused({ profile: 'internal-betrvg', goals: GOALS, funnels })).toBe(
      'funnels',
    );
    expect(refused({ profile: 'internal-betrvg', goals: GOALS })).toBe(
      'started',
    );
    expect(
      refused({
        profile: {
          id: 'works-agreement',
          for: 'Internal tools whose works agreement covers funnels',
          extends: 'internal-betrvg',
          funnels: { allowed: true },
        },
        goals: GOALS,
        funnels,
      }),
    ).toBe('started');
    // Goals alone need no permission: they are named filter questions.
    expect(refused({ goals: GOALS, k: 1 })).toBe('started');
  });

  it('refuses a profile whose funnels.min_k is below 2', () => {
    expect(
      refused({
        profile: {
          id: 'loose',
          for: 'Apps with funnels at any k',
          extends: 'product',
          funnels: { min_k: 1 },
        },
      }),
    ).toBe('profile.funnels.min_k');
  });

  it('describes them only when they are configured', () => {
    const plain = describeConfiguration({ profile: 'product' });
    expect(plain).not.toHaveProperty('goals');
    expect(plain).not.toHaveProperty('funnels');
    const d = describeConfiguration({
      profile: 'product',
      events: EVENTS,
      goals: GOALS,
      funnels: { reports: ['opened', 'exported'] },
    });
    expect(d.goals).toEqual({
      exported: { event: 'report.exported' },
      opened: { event: 'report.opened' },
      shared: { event: 'report.shared' },
    });
    expect(d.funnels).toEqual({
      steps: { reports: ['opened', 'exported'] },
      linked: 'same_utc_day',
      time_order: 'not_checked',
      min_k: 5,
    });
    expect(d.fingerprint).not.toBe(plain.fingerprint);
  });
});

describe('goals and funnels: regions of three or more numbers', () => {
  it('hides a step rather than let a reader derive "a only" below k', async () => {
    // Decision 0020: a - (a and b) - (a and c) + (a, b and c) is a block
    // of four shown numbers. Here it is 2, so the last of them is hidden.
    const { zw } = make({
      events: ['a', 'b', 'c', 'x'],
      goals: { a: { event: 'a' }, b: { event: 'b' }, c: { event: 'c' } },
      funnels: { abc: ['a', 'b', 'c'], ac: ['a', 'c'] },
    });
    // 10 people do a, b and c; 5 a and b; 5 a and c; 2 only a; and 40
    // others something else, so the day total tells nothing more.
    const groups: [number, string[]][] = [
      [10, ['a', 'b', 'c']],
      [5, ['a', 'b']],
      [5, ['a', 'c']],
      [2, ['a']],
      [20, ['b', 'c', 'x']],
      [20, ['x']],
    ];
    let person = 0;
    for (const [n, names] of groups)
      for (let i = 0; i < n; i++) {
        person++;
        for (const name of names)
          await zw.track(name, undefined, { request: request(person) });
      }
    await zw.runJobs(T('2026-12-02T00:10:00Z'));

    const step = async (funnel: string) =>
      (await zw.ask('admin', {
        funnel,
        metrics: ['visitors'],
        period: DAY,
      })) as unknown as {
        rows: { step: string; visitors: number | null }[];
        suppressed: { cell: { step: string }; reason: string }[];
      };
    const abc = await step('abc');
    expect(abc.rows.map((r) => r.visitors)).toEqual([22, 15, null]);
    expect(abc.suppressed).toEqual([
      { cell: { step: 'c' }, reason: 'complementary' },
    ]);
    expect((await step('ac')).rows.map((r) => r.visitors)).toEqual([22, 15]);
  });
});

describe('goals and funnels: a long period', () => {
  it('answers a year and lets other work run between its days', async () => {
    // Decision 0020: the rules run per question and day, so a long period
    // yields to the event loop between days instead of blocking it.
    let clock = T('2026-01-05T09:00:00Z');
    const { zw } = make({ now: () => clock });
    const days = ['2026-01-05', '2026-03-10', '2026-06-15', '2026-09-20'];
    for (const day of days) {
      clock = T(`${day}T09:00:00Z`);
      await each(zw, 'report.opened', 12);
      await each(zw, 'report.exported', 6);
      await zw.runJobs(T(`${day}T00:10:00Z`) + 86_400_000);
    }
    let turns = 0;
    let done = false;
    const turn = () => {
      turns++;
      if (!done) setImmediate(turn);
    };
    setImmediate(turn);
    const answer = await zw.ask('admin', {
      funnel: 'reports',
      metrics: ['visitor_days', 'conversion'],
      period: { from: '2025-12-31', to: '2026-12-31' },
    });
    done = true;
    expect(answer).toMatchObject({
      rows: [
        { step: 'opened', visitor_days: 48, conversion: 1 },
        { step: 'exported', visitor_days: 24, conversion: 0.5 },
      ],
      suppressed: [],
    });
    expect(turns).toBeGreaterThanOrEqual(days.length);
  });
});

describe('goals and funnels: answers', () => {
  it('answers a funnel through ask and the HTTP API, and logs the question', async () => {
    const { zw, db } = make();
    await each(zw, 'report.opened', 12);
    await each(zw, 'report.exported', 6);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));

    const answer = await zw.ask('admin', {
      funnel: 'reports',
      metrics: ['visitors', 'conversion'],
      period: DAY,
    });
    expect(answer).toMatchObject({
      rows: [
        { step: 'opened', visitors: 12, conversion: 1 },
        { step: 'exported', visitors: 6, conversion: 0.5 },
      ],
      suppressed: [],
    });

    const res = await zw.handler(
      new Request(
        'http://app.example/zw/api/v1/stats?funnel=reports&metrics=visitors,conversion&period=2026-12-01..2026-12-01',
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(answer);

    const logged = db
      .prepare('SELECT question FROM zw_access_log ORDER BY id')
      .all() as { question: string }[];
    expect(logged.map((r) => JSON.parse(r.question) as unknown)).toEqual([
      { funnel: 'reports', metrics: ['visitors', 'conversion'], period: DAY },
      { funnel: 'reports', metrics: ['visitors', 'conversion'], period: DAY },
    ]);
  });

  it('refuses malformed funnel and goal questions', async () => {
    const { zw } = make();
    const error = async (q: Record<string, unknown>) => {
      const a = await zw.ask('admin', { period: DAY, ...q } as never);
      return 'error' in a ? a.error : 'answered';
    };
    expect(await error({ funnel: 'nope', metrics: ['visitors'] })).toBe(
      'invalid_question',
    );
    expect(
      await error({
        funnel: 'reports',
        metrics: ['visitors'],
        dimensions: ['device'],
      }),
    ).toBe('invalid_question');
    expect(
      await error({
        funnel: 'reports',
        metrics: ['visitors'],
        filters: { device: ['mobile'] },
      }),
    ).toBe('invalid_question');
    expect(await error({ metrics: ['conversion'], dimensions: ['name'] })).toBe(
      'invalid_question',
    );
    expect(
      await error({ metrics: ['events'], dimensions: ['goal', 'device'] }),
    ).toBe('invalid_question');
    expect(
      await error({ metrics: ['events'], filters: { goal: ['nope'] } }),
    ).toBe('invalid_question');
    expect(
      await error({
        funnel: 'reports',
        metrics: ['visitors'],
        period: { from: '2026-12-01', to: '2026-12-02' },
      }),
    ).toBe('invalid_question');
  });

  it('answers a goal as its filter question, by dimension and by filter', async () => {
    const { zw } = make();
    await each(zw, 'report.opened', 12);
    await each(zw, 'report.exported', 6);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    const byGoal = await zw.ask('admin', {
      metrics: ['events', 'visitors'],
      dimensions: ['goal'],
      period: DAY,
    });
    expect(byGoal).toMatchObject({
      rows: [
        { goal: 'exported', events: 6, visitors: 6 },
        { goal: 'opened', events: 12, visitors: 12 },
      ],
    });
    const one = await zw.ask('admin', {
      metrics: ['events'],
      filters: { goal: ['exported'] },
      period: DAY,
      granularity: 'hour',
    });
    expect(one).toMatchObject({
      rows: [{ goal: 'exported', bucket: '2026-12-01T09:00:00Z', events: 6 }],
    });
  });

  it('answers days closed under another definition as empty', async () => {
    const { zw, db } = make();
    await each(zw, 'report.opened', 12);
    await each(zw, 'report.exported', 6);
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    await zw.close();
    open.splice(open.indexOf(zw), 1);

    // Same funnel id, another second step.
    const { zw: next } = make(
      { funnels: { reports: ['opened', 'shared'] } },
      db,
    );
    const answer = await next.ask('admin', {
      funnel: 'reports',
      metrics: ['visitors'],
      period: DAY,
    });
    expect(answer).toMatchObject({ rows: [], suppressed: [] });
  });

  it('counts each app on its own', async () => {
    const db = new DatabaseSync(':memory:');
    const { zw: ops } = make({}, db);
    const { zw: other } = make({ app: 'other' }, db);
    await each(ops, 'report.opened', 12);
    await each(other, 'report.opened', 7);
    await ops.runJobs(T('2026-12-02T00:10:00Z'));
    const answer = await other.ask('admin', {
      funnel: 'reports',
      metrics: ['visitors'],
      period: DAY,
    });
    expect(answer).toMatchObject({
      rows: [{ step: 'opened', visitors: 7 }],
    });
  });
});

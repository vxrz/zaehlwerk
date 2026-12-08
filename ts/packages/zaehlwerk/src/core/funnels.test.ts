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
    describeConfiguration({ profile: 'product', ...config });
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

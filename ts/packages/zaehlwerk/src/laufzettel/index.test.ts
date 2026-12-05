import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk } from '../core/index.js';
import { createJobRunner } from '../jobs/index.js';
import type { Store } from '../store/index.js';
import { loadProfiles } from '../profiles.js';
import {
  WORKFLOW_DAY_CLOSE,
  WORKFLOW_RETENTION,
  WORKFLOW_ROLLUP,
  dayCloseKey,
  laufzettel,
  retentionKey,
  rollupKey,
} from './index.js';
import type { JobInput, LaufzettelLike, WorkflowContextLike } from './index.js';

const T = (iso: string) => Date.parse(iso);

/** A stand-in for Laufzettel: queues runs by idempotency key, runs them on demand. */
function fake() {
  const defs = new Map<
    string,
    {
      policy: string | undefined;
      fn: (c: WorkflowContextLike, i: JobInput) => Promise<unknown>;
    }
  >();
  const runs = new Map<string, { name: string; input: JobInput }>();
  const steps: { key: string; opts: unknown }[] = [];
  const wakes = { n: 0 };
  const lz: LaufzettelLike = {
    workflow(name, opts, fn) {
      defs.set(name, { policy: opts.policy, fn });
    },
    wake() {
      wakes.n++;
    },
    start(name, input, opts) {
      const id = `${name}:${opts?.idempotencyKey ?? ''}`;
      // createZaehlwerk's own timer queues a round as of the real time;
      // the tests look at the rounds they ask for, all in 2026-12-02.
      if (input.now < T('2026-12-03')) runs.set(id, { name, input });
      return Promise.resolve({ runId: id });
    },
  };
  const exec = (name: string, input: JobInput) => {
    const def = defs.get(name);
    if (def === undefined) throw new Error(`${name} is not registered`);
    return def.fn(
      {
        step: (key, fn, opts) => {
          steps.push({ key, opts });
          return Promise.resolve().then(fn);
        },
      },
      input,
    );
  };
  return { lz, defs, runs, steps, wakes, exec };
}

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

function core(driver: ReturnType<typeof laufzettel>) {
  const zw = createZaehlwerk({
    profile: 'product',
    database: new DatabaseSync(':memory:'),
    jobs: driver,
    authorize: () => true,
    onWarning: () => {},
  });
  open.push(zw);
  return zw;
}

describe('laufzettel(lz)', () => {
  const NOW = T('2026-12-02T10:30:00Z');

  it('registers the three workflows with policy retry', () => {
    const f = fake();
    core(laufzettel(f.lz));
    expect([...f.defs.keys()]).toEqual([
      WORKFLOW_ROLLUP,
      WORKFLOW_DAY_CLOSE,
      WORKFLOW_RETENTION,
    ]);
    expect([...f.defs.values()].map((d) => d.policy)).toEqual([
      'retry',
      'retry',
      'retry',
    ]);
  });

  it('runJobs queues one run per job under hour and day keys', async () => {
    const f = fake();
    const zw = core(laufzettel(f.lz));
    const report = await zw.runJobs(NOW);
    expect(report.rollup).toEqual({
      ran: false,
      reason: 'queued',
      runId: 'zw.rollup:hour/2026-12-02T09',
    });
    expect(report.dayClose).toMatchObject({
      reason: 'queued',
      runId: 'zw.day-close:day/2026-12-01',
    });
    expect(report.retention).toMatchObject({
      reason: 'queued',
      runId: 'zw.retention:day/2026-12-02',
    });
    expect([...f.runs.values()].map((r) => r.input)).toEqual([
      { now: NOW },
      { now: NOW },
      { now: NOW },
    ]);
    expect(f.wakes.n).toBeGreaterThan(0);
    // The same hour and day again is the same run.
    await zw.runJobs(NOW + 60_000);
    expect(f.runs.size).toBe(3);
    // The next hour starts a new rollup run only.
    await zw.runJobs(NOW + 3_600_000);
    expect(f.runs.size).toBe(4);
  });

  it('keys day close by the day that must be closed, not by the date', () => {
    // 00:30 UTC: yesterday is not due yet, so it shares the key of the
    // run that already closed the day before.
    expect(dayCloseKey(T('2026-12-02T00:30:00Z'))).toBe('day/2026-11-30');
    expect(dayCloseKey(T('2026-12-02T02:00:00Z'))).toBe('day/2026-12-01');
    expect(rollupKey(T('2026-12-02T10:00:00Z'))).toBe('hour/2026-12-02T08');
    expect(rollupKey(T('2026-12-02T10:30:00Z'))).toBe('hour/2026-12-02T09');
    expect(retentionKey(T('2026-12-02T23:59:59Z'))).toBe('day/2026-12-02');
  });

  it('runs each job as one retry step against the store', async () => {
    const f = fake();
    core(laufzettel(f.lz));
    const rollup = await f.exec(WORKFLOW_ROLLUP, { now: NOW });
    const dayClose = await f.exec(WORKFLOW_DAY_CLOSE, { now: NOW });
    const retention = await f.exec(WORKFLOW_RETENTION, { now: NOW });
    expect(rollup).toMatchObject({ skipped: false, hours: 0 });
    expect(dayClose).toEqual({ days: 0, from: null, to: null });
    expect(retention).toMatchObject({ events: 0 });
    expect(f.steps.map((s) => s.key)).toEqual(['run', 'run', 'run']);
    expect(f.steps[0]?.opts).toMatchObject({ policy: 'retry' });
  });

  it('marks a failing job retryable so Laufzettel runs it again', async () => {
    const f = fake();
    const boom = new Error('database is locked');
    const store = {
      jobs: {
        getMeta: () => Promise.reject(boom),
      },
    } as unknown as Store;
    createJobRunner({
      store,
      profile: loadProfiles().product,
      jobs: laufzettel(f.lz),
    });
    await expect(f.exec(WORKFLOW_ROLLUP, { now: NOW })).rejects.toMatchObject({
      message: 'database is locked',
      retryable: true,
    });
  });

  it('reports a failed start and still starts the other jobs', async () => {
    const f = fake();
    const start = f.lz.start.bind(f.lz);
    f.lz.start = (name, input, opts) =>
      name === WORKFLOW_ROLLUP
        ? Promise.reject(new Error('store down'))
        : start(name, input, opts);
    const zw = core(laufzettel(f.lz));
    await expect(zw.runJobs(NOW)).rejects.toThrow('store down');
    expect(f.runs.size).toBe(2);
  });
});

describe('jobs setting', () => {
  it('rejects an object that is not a jobs driver', () => {
    expect(() =>
      createZaehlwerk({
        profile: 'product',
        database: new DatabaseSync(':memory:'),
        jobs: {} as never,
      }),
    ).toThrow(/jobs/);
  });
});

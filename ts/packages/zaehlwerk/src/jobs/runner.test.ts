import { afterEach, describe, expect, it, vi } from 'vitest';
import { ingest } from '../ingest/index.js';
import type { ViewInput } from '../ingest/index.js';
import { loadProfiles } from '../profiles.js';
import { T, add, backends, count, meta, useDbs } from './db.fixture.js';
import type { Db } from './db.fixture.js';
import {
  META_DAY_CLOSE_LAST,
  META_ROLLUP_HOUR_LAST,
  LEASE_DAY_CLOSE,
  LEASE_MS,
  LEASE_RETENTION,
  LEASE_ROLLUP,
  createJobRunner,
  mustBeClosed,
} from './index.js';
import type { JobRunner, JobRunnerOptions, ZwWarning } from './index.js';

useDbs();
const profiles = loadProfiles();
const product = profiles.product;
const betrvg = profiles['internal-betrvg'];

const runners: JobRunner[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const r of runners.splice(0)) await r.close();
});

/** A deferred promise, to hold a job in the middle of its work. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((res) => {
    open = res;
  });
  return { opened, open };
}

/** A runner on `db` with a settable clock and a list of the warnings. */
function make(
  db: Db,
  at: string,
  over: Partial<JobRunnerOptions> = {},
  store = db.store,
) {
  const clock = { t: T(at) };
  const warnings: ZwWarning[] = [];
  const runner = createJobRunner({
    store,
    profile: product,
    jobs: 'manual',
    onWarning: (w) => warnings.push(w),
    now: () => clock.t,
    ...over,
  });
  runners.push(runner);
  return { runner, clock, warnings };
}

async function leases(db: Db) {
  const rows = await db.all(
    `SELECT name, expires_at FROM ${db.prefix}meta WHERE name LIKE 'lease/%' ORDER BY name`,
  );
  return rows.map((r) => [
    String(r.name),
    r.expires_at === null ? null : Number(r.expires_at),
  ]);
}

const ROLLUP_MARK = META_ROLLUP_HOUR_LAST;

describe('mustBeClosed', () => {
  it('is the day that ended more than two hours ago, minus one', () => {
    expect(mustBeClosed(T('2026-12-02T01:59:59Z'))).toBe('2026-11-30');
    expect(mustBeClosed(T('2026-12-02T02:00:00Z'))).toBe('2026-12-01');
    expect(mustBeClosed(T('2026-12-02T23:59:59Z'))).toBe('2026-12-01');
  });
});

describe.each(backends)('job runner on %s', (_label, fresh, skip) => {
  describe.skipIf(skip)('suite', () => {
    it('runs rollup, day close and retention in order and reports them', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'), 2);
      const order: string[] = [];
      const real = db.store.jobs.acquireLease.bind(db.store.jobs);
      vi.spyOn(db.store.jobs, 'acquireLease').mockImplementation((n, ...a) => {
        order.push(n);
        return real(n, ...a);
      });
      const { runner } = make(db, '2026-12-02T00:10:00Z');
      const report = await runner.runJobs();
      expect(order).toEqual([LEASE_ROLLUP, LEASE_DAY_CLOSE, LEASE_RETENTION]);
      expect(report.rollup).toMatchObject({ ran: true, report: { hours: 1 } });
      expect(report.dayClose).toEqual({
        ran: true,
        report: { days: 1, from: '2026-12-01', to: '2026-12-01' },
      });
      expect(report.retention).toMatchObject({ ran: true });
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
      expect(await leases(db)).toEqual([
        [LEASE_DAY_CLOSE, null],
        [LEASE_RETENTION, null],
        [LEASE_ROLLUP, null],
      ]);
    });

    it('takes its time from the argument when given', async () => {
      const db = await fresh();
      const { runner } = make(db, '2026-12-05T00:00:00Z');
      await runner.runJobs(T('2026-12-02T00:10:00Z'));
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
    });

    it('has no timer with jobs manual', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(T('2026-12-01T10:20:00Z'));
      const { runner } = make(db, '2026-12-01T10:20:00Z', {
        now: Date.now,
      });
      const arm = vi.spyOn(globalThis, 'setTimeout');
      runner.start();
      await vi.advanceTimersByTimeAsync(48 * 3_600_000);
      await runner.idle();
      expect(await meta(db, ROLLUP_MARK)).toBeUndefined();
      // The driver may set short timers of its own; the runner sets none.
      expect(arm.mock.calls.filter(([, ms]) => (ms ?? 0) >= 60_000)).toEqual(
        [],
      );
    });

    it('with jobs auto catches up on start, then wakes after each closed hour and after midnight', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      await add(db, T('2026-12-01T10:10:00Z'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(T('2026-12-01T10:20:00Z'));
      const { runner } = make(db, '', { jobs: 'auto', now: Date.now });
      runner.start();
      await runner.idle();
      // Hour 09 is rolled up; hour 10 is not closed yet.
      expect(await meta(db, ROLLUP_MARK)).toBe(
        String(T('2026-12-01T09:00:00Z')),
      );

      await vi.advanceTimersByTimeAsync(44 * 60_000 + 59_000); // 11:04:59
      await runner.idle();
      expect(await meta(db, ROLLUP_MARK)).toBe(
        String(T('2026-12-01T09:00:00Z')),
      );
      await vi.advanceTimersByTimeAsync(2_000); // 11:05:01
      await runner.idle();
      expect(await meta(db, ROLLUP_MARK)).toBe(
        String(T('2026-12-01T10:00:00Z')),
      );

      // The next wake is again one hour later, and so on to midnight.
      await add(db, T('2026-12-01T22:30:00Z'));
      await vi.advanceTimersByTimeAsync(12 * 3_600_000); // 23:05:01
      await runner.idle();
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-11-30');
      await vi.advanceTimersByTimeAsync(3_600_000); // 00:05:01
      await runner.idle();
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
    });

    it('close() stops the timer; later ticks, starts and nudges do nothing', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(T('2026-12-01T10:20:00Z'));
      const { runner, warnings } = make(db, '', {
        jobs: 'auto',
        now: Date.now,
      });
      const arm = vi.spyOn(globalThis, 'setTimeout');
      runner.start();
      await runner.idle();
      // 10:20 to 11:05, and unref'd.
      const mine = arm.mock.calls.filter(([, ms]) => (ms ?? 0) >= 60_000);
      expect(mine.map(([, ms]) => ms)).toEqual([45 * 60_000]);
      await runner.close();
      const acquire = vi.spyOn(db.store.jobs, 'acquireLease');
      await vi.advanceTimersByTimeAsync(72 * 3_600_000);
      runner.start();
      runner.nudge();
      await runner.idle();
      expect(acquire).not.toHaveBeenCalled();
      expect(warnings).toEqual([]);
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-11-30');
    });

    it('close() waits for a run in flight', async () => {
      const db = await fresh();
      const g = gate();
      const real = db.store.jobs.getMeta.bind(db.store.jobs);
      vi.spyOn(db.store.jobs, 'getMeta').mockImplementationOnce(async (n) => {
        await g.opened;
        return real(n);
      });
      const { runner } = make(db, '2026-12-02T03:00:00Z');
      runner.nudge();
      // The check's own meta read is the held one.
      let closedDone = false;
      const closing = runner.close().then(() => (closedDone = true));
      await new Promise((r) => setTimeout(r, 20));
      expect(closedDone).toBe(false);
      g.open();
      await closing;
      expect(closedDone).toBe(true);
    });

    it('a second runner on the same database finds a held lease and skips that job', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      const a = make(db, '2026-12-02T00:10:00Z');
      const b = make(db, '2026-12-02T00:10:00Z', {}, db.other());
      const g = gate();
      const real = db.store.jobs.getMeta.bind(db.store.jobs);
      // Rollup of A reads its watermark first: hold it there.
      vi.spyOn(db.store.jobs, 'getMeta').mockImplementationOnce(async (n) => {
        await g.opened;
        return real(n);
      });
      const first = a.runner.runJobs();
      await vi.waitFor(async () => {
        const row = (await leases(db)).find(([n]) => n === LEASE_ROLLUP);
        expect(typeof row?.[1]).toBe('number');
      });
      const second = await b.runner.runJobs();
      expect(second.rollup).toEqual({ ran: false, reason: 'leased' });
      // A long rollup does not hold up day close.
      expect(second.dayClose).toMatchObject({ ran: true });
      g.open();
      const done = await first;
      expect(done.rollup).toMatchObject({ ran: true });
      expect((await leases(db)).every(([, e]) => e === null)).toBe(true);
    });

    it('holding the rollup lease does not block day close', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      const now = T('2026-12-02T00:10:00Z');
      expect(
        await db.store.jobs.acquireLease(
          LEASE_ROLLUP,
          'other',
          now,
          now + LEASE_MS,
        ),
      ).toBe(true);
      const { runner } = make(db, '2026-12-02T00:10:00Z');
      const r = await runner.runJobs();
      expect(r.rollup).toEqual({ ran: false, reason: 'leased' });
      expect(r.dayClose).toMatchObject({ ran: true, report: { days: 1 } });
      expect(r.retention).toMatchObject({ ran: true });
      // The foreign lease is untouched.
      expect(await leases(db)).toContainEqual([LEASE_ROLLUP, now + LEASE_MS]);
    });

    it('takes over an expired lease, but not one that is still valid', async () => {
      const db = await fresh();
      const now = T('2026-12-02T00:10:00Z');
      await db.store.jobs.acquireLease(
        LEASE_ROLLUP,
        'dead',
        now - LEASE_MS,
        now,
      );
      const { runner } = make(db, '2026-12-02T00:10:00Z');
      // Expires exactly now: expired.
      expect((await runner.runJobs()).rollup).toMatchObject({ ran: true });
      await db.store.jobs.acquireLease(LEASE_ROLLUP, 'x', now, now + LEASE_MS);
      await db.store.jobs.releaseLease(LEASE_ROLLUP, 'x', now);
      await db.store.jobs.acquireLease(LEASE_ROLLUP, 'live', now, now + 1);
      expect((await runner.runJobs()).rollup).toEqual({
        ran: false,
        reason: 'leased',
      });
    });

    it('only the owner releases a lease', async () => {
      const db = await fresh();
      const now = T('2026-12-02T00:10:00Z');
      await db.store.jobs.acquireLease(LEASE_ROLLUP, 'me', now, now + LEASE_MS);
      await db.store.jobs.releaseLease(LEASE_ROLLUP, 'someone else', now);
      expect(await leases(db)).toEqual([[LEASE_ROLLUP, now + LEASE_MS]]);
      await db.store.jobs.releaseLease(LEASE_ROLLUP, 'me', now);
      expect(await leases(db)).toEqual([[LEASE_ROLLUP, null]]);
    });

    it('releases the lease of a job that throws, still runs the rest, then rejects', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      // The rollup reads its watermark first.
      vi.spyOn(db.store.jobs, 'getMeta').mockRejectedValueOnce(
        new Error('boom'),
      );
      const { runner } = make(db, '2026-12-02T00:10:00Z');
      await expect(runner.runJobs()).rejects.toThrow('boom');
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
      expect(await leases(db)).toEqual([
        [LEASE_DAY_CLOSE, null],
        [LEASE_RETENTION, null],
        [LEASE_ROLLUP, null],
      ]);
    });

    it('status() reports the last closed day and whether day close is overdue', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      const { runner, clock } = make(db, '2026-12-02T03:00:00Z');
      expect(await runner.status()).toEqual({
        last_day_close: null,
        day_close_overdue: true,
      });
      // Before the event's day ended plus two hours, it is not overdue.
      clock.t = T('2026-12-02T01:59:00Z');
      expect((await runner.status()).day_close_overdue).toBe(false);
      clock.t = T('2026-12-02T03:00:00Z');
      await runner.runJobs();
      expect(await runner.status()).toEqual({
        last_day_close: '2026-12-01',
        day_close_overdue: false,
      });
      clock.t = T('2026-12-03T01:59:00Z');
      expect((await runner.status()).day_close_overdue).toBe(false);
      clock.t = T('2026-12-03T02:00:00Z');
      expect((await runner.status()).day_close_overdue).toBe(true);
    });

    it('nudge checks the meta table at most once a minute', async () => {
      const db = await fresh();
      await db.store.jobs.advanceDay(META_DAY_CLOSE_LAST, '2026-12-01', 0);
      const reads = vi.spyOn(db.store.jobs, 'getMeta');
      const { runner, clock, warnings } = make(db, '2026-12-02T03:00:00Z');
      runner.nudge();
      runner.nudge();
      clock.t += 59_999;
      runner.nudge();
      await runner.idle();
      expect(reads).toHaveBeenCalledTimes(1);
      clock.t += 1;
      runner.nudge();
      await runner.idle();
      expect(reads).toHaveBeenCalledTimes(2);
      expect(warnings).toEqual([]);
    });

    it('nudge warns once per overdue day and starts the jobs in the background', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      const g = gate();
      const real = db.store.jobs.acquireLease.bind(db.store.jobs);
      const acquire = vi
        .spyOn(db.store.jobs, 'acquireLease')
        .mockImplementation(async (...a) => {
          await g.opened;
          return real(...a);
        });
      const { runner, clock, warnings } = make(db, '2026-12-02T03:00:00Z');
      runner.nudge();
      await vi.waitFor(() => {
        expect(acquire).toHaveBeenCalledTimes(1);
      });
      // The run is in flight and has not closed anything; nudge returned.
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBeUndefined();
      expect(warnings).toEqual([
        {
          code: 'day_close_overdue',
          message: expect.stringContaining('overdue') as string,
          last_day_close: null,
        },
      ]);
      // A later nudge does not start a second run while one is in flight.
      clock.t += 61_000;
      runner.nudge();
      await new Promise((r) => setTimeout(r, 20));
      expect(acquire).toHaveBeenCalledTimes(1);
      g.open();
      await runner.idle();
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
      expect(warnings).toHaveLength(1);
      // The next day is overdue again: a new warning.
      clock.t = T('2026-12-03T03:00:00Z');
      runner.nudge();
      await runner.idle();
      expect(warnings.map((w) => w.code)).toEqual([
        'day_close_overdue',
        'day_close_overdue',
      ]);
      expect(warnings[1]?.last_day_close).toBe('2026-12-01');
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-02');
    });

    it('does not warn again on every check of the same overdue day', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      // Another process holds every lease: day close stays overdue.
      vi.spyOn(db.store.jobs, 'acquireLease').mockResolvedValue(false);
      const { runner, clock, warnings } = make(db, '2026-12-02T03:00:00Z');
      for (let i = 0; i < 3; i++) {
        runner.nudge();
        await runner.idle();
        clock.t += 61_000;
      }
      expect(warnings.map((w) => w.code)).toEqual(['day_close_overdue']);
    });

    it('nudge swallows a failing check and a failing run into job_failed warnings', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      const reads = vi
        .spyOn(db.store.jobs, 'getMeta')
        .mockRejectedValueOnce(new Error('meta down'));
      const { runner, clock, warnings } = make(db, '2026-12-02T03:00:00Z');
      runner.nudge();
      await runner.idle();
      expect(warnings).toMatchObject([
        { code: 'job_failed', error: new Error('meta down') },
      ]);
      reads.mockRestore();

      warnings.length = 0;
      vi.spyOn(db.store.jobs, 'acquireLease').mockRejectedValue(
        new Error('lease down'),
      );
      clock.t += 61_000;
      runner.nudge();
      await runner.idle();
      expect(warnings.map((w) => w.code)).toEqual([
        'day_close_overdue',
        'job_failed',
      ]);
      expect(warnings[1]?.error).toEqual(new Error('lease down'));
    });

    it('a throwing onWarning does not break background work', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      const { runner } = make(db, '2026-12-02T03:00:00Z', {
        onWarning: () => {
          throw new Error('hook');
        },
      });
      runner.nudge();
      await runner.idle();
      expect(await meta(db, META_DAY_CLOSE_LAST)).toBe('2026-12-01');
    });

    it('a wake-up during a run runs the jobs once more afterwards', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const acquire = db.store.jobs.acquireLease.bind(db.store.jobs);
      let rollups = 0;
      vi.spyOn(db.store.jobs, 'acquireLease').mockImplementation(
        async (name, ...rest) => {
          if (name === 'lease/rollup' && rollups++ === 0) await gate;
          return acquire(name, ...rest);
        },
      );
      const firsts = vi.spyOn(db.store.jobs, 'firstEventAtOrAfter');
      const { runner, clock } = make(db, '2026-12-02T03:00:00Z');
      runner.nudge(); // overdue: starts a run, held at the gate
      await vi.waitFor(() => {
        expect(rollups).toBe(1);
      });
      // Another wake-up while the first run is in flight.
      clock.t += 60_000;
      runner.nudge();
      // The second check has read the events and asked for a run.
      await vi.waitFor(() => {
        expect(firsts).toHaveBeenCalledTimes(2);
      });
      await new Promise((r) => setTimeout(r, 20));
      release();
      await runner.idle();
      expect(rollups).toBe(2);
    });

    it('a fresh install without events is not overdue', async () => {
      const db = await fresh();
      const { runner, warnings } = make(db, '2026-12-05T03:00:00Z');
      expect(await runner.status()).toEqual({
        last_day_close: null,
        day_close_overdue: false,
      });
      runner.nudge();
      await runner.idle();
      expect(warnings).toEqual([]);
    });

    it('warns through console.warn by default', async () => {
      const db = await fresh();
      await add(db, T('2026-12-01T09:10:00Z'));
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { runner } = make(db, '2026-12-02T03:00:00Z', {
        onWarning: undefined,
      });
      runner.nudge();
      await runner.idle();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]?.[0])).toContain('day close is overdue');
    });

    it('Z13: day close missed with jobs manual, then one request', async () => {
      const db = await fresh();
      // A fresh install: no day closed yet, and that is not overdue.
      const { runner, clock, warnings } = make(db, '2026-12-01T13:00:00Z', {
        profile: betrvg,
      });
      const ctx = {
        profile: betrvg,
        app: 'steward',
        props: {},
        salts: db.store.salts,
      };
      const view = async (userId: string, route: string, at: string) => {
        const input: ViewInput = {
          kind: 'view',
          route,
          userId,
          ip: '198.51.100.1',
          userAgent: 'Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0',
          at: T(at),
        };
        const row = await ingest(input, ctx);
        if (row !== null) await db.store.insertEvent(row);
        clock.t = T(at);
        runner.nudge();
      };
      for (let i = 1; i <= 5; i++)
        await view(
          `z13-u${String(i).padStart(2, '0')}`,
          '/audit',
          '2026-12-01T13:00:00Z',
        );
      await runner.idle();
      expect(await count(db, 'salt')).toBe(1);
      expect(await count(db, 'events')).toBe(5);
      expect(warnings).toEqual([]);

      // Day close never ran; three hours into the next day, one request.
      await view('z13-late-4c2a', '/processes', '2026-12-02T03:00:00Z');
      await runner.idle();

      expect(warnings.map((w) => w.code)).toEqual(['day_close_overdue']);
      expect(await runner.status()).toEqual({
        last_day_close: '2026-12-01',
        day_close_overdue: false,
      });
      const salts = await db.all(`SELECT day FROM ${db.prefix}salt`);
      expect(salts.map((s) => s.day)).toEqual(['2026-12-02']);
      const events = await db.all(`SELECT name FROM ${db.prefix}events`);
      expect(events.map((e) => e.name)).toEqual(['/processes']);
      const total = await db.all(
        `SELECT day, events, visitors FROM ${db.prefix}rollup_day WHERE ${db.grouping} = ''`,
      );
      expect(
        total.map((r) => [r.day, Number(r.events), Number(r.visitors)]),
      ).toEqual([['2026-12-01', 5, 5]]);
    });
  });
});

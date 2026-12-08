import { afterEach, describe, expect, it } from 'vitest';
import { isoWeek, sundayOnOrBefore, weekEnding } from '../digest/index.js';
import type { DigestWeek } from '../digest/index.js';
import { loadProfiles } from '../profiles.js';
import { T, backends, meta, setMeta, useDbs } from './db.fixture.js';
import type { Db } from './db.fixture.js';
import { createJobRunner, digest } from './index.js';
import type { JobRunner } from './index.js';

useDbs();
const product = loadProfiles().product;

const runners: JobRunner[] = [];
afterEach(async () => {
  for (const r of runners.splice(0)) await r.close();
});

/** A runner on `store` whose digest delivery is recorded and may be held. */
function make(
  store: Db['store'],
  delivered: DigestWeek[],
  hold?: Promise<void>,
) {
  const runner = createJobRunner({
    store,
    profile: product,
    jobs: 'manual',
    onWarning: () => undefined,
    digest: (week) =>
      Promise.resolve(async () => {
        await hold;
        delivered.push(week);
      }),
  });
  runners.push(runner);
  return runner;
}

describe('ISO weeks', () => {
  it('numbers the week that ends on a Sunday', () => {
    expect(isoWeek('2026-12-06')).toBe('2026-W49');
    expect(isoWeek('2026-01-04')).toBe('2026-W01');
    // The year of a week is the year of its Thursday.
    expect(isoWeek('2027-01-03')).toBe('2026-W53');
    expect(isoWeek('2024-12-29')).toBe('2024-W52');
    expect(isoWeek('2025-01-05')).toBe('2025-W01');
    expect(weekEnding('2026-12-06')).toEqual({
      week: '2026-W49',
      from: '2026-11-30',
      to: '2026-12-06',
    });
  });

  it('finds the Sunday on or before a day', () => {
    expect(sundayOnOrBefore('2026-12-06')).toBe('2026-12-06');
    expect(sundayOnOrBefore('2026-12-07')).toBe('2026-12-06');
    expect(sundayOnOrBefore('2026-12-12')).toBe('2026-12-06');
    expect(sundayOnOrBefore('2026-12-05')).toBe('2026-11-29');
  });
});

describe.each(backends)('weekly digest job on %s', (_label, open, skip) => {
  describe.skipIf(skip)('suite', () => {
    it('waits for the first day close and for the Sunday', async () => {
      const db = await open();
      const delivered: DigestWeek[] = [];
      const unused = {
        prepare: () => Promise.reject(new Error('not due')),
        failed: () => undefined,
      };
      expect(
        await digest(db.store, { now: T('2026-12-06T12:00:00Z'), ...unused }),
      ).toEqual({ sunday: null, outcome: 'not_due' });
      const run = make(db.store, delivered);
      // Day close stands at Saturday: the week ending 2026-12-06 is not due.
      await run.runJobs(T('2026-12-06T12:00:00Z'));
      expect(await meta(db, 'job/day_close/last')).toBe('2026-12-05');
      expect(delivered.map((w) => w.to)).toEqual(['2026-11-29']);
      await run.runJobs(T('2026-12-06T23:59:00Z'));
      expect(delivered.map((w) => w.to)).toEqual(['2026-11-29']);
      await run.runJobs(T('2026-12-07T03:00:00Z'));
      expect(await meta(db, 'job/day_close/last')).toBe('2026-12-06');
      expect(delivered.map((w) => w.to)).toEqual(['2026-11-29', '2026-12-06']);
      expect(await meta(db, 'job/digest/last')).toBe('2026-12-06');
    });

    it('delivers a week once when two runners race', async () => {
      const db = await open();
      await setMeta(db, 'job/day_close/last', '2026-12-06');
      const delivered: DigestWeek[] = [];
      let release!: () => void;
      const hold = new Promise<void>((res) => {
        release = res;
      });
      const a = make(db.store, delivered, hold);
      const b = make(db.other(), delivered, hold);
      const at = T('2026-12-07T10:00:00Z');
      const first = a.runJobs(at);
      const second = b.runJobs(at);
      // One of the two holds the lease while `weekly` is in flight.
      await new Promise((res) => setTimeout(res, 50));
      release();
      const reports = await Promise.all([first, second]);
      expect(delivered).toHaveLength(1);
      // One call delivered; the other found the lease taken or, if the
      // database let it run only after the first, the marker set.
      const results = reports.map((r) => r.digest);
      expect(
        results.filter(
          (r) => r?.ran === true && r.report.outcome === 'delivered',
        ),
      ).toHaveLength(1);
      expect(
        results.filter(
          (r) =>
            r?.ran === false ||
            (r?.ran === true && r.report.outcome === 'already_delivered'),
        ),
      ).toHaveLength(1);
      // Runners that start later see the marker.
      await a.runJobs(at);
      await b.runJobs(at);
      expect(delivered).toHaveLength(1);
    });

    it('delivers once when runners start together without a gap', async () => {
      const db = await open();
      await setMeta(db, 'job/day_close/last', '2026-12-06');
      const delivered: DigestWeek[] = [];
      const runs = [
        make(db.store, delivered),
        make(db.other(), delivered),
        make(db.other(), delivered),
      ];
      const at = T('2026-12-07T10:00:00Z');
      await Promise.all(runs.map((r) => r.runJobs(at)));
      await Promise.all(runs.map((r) => r.runJobs(at)));
      expect(delivered.map((w) => w.week)).toEqual(['2026-W49']);
    });

    it('does not move the marker back', async () => {
      const db = await open();
      await setMeta(db, 'job/day_close/last', '2026-12-06');
      await setMeta(db, 'job/digest/last', '2026-12-13');
      const delivered: DigestWeek[] = [];
      await make(db.store, delivered).runJobs(T('2026-12-07T10:00:00Z'));
      expect(delivered).toEqual([]);
      expect(await meta(db, 'job/digest/last')).toBe('2026-12-13');
    });

    it('sets the marker before delivering, so a failure is not retried', async () => {
      const db = await open();
      await setMeta(db, 'job/day_close/last', '2026-12-06');
      const seen: unknown[] = [];
      let marker: unknown;
      const report = await digest(db.store, {
        now: T('2026-12-07T10:00:00Z'),
        prepare: () =>
          Promise.resolve(async () => {
            marker = await meta(db, 'job/digest/last');
            throw new Error('mail is down');
          }),
        failed: (e) => seen.push(e),
      });
      expect(marker).toBe('2026-12-06');
      expect(report).toEqual({ sunday: '2026-12-06', outcome: 'failed' });
      expect(seen).toHaveLength(1);
      const again = await digest(db.store, {
        now: T('2026-12-07T11:00:00Z'),
        prepare: () => Promise.reject(new Error('must not run')),
        failed: (e) => seen.push(e),
      });
      expect(again.outcome).toBe('already_delivered');
    });

    it('leaves the week unmarked when building fails and retries it', async () => {
      const db = await open();
      await setMeta(db, 'job/day_close/last', '2026-12-06');
      const stages: string[] = [];
      const sent: string[] = [];
      const options = (fail: boolean) => ({
        now: T('2026-12-07T10:00:00Z'),
        prepare: (week: DigestWeek) =>
          fail
            ? Promise.reject(new Error('database is locked'))
            : Promise.resolve(() => {
                sent.push(week.week);
                return Promise.resolve();
              }),
        failed: (_e: unknown, _w: DigestWeek, stage: string) =>
          stages.push(stage),
      });
      const first = await digest(db.store, options(true));
      expect(first).toEqual({ sunday: '2026-12-06', outcome: 'build_failed' });
      expect(stages).toEqual(['build']);
      expect(await meta(db, 'job/digest/last')).toBeUndefined();
      const second = await digest(db.store, options(false));
      expect(second.outcome).toBe('delivered');
      expect(sent).toEqual(['2026-W49']);
    });
  });
});

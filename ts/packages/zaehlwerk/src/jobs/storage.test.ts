import { describe, expect, it } from 'vitest';
import type { DayGroup, DayRollupRow } from '../store/jobs-storage.js';
import { APP, HOUR, T, add, backends, useDbs } from './db.fixture.js';

useDbs();

/**
 * Names that a padding, case-folding or normalising collation would merge,
 * and code points outside the Basic Multilingual Plane or at its edges.
 * Each must stay its own group and its own rollup key.
 */
const NAMES = [
  'a',
  'a ',
  'A',
  'a\t',
  '\u{1F600}', // non-BMP: four bytes in UTF-8
  '', // first private-use code point
  '￿', // last BMP code point
  'é', // é, precomposed
  'é', // é, decomposed
  '',
];

const BUCKET = T('2026-12-01T10:00:00Z');
const DAY = '2026-12-01';
const NOW = T('2026-12-02T01:00:00Z');

/** One count per name: the i-th name gets i + 1 events. */
const expected = () => NAMES.map((name, i) => ({ name, events: i + 1 }));
const byName = (rows: { name: string; events: number }[]) =>
  rows
    .map(({ name, events }) => ({ name, events }))
    .sort((a, b) => NAMES.indexOf(a.name) - NAMES.indexOf(b.name));

function build(groups: DayGroup[]): DayRollupRow[] {
  return groups.map((g) => ({
    app: g.app,
    grouping: 'kind,name',
    kind: g.kind,
    name: g.name,
    props: '',
    referrer_host: '',
    country: '',
    device: '',
    events: g.events,
    visitors: null,
  }));
}

describe.each(backends)('job storage on %s', (_label, fresh, skip) => {
  describe.skipIf(skip)('suite', () => {
    it('keeps byte-different names apart in groups and keys, also on a rerun', async () => {
      const db = await fresh();
      for (const [i, name] of NAMES.entries())
        await add(db, BUCKET + 60_000, i + 1, {
          kind: 'event',
          name,
          visitor: null,
        });
      const jobs = db.store.jobs;

      expect(await jobs.rollupHour(BUCKET, 'job/test/hour', NOW)).toBe(
        NAMES.length,
      );
      const hour = () => db.store.readRollupHour(APP, BUCKET, BUCKET + HOUR);
      expect(byName(await hour())).toEqual(expected());
      // A rerun writes the same absolute counts into the same keys.
      expect(await jobs.rollupHour(BUCKET, 'job/test/hour', NOW)).toBe(
        NAMES.length,
      );
      expect(byName(await hour())).toEqual(expected());

      expect(await jobs.closeDay(DAY, 'job/test/day', build, 'none', NOW)).toBe(
        NAMES.length,
      );
      const day = () => db.store.readRollupDay(APP, DAY, DAY, 'kind,name');
      expect(byName(await day())).toEqual(expected());
      expect(
        await jobs.closeDay(DAY, 'job/test/day', build, 'none', NOW),
      ).toBeNull();
      expect(byName(await day())).toEqual(expected());
    });

    it('gives a lease to exactly one of many concurrent callers', async () => {
      const db = await fresh();
      const now = T('2026-12-01T10:00:00Z');
      const race = (at: number) =>
        Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            db
              .other()
              .jobs.acquireLease(
                'lease/test',
                `owner-${String(i)}`,
                at,
                at + 1000,
              ),
          ),
        );
      expect((await race(now)).filter(Boolean)).toHaveLength(1);
      // While it is held, nobody else gets it.
      expect((await race(now + 500)).filter(Boolean)).toHaveLength(0);
      // Once expired, again exactly one caller takes it over.
      expect((await race(now + 1000)).filter(Boolean)).toHaveLength(1);
    });
  });
});

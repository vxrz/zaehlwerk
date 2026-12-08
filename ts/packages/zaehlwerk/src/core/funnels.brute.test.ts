import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { setKey } from '../query/funnel.js';
import type { Question } from '../query/types.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

/*
 * Brute force over real visitor sets (decision 0015): random small
 * populations do overlapping goals on several days; day close and the
 * query layer then answer every goal and funnel. Every shown number must
 * be the true count, and no difference between two shown sets of which
 * one contains the other may be between 1 and k - 1: per day, across
 * funnels, and for multi-day sums.
 */

const K = 5;
const DAYS = ['2026-12-01', '2026-12-02', '2026-12-03'];
const EVENTS = ['e0', 'e1', 'e2', 'e3', 'e4', 'noise'];
const GOALS = Object.fromEntries(
  ['e0', 'e1', 'e2', 'e3', 'e4'].map((e, i) => [`g${String(i)}`, { event: e }]),
);
const FUNNELS: Record<string, string[]> = {
  f1: ['g0', 'g1', 'g2'],
  f2: ['g0', 'g2'],
  f3: ['g1', 'g0'],
  f4: ['g0', 'g1', 'g2', 'g3'],
  f5: ['g3', 'g4'],
  f6: ['g2', 'g4', 'g0'],
  f7: ['g4', 'g1', 'g3', 'g0', 'g2'],
};

/** A small seeded generator (mulberry32), so a failure can be replayed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Answer {
  rows: Record<string, unknown>[];
  suppressed: { cell: Record<string, string>; reason: string }[];
  partial: { cell: Record<string, string> }[];
}

const open: Zaehlwerk[] = [];
/** Shown and hidden sets of two or more goals, over all seeds. */
const seen = { shown: 0, hidden: 0 };
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

/** Every goal and step of a question's answer, as goal set to value. */
type Shown = Map<string, { value: number | null; partial: boolean }>;

async function answers(
  zw: Zaehlwerk,
  period: { from: string; to: string },
  metric: 'visitors' | 'visitor_days',
): Promise<Shown> {
  const out: Shown = new Map();
  const put = (key: string, value: number | null, partial: boolean) => {
    const seen = out.get(key);
    // The same set must answer the same everywhere.
    if (seen !== undefined) expect({ value, partial }).toEqual(seen);
    out.set(key, { value, partial });
  };
  const ask = async (q: Question) => {
    const a = (await zw.ask('admin', q)) as unknown as Answer;
    expect(a).toHaveProperty('rows');
    return a;
  };
  const goals = await ask({ metrics: [metric], dimensions: ['goal'], period });
  for (const row of goals.rows) {
    const goal = String(row.goal);
    put(
      setKey([goal]),
      row[metric] as number | null,
      goals.partial.some((p) => p.cell.goal === goal),
    );
  }
  for (const [id, steps] of Object.entries(FUNNELS)) {
    const f = await ask({ funnel: id, metrics: [metric], period });
    for (const row of f.rows) {
      const i = steps.indexOf(String(row.step));
      put(
        setKey(steps.slice(0, i + 1)),
        row[metric] as number | null,
        f.partial.some((p) => p.cell.step === row.step),
      );
    }
  }
  return out;
}

const ids = (key: string) => key.split('\u0000');
const isStrictSubset = (a: string[], b: string[]) =>
  a.length < b.length && a.every((x) => b.includes(x));

/** No two shown sets, one inside the other, differ by 1 to k - 1. */
function expectNoSmallGap(shown: Shown, label: string) {
  for (const [ka, a] of shown)
    for (const [kb, b] of shown) {
      if (a.value === null || b.value === null || a.partial || b.partial)
        continue;
      if (!isStrictSubset(ids(ka), ids(kb))) continue;
      const gap = a.value - b.value;
      expect(
        gap === 0 || gap >= K,
        `${label}: ${ids(ka).join('+')}=${String(a.value)} vs ${ids(kb).join('+')}=${String(b.value)}`,
      ).toBe(true);
    }
}

describe('goals and funnels: brute force over visitor sets', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    'seed %i: shown values are true counts, and no difference is below k',
    async (seed) => {
      const next = rng(seed);
      let clock = Date.parse(`${DAYS[0] ?? ''}T09:00:00Z`);
      const zw = createZaehlwerk({
        profile: 'product',
        database: new DatabaseSync(':memory:'),
        app: 'brute',
        jobs: 'manual',
        k: K,
        identify: (req) => (req as { user: string }).user,
        authorize: () => true,
        events: EVENTS,
        goals: GOALS,
        funnels: FUNNELS,
        now: () => clock,
      });
      open.push(zw);

      // Each person's goals per day, to count the true sets.
      const done: Map<string, Set<string>[]> = new Map();
      for (const [d, day] of DAYS.entries()) {
        clock = Date.parse(`${day}T09:00:00Z`);
        const people = Math.floor(next() * 40);
        const p = EVENTS.map(() => 0.3 + next() * 0.65);
        const today: Set<string>[] = [];
        for (let u = 0; u < people; u++) {
          const did = new Set<string>();
          const request = {
            headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0' },
            remoteAddress: '198.51.100.7',
            request: { user: `s${String(seed)}-d${String(d)}-u${String(u)}` },
          };
          for (const [e, name] of EVENTS.entries())
            if (next() < (p[e] ?? 0)) {
              await zw.track(name, undefined, { request });
              did.add(name);
            }
          today.push(did);
        }
        done.set(day, today);
        await zw.runJobs(Date.parse(`${day}T00:10:00Z`) + 86_400_000);
      }

      const truth = (day: string, key: string) =>
        (done.get(day) ?? []).filter((did) =>
          ids(key).every((g) => did.has(GOALS[g]?.event ?? '')),
        ).length;

      const perDay = new Map<string, Shown>();
      for (const day of DAYS) {
        const shown = await answers(zw, { from: day, to: day }, 'visitors');
        perDay.set(day, shown);
        for (const [key, { value }] of shown) {
          if (ids(key).length > 1) seen[value === null ? 'hidden' : 'shown']++;
          if (value === null) continue;
          expect(value, `${day} ${key}`).toBe(truth(day, key));
          if (ids(key).length > 1) expect(value).toBeGreaterThanOrEqual(K);
        }
        expectNoSmallGap(shown, day);
      }

      // Several days add up only the days on which a set is shown.
      const all = await answers(
        zw,
        { from: DAYS[0] ?? '', to: DAYS.at(-1) ?? '' },
        'visitor_days',
      );
      for (const [key, got] of all) {
        const days = DAYS.map((day) => perDay.get(day)?.get(key)).filter(
          (v) => v !== undefined,
        );
        const shownDays = days.filter((v) => v.value !== null);
        const sum = shownDays.reduce((s, v) => s + (v.value ?? 0), 0);
        expect(got, key).toEqual({
          value: shownDays.length === 0 ? null : sum,
          partial: shownDays.length > 0 && shownDays.length < days.length,
        });
      }
      expectNoSmallGap(all, 'all days');
    },
  );

  it('met both shown and hidden steps, so the checks above were not empty', () => {
    expect(seen.shown).toBeGreaterThan(20);
    expect(seen.hidden).toBeGreaterThan(20);
  });
});

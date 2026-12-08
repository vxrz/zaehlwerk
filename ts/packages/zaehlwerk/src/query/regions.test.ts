import { describe, expect, it } from 'vitest';
import { suppressSets } from './regions.js';
import type { GoalSet } from './regions.js';
import type { SuppressionReason } from './types.js';

/**
 * Goal sets from a compact spec: `'a,b': 12` is the set {a, b} of 12, and
 * `'': 40` the day's total.
 */
const sets = (spec: Record<string, number>): GoalSet[] =>
  Object.entries(spec).map(([ids, visitors]) => ({
    ids: ids === '' ? [] : ids.split(','),
    visitors,
  }));
const hiddenKeys = (m: Map<string, SuppressionReason>) =>
  [...m].map(([key, reason]) => [key.split('\u0000').join(','), reason]);

describe('suppressSets: regions of three or more numbers (decision 0020)', () => {
  it('hides a step when the day total tells who reached neither goal', () => {
    // 20 people that day; 12 reached a, 11 b, 6 both: 20 - 12 - 11 + 6 = 3
    // reached neither. No two of the numbers differ by less than 5.
    expect(
      hiddenKeys(suppressSets(sets({ '': 20, a: 12, b: 11, 'a,b': 6 }), 5)),
    ).toEqual([['a,b', 'complementary']]);
    expect(suppressSets(sets({ '': 25, a: 12, b: 11, 'a,b': 6 }), 5).size).toBe(
      0,
    );
  });

  it('hides a step when four numbers tell who reached a only', () => {
    // Funnels [a, b, c] and [a, c]: 22 - 15 - 15 + 10 = 2 reached a only.
    const spec = { '': 100, a: 22, b: 50, c: 50, 'a,b': 15, 'a,c': 15 };
    expect(hiddenKeys(suppressSets(sets({ ...spec, 'a,b,c': 10 }), 5))).toEqual(
      [['a,b,c', 'complementary']],
    );
    // With 14 in all three, 6 reached a only: shown.
    expect(suppressSets(sets({ ...spec, a: 26, 'a,b,c': 10 }), 5).size).toBe(0);
  });

  it('hides one of two steps whose shared goals are not shown', () => {
    // Funnels [a, s, t] and [b, s, t]: {s, t} is no step.
    const spec = {
      '': 100,
      a: 40,
      b: 40,
      s: 60,
      t: 50,
      'a,s': 30,
      'a,s,t': 20,
      'b,s': 30,
      'b,s,t': 20,
    };
    expect(hiddenKeys(suppressSets(sets(spec), 5))).toEqual([
      ['b,s,t', 'complementary'],
    ]);
    // A funnel [s, t] shows the shared goals: nothing is hidden.
    expect(suppressSets(sets({ ...spec, 's,t': 40 }), 5).size).toBe(0);
  });

  it('hides a step that closes a cycle of funnels', () => {
    // Funnels [a, b], [b, c] and [c, a].
    const spec = {
      '': 100,
      a: 50,
      b: 50,
      c: 50,
      'a,b': 25,
      'b,c': 25,
      'a,c': 25,
    };
    expect(hiddenKeys(suppressSets(sets(spec), 5))).toEqual([
      ['b,c', 'complementary'],
    ]);
  });

  it('never hides a step nobody reached, and counts it as known', () => {
    // {a, b} is 0: shown as absent. 20 - 12 - 7 + 0 = 1 is told by the
    // total and the goals' own cells, which this rule cannot hide.
    expect(suppressSets(sets({ '': 20, a: 12, b: 7, 'a,b': 0 }), 5).size).toBe(
      0,
    );
    // Nobody reached a, b and c, which tells: 24 - 12 - 10 + 0 = 2
    // reached a only. {a, c} is hidden.
    expect(
      hiddenKeys(
        suppressSets(
          sets({
            '': 100,
            a: 24,
            b: 30,
            c: 30,
            'a,b': 12,
            'a,c': 10,
            'a,b,c': 0,
          }),
          5,
        ),
      ),
    ).toEqual([['a,c', 'complementary']]);
  });

  it('hides every step it can when the search runs out of steps', () => {
    const spec = sets({ '': 100, a: 50, b: 50, 'a,b': 25, 'a,b,c': 10, c: 40 });
    expect(suppressSets(spec, 5).size).toBe(0);
    expect(hiddenKeys(suppressSets(spec, 5, 1))).toEqual([
      ['a,b', 'complementary'],
      ['a,b,c', 'complementary'],
    ]);
  });

  it('stays within its budget under the configuration caps', () => {
    // 50 goals and 20 funnels of 6 steps that share many goals, over a
    // seeded population; the result must not come from the fallback.
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const goals = Array.from({ length: 50 }, (_, i) => `g${String(i)}`);
    const people = Array.from({ length: 2000 }, () => {
      const did = new Set<string>();
      for (const g of goals) if (next() < 0.35) did.add(g);
      return did;
    });
    const count = (ids: string[]) =>
      people.filter((p) => ids.every((g) => p.has(g))).length;
    const funnels = Array.from({ length: 20 }, (_, f) =>
      Array.from({ length: 6 }, (_, i) => goals[(f * 3 + i * 7) % 12] ?? ''),
    );
    const all: GoalSet[] = [
      { ids: [], visitors: people.length },
      ...goals.map((g) => ({ ids: [g], visitors: count([g]) })),
      ...funnels.flatMap((f) =>
        f.map((_, i) => ({
          ids: f.slice(0, i + 1),
          visitors: count(f.slice(0, i + 1)),
        })),
      ),
    ];
    const limited = suppressSets(all, 5);
    expect(limited).toEqual(suppressSets(all, 5, Infinity));
  });
});

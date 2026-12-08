import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { setKey, suppressSets } from './regions.js';
import type { GoalSet } from './regions.js';
import type { SuppressionReason } from './types.js';

interface Case {
  name: string;
  k: number;
  budget?: number;
  sets: GoalSet[];
  hidden: { ids: string[]; reason: SuppressionReason }[];
}

/** The shared cases every SDK runs (spec/conformance/goal-sets.json). */
const { cases } = JSON.parse(
  readFileSync(
    new URL('../../../../../spec/conformance/goal-sets.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

describe('suppressSets: the shared cases of decisions 0015 and 0020', () => {
  it('has cases for every rule', () => {
    for (const rule of ['gap', 'below k', 'meet', 'cycle', 'block', 'budget'])
      expect(cases.some((c) => c.name.startsWith(rule))).toBe(true);
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const got = suppressSets(c.sets, c.k, c.budget);
    expect([...got].sort(([a], [b]) => (a < b ? -1 : 1))).toEqual(
      c.hidden
        .map((h) => [setKey(h.ids), h.reason])
        .sort(([a = ''], [b = '']) => (a < b ? -1 : 1)),
    );
  });
});

describe('suppressSets: cost', () => {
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

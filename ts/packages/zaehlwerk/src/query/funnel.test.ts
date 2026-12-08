import { describe, expect, it } from 'vitest';
import type { DayGroup } from '../store/jobs-storage.js';
import {
  buildFunnelRows,
  definitionKey,
  funnelDefs,
  goalFilters,
  ratio,
  suppressSets,
} from './funnel.js';
import type { Goal, GoalSet } from './funnel.js';
import type { SuppressionReason } from './types.js';

/** Goal sets from a compact spec: `'a,b': 12` is the set {a, b} of 12. */
const sets = (spec: Record<string, number>, hidden: string[] = []): GoalSet[] =>
  Object.entries(spec).map(([ids, visitors]) => ({
    ids: ids.split(','),
    visitors,
    ...(hidden.includes(ids) ? { hidden: 'complementary' as const } : {}),
  }));
const hiddenKeys = (m: Map<string, SuppressionReason>) =>
  [...m].map(([key, reason]) => [key.split('\u0000').join(','), reason]);

describe('suppressSets', () => {
  it('hides a step whose drop-off from the step before is below k', () => {
    // 40 and 39 are each at least k, but show that one person stopped.
    expect(hiddenKeys(suppressSets(sets({ a: 40, 'a,b': 39 }), 5))).toEqual([
      ['a,b', 'complementary'],
    ]);
  });

  it('compares with every shown subset, not with a hidden one', () => {
    // {a,b} is hidden (2 below a); {a,b,c} is 8 below a: shown.
    expect(
      hiddenKeys(suppressSets(sets({ a: 20, 'a,b': 18, 'a,b,c': 12 }), 5)),
    ).toEqual([['a,b', 'complementary']]);
    // {a,b,c} is 3 below a: hidden as well.
    expect(
      hiddenKeys(suppressSets(sets({ a: 20, 'a,b': 18, 'a,b,c': 17 }), 5)),
    ).toEqual([
      ['a,b', 'complementary'],
      ['a,b,c', 'complementary'],
    ]);
  });

  it('closes the gap between two funnels that share steps', () => {
    // Funnels [a, b, c] and [a, c]: a∩c (9) and a∩b∩c (8) differ by one
    // person, who reached a and c but not b.
    const m = suppressSets(
      sets({ a: 30, b: 30, c: 30, 'a,b': 20, 'a,b,c': 8, 'a,c': 9 }),
      5,
    );
    expect(hiddenKeys(m)).toEqual([['a,b,c', 'complementary']]);
  });

  it('treats the same goals in another order as the same set', () => {
    // [a, b] and [b, a] reach one set; equal counts are no difference.
    const m = suppressSets(
      [
        { ids: ['a', 'b'], visitors: 12 },
        { ids: ['b', 'a'], visitors: 12 },
        ...sets({ a: 12, b: 20 }),
      ],
      5,
    );
    expect(m.size).toBe(0);
  });

  it('does not depend on the order of the sets', () => {
    const spec = sets({
      a: 25,
      b: 22,
      c: 19,
      'a,b': 17,
      'a,c': 15,
      'a,b,c': 12,
      'b,c': 13,
    });
    const once = hiddenKeys(suppressSets(spec, 5)).sort();
    for (let r = 0; r < 20; r++) {
      const shuffled = [...spec].sort(() => ((r * 7919) % 3) - 1);
      expect(hiddenKeys(suppressSets(shuffled.reverse(), 5)).sort()).toEqual(
        once,
      );
    }
  });

  it("keeps a goal's own state; a goal hidden elsewhere hides its set", () => {
    // Step 1 is the goal's own set: shown, it would reveal the cell the
    // breakdown hides. {a,b} then has no shown subset below 5 people away.
    const m = suppressSets(sets({ a: 9, b: 8, 'a,b': 8 }, ['a']), 5);
    expect(hiddenKeys(m)).toEqual([['a', 'complementary']]);
  });

  it('hides a set whose difference to a shown goal is below k', () => {
    // 9 started a trial, 7 of whom saw the pricing page: showing 7 would
    // tell that 2 people started one without it.
    expect(
      hiddenKeys(suppressSets(sets({ p: 12, t: 9, 'p,t': 7 }), 5)),
    ).toEqual([['p,t', 'complementary']]);
    expect(suppressSets(sets({ p: 12, t: 7, 'p,t': 7 }), 5).size).toBe(0);
  });

  it('hides sets below k', () => {
    expect(hiddenKeys(suppressSets(sets({ a: 12, 'a,b': 4 }), 5))).toEqual([
      ['a,b', 'below_k'],
    ]);
  });
});

describe('ratio', () => {
  it('rounds to four decimal places, half up', () => {
    expect(ratio(14, 20)).toBe(0.7);
    expect(ratio(1, 3)).toBe(0.3333);
    expect(ratio(2, 3)).toBe(0.6667);
    expect(ratio(1, 16)).toBe(0.0625);
    expect(ratio(1, 32)).toBe(0.0313);
    expect(ratio(3, 0)).toBeNull();
  });
});

describe('definitionKey', () => {
  it('is the first 16 hex of the SHA-256 of the canonical JSON of the goals', () => {
    // sha256('[{"route":"/a"},{"event":"b","prop":{"p":"v"}}]')
    expect(
      definitionKey([{ route: '/a' }, { event: 'b', prop: { p: 'v' } }]),
    ).toBe('ab472b4569011e56');
  });

  it('changes with the order or a definition of the steps', () => {
    const a: Goal = { event: 'a' };
    const b: Goal = { event: 'b' };
    expect(definitionKey([a, b])).not.toBe(definitionKey([b, a]));
    expect(definitionKey([a, b])).not.toBe(
      definitionKey([a, { event: 'b', prop: { p: 'v' } }]),
    );
  });
});

describe('goalFilters', () => {
  it('stands for the filter question of the goal', () => {
    expect(goalFilters({ route: '/x' })).toEqual({ route: ['/x'] });
    expect(goalFilters({ event: 'e', prop: { plan: 'pro' } })).toEqual({
      kind: ['event'],
      name: ['e'],
      'prop.plan': ['pro'],
    });
  });
});

const group = (
  over: Partial<DayGroup> & Pick<DayGroup, 'kind' | 'name'>,
): DayGroup => ({
  app: 'shop',
  props: '',
  referrer_host: '',
  country: '',
  device: 'desktop',
  visitor: 'v1',
  events: 1,
  ...over,
});

describe('buildFunnelRows', () => {
  const goals: Record<string, Goal> = {
    seen: { route: '/pricing' },
    paid: { event: 'plan.paid', prop: { plan: 'pro' } },
  };
  const [funnel] = funnelDefs(goals, { buy: ['seen', 'paid'] });
  const def = funnel?.def ?? '';

  it('counts per app the visitors who reached each step, in any order', () => {
    const rows = buildFunnelRows(
      [
        // v1 pays before seeing the page: the order is not checked.
        group({ kind: 'event', name: 'plan.paid', props: '{"plan":"pro"}' }),
        group({ kind: 'view', name: '/pricing' }),
        group({ kind: 'view', name: '/pricing', visitor: 'v2' }),
        // v3 pays for another plan, v4 pays without seeing the page.
        group({ kind: 'view', name: '/pricing', visitor: 'v3' }),
        group({
          kind: 'event',
          name: 'plan.paid',
          props: '{"plan":"team"}',
          visitor: 'v3',
        }),
        group({
          kind: 'event',
          name: 'plan.paid',
          props: '{"plan":"pro"}',
          visitor: 'v4',
        }),
        // Another app, and an event without a visitor.
        group({ kind: 'view', name: '/pricing', app: 'blog' }),
        group({ kind: 'view', name: '/pricing', visitor: null }),
      ],
      funnel === undefined ? [] : [funnel],
    );
    const pick = rows.map((r) => [
      r.app,
      r.grouping,
      r.name,
      r.props,
      r.visitors,
    ]);
    expect(pick).toEqual([
      ['shop', 'funnel', 'buy', `{"def":"${def}","step":"1"}`, 3],
      ['shop', 'funnel', 'buy', `{"def":"${def}","step":"2"}`, 1],
      ['blog', 'funnel', 'buy', `{"def":"${def}","step":"1"}`, 1],
    ]);
    expect(rows.every((r) => r.events === 0)).toBe(true);
  });

  it('stores no row for a step without visitors', () => {
    const rows = buildFunnelRows(
      [group({ kind: 'event', name: 'plan.paid', props: '{"plan":"pro"}' })],
      funnel === undefined ? [] : [funnel],
    );
    expect(rows).toEqual([]);
  });
});

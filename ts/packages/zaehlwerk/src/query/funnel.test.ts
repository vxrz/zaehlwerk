import { describe, expect, it } from 'vitest';
import type { DayGroup } from '../store/jobs-storage.js';
import {
  buildFunnelRows,
  definitionKey,
  funnelDefs,
  goalFilters,
  ratio,
  suppressSteps,
} from './funnel.js';
import type { Goal } from './funnel.js';
import type { SuppressionReason } from './types.js';

const none = (n: number) => Array.from({ length: n }, () => undefined);

describe('suppressSteps', () => {
  it('hides a step whose drop-off from the step before is below k', () => {
    // 40 and 39 are each at least k, but show that one person stopped.
    expect([...suppressSteps([40, 39], 5, none(2), none(2))]).toEqual([
      [1, 'complementary'],
    ]);
  });

  it('compares with the last shown step, not the hidden one', () => {
    // 20, 18 (hidden: 2 below 20), 12 (8 below 20: shown).
    expect([...suppressSteps([20, 18, 12], 5, none(3), none(3))]).toEqual([
      [1, 'complementary'],
    ]);
    // 20, 18 (hidden), 17 (3 below 20: hidden as well).
    expect([...suppressSteps([20, 18, 17], 5, none(3), none(3))]).toEqual([
      [1, 'complementary'],
      [2, 'complementary'],
    ]);
  });

  it('shows equal steps: no one dropped off', () => {
    expect(suppressSteps([12, 12, 12], 5, none(3), none(3)).size).toBe(0);
  });

  it('hides steps below k, and never lists a step without visitors', () => {
    expect([...suppressSteps([12, 4, 0], 5, none(3), none(3))]).toEqual([
      [1, 'below_k'],
    ]);
  });

  it("follows the suppression of the step's own goal", () => {
    const hidden: (SuppressionReason | undefined)[] = [
      'complementary',
      undefined,
    ];
    // Step 1 is the goal's own set: shown, it would reveal the cell the
    // breakdown hides. Step 2 then has no shown step before it.
    expect([...suppressSteps([9, 8], 5, hidden, [undefined, 8])]).toEqual([
      [0, 'complementary'],
    ]);
  });

  it('hides a step whose difference to a shown goal is below k', () => {
    // 9 started a trial, 7 of whom saw the pricing page: showing 7 would
    // tell that 2 people started one without it.
    expect([...suppressSteps([12, 7], 5, none(2), [12, 9])]).toEqual([
      [1, 'complementary'],
    ]);
    expect(suppressSteps([12, 7], 5, none(2), [12, 7]).size).toBe(0);
    expect(suppressSteps([12, 7], 5, none(2), [12, 12]).size).toBe(0);
  });

  it('never leaves a difference below k between shown sets (random funnels)', () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let run = 0; run < 2000; run++) {
      const k = 2 + rand(6);
      const n = 2 + rand(5);
      const counts = [rand(40)];
      for (let i = 1; i < n; i++)
        counts.push(Math.max(0, (counts[i - 1] ?? 0) - rand(9)));
      const goals = counts.map((c) => c + rand(9));
      const goalHidden = goals.map((g) =>
        rand(5) === 0
          ? ('complementary' as const)
          : g < k
            ? 'below_k'
            : undefined,
      );
      const goalShown = goals.map((g, i) =>
        goalHidden[i] === undefined ? g : undefined,
      );
      const hidden = suppressSteps(counts, k, goalHidden, goalShown);
      const shown = counts
        .map((c, i) => ({ c, i }))
        .filter(({ c, i }) => c > 0 && !hidden.has(i));
      const ok = (d: number) => d === 0 || d >= k;
      for (const [j, { c, i }] of shown.entries()) {
        expect(c).toBeGreaterThanOrEqual(k);
        for (const prev of shown.slice(0, j)) expect(ok(prev.c - c)).toBe(true);
        for (let g = 0; g <= i; g++) {
          const shownGoal = goalShown[g];
          if (shownGoal !== undefined) expect(ok(shownGoal - c)).toBe(true);
        }
        expect(goalHidden[i]).toBeUndefined();
      }
    }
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

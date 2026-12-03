import { describe, expect, it } from 'vitest';
import { suppress } from './suppress.js';
import type { Cell } from './suppress.js';
import type { SuppressionReason } from './types.js';

const cell = (values: string[], visitors: number, events = visitors): Cell => ({
  values,
  visitors,
  events,
});

const reasons = (cells: Cell[], k: number): Record<string, SuppressionReason> =>
  Object.fromEntries(
    [...suppress(cells, k)].map(([i, r]) => [
      cells[i]?.values.join('|') ?? '',
      r,
    ]),
  );

describe('suppress', () => {
  it('hides the cell below k and the next smallest (the Z05 case)', () => {
    const cells = [
      cell(['/processes'], 20),
      cell(['/monitors'], 12),
      cell(['/settings'], 8),
      cell(['/audit'], 3),
    ];
    expect(reasons(cells, 5)).toEqual({
      '/audit': 'below_k',
      '/settings': 'complementary',
    });
  });

  it('adds nothing when two cells are already below k', () => {
    const cells = [
      cell(['a'], 20),
      cell(['b'], 9),
      cell(['c'], 2),
      cell(['d'], 4),
    ];
    expect(reasons(cells, 5)).toEqual({ c: 'below_k', d: 'below_k' });
  });

  it('suppresses nothing when k is 1', () => {
    expect(suppress([cell(['a'], 1), cell(['b'], 0)], 1).size).toBe(0);
  });

  it('suppresses a lone cell below k without a partner', () => {
    expect(reasons([cell([], 3)], 5)).toEqual({ '': 'below_k' });
  });

  it('breaks ties by events, then by values', () => {
    const cells = [
      cell(['a'], 2),
      cell(['c'], 7, 9),
      cell(['b'], 7, 9),
      cell(['d'], 7, 8),
    ];
    expect(reasons(cells, 5)).toEqual({ a: 'below_k', d: 'complementary' });
    const tie = [cell(['a'], 2), cell(['c'], 7), cell(['b'], 7)];
    expect(reasons(tie, 5)).toEqual({ a: 'below_k', b: 'complementary' });
  });

  it('treats unknown visitors as zero', () => {
    const cells: Cell[] = [
      cell(['a'], 9),
      { values: ['b'], visitors: null, events: 40 },
    ];
    expect(reasons(cells, 5)).toEqual({ b: 'below_k', a: 'complementary' });
  });

  it('covers every row and column of a two-dimensional table', () => {
    // device x route; (mobile, /audit) is below k.
    const cells = [
      cell(['desktop', '/processes'], 30),
      cell(['desktop', '/audit'], 9),
      cell(['mobile', '/processes'], 10),
      cell(['mobile', '/audit'], 2),
      cell(['tablet', '/processes'], 6),
      cell(['tablet', '/audit'], 7),
    ];
    const r = reasons(cells, 5);
    expect(r['mobile|/audit']).toBe('below_k');
    // Every row and column holds zero or at least two hidden cells.
    for (const d of [0, 1]) {
      const groups = new Map<string, number>();
      cells.forEach((c) => {
        const key = c.values[d] ?? '';
        const hidden = r[c.values.join('|')] === undefined ? 0 : 1;
        groups.set(key, (groups.get(key) ?? 0) + hidden);
      });
      for (const n of groups.values()) expect(n === 0 || n >= 2).toBe(true);
    }
    expect(Object.keys(r).length).toBeGreaterThanOrEqual(4);
  });

  it('keeps the reasons given as initial and only adds complementary', () => {
    const cells = [cell(['a'], 0, 5), cell(['b'], 0, 3), cell(['c'], 0, 1)];
    const out = suppress(cells, 5, new Map([[0, 'below_k']]));
    expect([...out]).toEqual([
      [0, 'below_k'],
      [2, 'complementary'],
    ]);
  });
});

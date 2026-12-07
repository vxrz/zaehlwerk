import { describe, expect, it } from 'vitest';
import { compareBytes, compareMembers, suppress } from './suppress.js';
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
  const named = (cells: Cell[], k: number, exempt: number[]) =>
    Object.fromEntries(
      [...suppress(cells, k, undefined, [], new Set(exempt))].map(([i, r]) => [
        cells[i]?.values.join('|') ?? '',
        r,
      ]),
    );

  it('never hides a cell with no person behind it below k', () => {
    const cells = [cell(['job'], 0, 40), cell(['a'], 20), cell(['b'], 12)];
    expect(named(cells, 5, [0])).toEqual({});
    expect(named(cells, 1, [0])).toEqual({});
  });

  it('picks another cell than one with no person behind it to protect a hidden one', () => {
    const cells = [
      cell(['job'], 0, 2),
      cell(['a'], 20),
      cell(['b'], 7),
      cell(['c'], 2),
    ];
    // Without the exemption the job row would be below k and hidden itself.
    expect(named(cells, 5, [0])).toEqual({ c: 'below_k', b: 'complementary' });
  });

  it('hides a cell with no person behind it when nothing else can protect the hidden one', () => {
    const cells = [cell(['job'], 0, 9), cell(['c'], 2)];
    expect(named(cells, 5, [0])).toEqual({
      c: 'below_k',
      job: 'complementary',
    });
  });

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

  it('covers lines along each dimension of a three-dimensional table', () => {
    // device x route x trigger; only (mobile, /a, x) is below k.
    const cells = [
      cell(['desktop', '/a', 'x'], 30),
      cell(['mobile', '/a', 'x'], 2),
      cell(['desktop', '/a', 'y'], 20),
      cell(['mobile', '/a', 'y'], 9),
      cell(['desktop', '/b', 'x'], 40),
      cell(['mobile', '/b', 'x'], 8),
    ];
    const r = suppress(cells, 5);
    for (let d = 0; d < 3; d++) {
      const groups = new Map<string, number[]>();
      cells.forEach((c, i) => {
        const key = c.values.filter((_, j) => j !== d).join('|');
        groups.set(key, [...(groups.get(key) ?? []), i]);
      });
      // A line of one cell has no partner to hide.
      for (const line of groups.values()) {
        if (line.length < 2) continue;
        const n = line.filter((i) => r.has(i)).length;
        expect(n === 0 || n >= 2).toBe(true);
      }
    }
    expect(r.get(1)).toBe('below_k');
  });

  it('keeps the reasons given as initial and only adds complementary', () => {
    const cells = [cell(['a'], 0, 5), cell(['b'], 0, 3), cell(['c'], 0, 1)];
    const out = suppress(cells, 5, new Map([[0, 'below_k']]));
    expect([...out]).toEqual([
      [0, 'below_k'],
      [2, 'complementary'],
    ]);
  });

  it('breaks a tie in UTF-8 byte order, not UTF-16 order', () => {
    // U+1F600 is UTF-16 D83D DE00 but UTF-8 F0 9F 98 80; U+FF01 is
    // UTF-16 FF01 but UTF-8 EF BC 81. UTF-16 order puts the emoji first,
    // byte order puts U+FF01 first.
    const cells = [
      cell(['/big'], 20),
      cell(['/\u{1F600}'], 8),
      cell(['/\uFF01'], 8),
      cell(['/small'], 3),
    ];
    expect(reasons(cells, 5)).toEqual({
      '/small': 'below_k',
      '/\uFF01': 'complementary',
    });
  });
});

describe('compareBytes and compareMembers', () => {
  it('orders strings by their UTF-8 bytes', () => {
    expect(compareBytes('\u{1F600}', '\uFF01')).toBeGreaterThan(0);
    expect(compareBytes('\uFF01', '\u{1F600}')).toBeLessThan(0);
    expect(compareBytes('a', 'a')).toBe(0);
    expect(compareBytes('a', 'ab')).toBeLessThan(0);
  });

  it('compares member by member, a shorter prefix first', () => {
    expect(compareMembers(['a'], ['a', ''])).toBeLessThan(0);
    expect(compareMembers(['a', 'z'], ['b', 'a'])).toBeLessThan(0);
    // The first members decide: 'ab' > 'a', whatever follows.
    expect(compareMembers(['ab', 'a'], ['a', 'z'])).toBeGreaterThan(0);
    expect(compareMembers(['x', 'y'], ['x', 'y'])).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import type { StatsAnswer } from '../api/types.js';
import type { Num } from '../ui/base.js';
import {
  Cells,
  changeCell,
  changeOf,
  dayList,
  formatChange,
  kindFilters,
  peopleMetric,
  question,
} from './shared.js';

const answer = (over: Partial<StatsAnswer>): StatsAnswer => ({
  profile: 'internal-betrvg',
  k: 5,
  rows: [],
  suppressed: [],
  partial: [],
  ...over,
});

describe('kindFilters', () => {
  it('adds the kind', () => {
    expect(kindFilters({ device: 'mobile' }, 'view')).toEqual({
      device: 'mobile',
      kind: 'view',
    });
    expect(kindFilters({}, 'event')).toEqual({ kind: 'event' });
  });

  it('never sends route with kind: a route is a view, and has no events', () => {
    expect(kindFilters({ route: '/a' }, 'view')).toEqual({ route: '/a' });
    expect(kindFilters({ route: '/a' }, 'event')).toBeUndefined();
  });
});

describe('questions', () => {
  it('lists the days of a period, and counts visitors for one day only', () => {
    expect(dayList({ from: '2026-02-27', to: '2026-03-02' })).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
    expect(peopleMetric({ from: '2026-12-02', to: '2026-12-02' })).toBe(
      'visitors',
    );
    expect(peopleMetric({ from: '2026-12-01', to: '2026-12-02' })).toBe(
      'visitor_days',
    );
  });

  it('leaves out what is not set', () => {
    expect(
      question(['events'], { from: 'a', to: 'b' }, { filters: {} }),
    ).toEqual({ metrics: ['events'], period: { from: 'a', to: 'b' } });
  });
});

describe('Cells', () => {
  it('reads a hidden number with its reason, never as zero', () => {
    const cells = new Cells(
      answer({
        rows: [
          { route: '/a', events: 7 },
          { route: '/b', events: null },
        ],
        suppressed: [{ cell: { route: '/b' }, reason: 'complementary' }],
      }),
      ['route'],
    );
    const [a, b] = cells.rows('route', ['events'], 'unset');
    expect(a?.values['events']).toEqual({ hidden: false, value: 7 });
    expect(b?.values['events']).toEqual({
      hidden: true,
      reason: 'complementary',
    });
  });

  it('marks a partial cell, and takes the total from the answer', () => {
    const cells = new Cells(
      answer({
        rows: [{ events: 9 }],
        partial: [{ cell: {} }],
      }),
    );
    expect(cells.total('events')).toEqual({
      hidden: false,
      value: 9,
      partial: true,
    });
  });

  it('reads no row as a visible 0, which is no events and not a hidden number', () => {
    expect(new Cells(answer({})).total('events')).toEqual({
      hidden: false,
      value: 0,
    });
    expect(new Cells(answer({})).shape('events')).toBe('empty');
  });

  it('builds a series by day: a hidden day stays hidden, a day without a row is 0', () => {
    const cells = new Cells(
      answer({
        rows: [
          { bucket: '2026-11-01T00:00:00Z', events: 3 },
          { bucket: '2026-11-03T00:00:00Z', events: null },
        ],
        suppressed: [
          { cell: { bucket: '2026-11-03T00:00:00Z' }, reason: 'below_k' },
        ],
      }),
    );
    expect(
      cells.series('events', ['2026-11-01', '2026-11-02', '2026-11-03']),
    ).toEqual([
      { at: '2026-11-01', value: { hidden: false, value: 3 } },
      { at: '2026-11-02', value: { hidden: false, value: 0 } },
      { at: '2026-11-03', value: { hidden: true, reason: 'below_k' } },
    ]);
  });

  it('tells nothing, only hidden numbers and data apart', () => {
    const rows = (v: number | null) =>
      new Cells(answer({ rows: [{ events: v }] })).shape('events');
    expect(rows(null)).toBe('all-hidden');
    expect(rows(1)).toBe('data');
  });

  it('treats a null the answer does not list as hidden, not as zero', () => {
    const cells = new Cells(answer({ rows: [{ events: null }] }));
    expect(cells.total('events')).toEqual({
      hidden: true,
      reason: 'complementary',
    });
  });
});

describe('change', () => {
  const v = (value: number, partial = false) =>
    partial
      ? ({ hidden: false, value, partial } as const)
      : ({ hidden: false, value } as const);
  const hidden = { hidden: true, reason: 'below_k' } as const;

  it('is the only arithmetic: relative to the previous period', () => {
    expect(changeOf(v(120), v(100))).toBeCloseTo(0.2);
    expect(changeOf(v(80), v(100))).toBeCloseTo(-0.2);
  });

  it.each([
    ['hidden now', hidden, v(1)],
    ['hidden before', v(1), hidden],
    ['partial now', v(1, true), v(1)],
    ['partial before', v(1), v(1, true)],
    ['nothing before', v(1), v(0)],
    ['not asked', undefined, v(1)],
  ])('is "–" when %s', (_, a, b) => {
    expect(changeOf(a, b)).toBeUndefined();
  });

  it('gives the reason for "–"', () => {
    const tr = (k: string) => k;
    const cell = (a: Num, b: Num) => changeCell('en', tr, a, b);
    expect(cell(hidden, v(1))).toEqual({ text: '–', hint: 'change_hidden' });
    expect(cell(v(1, true), v(1))).toEqual({
      text: '–',
      hint: 'change_partial',
    });
    expect(cell(v(1), v(0))).toEqual({ text: '–', hint: 'change_zero' });
    expect(cell(v(12), v(10))).toEqual({ text: '↑ +20%' });
  });

  it('formats an arrow that follows the rounded value', () => {
    expect(formatChange('en', 0.184)).toBe('↑ +18%');
    expect(formatChange('en', -0.031)).toBe('↓ -3%');
    expect(formatChange('en', 0.002)).toBe('0%');
  });
});

describe('the day so far (decision 0013)', () => {
  const partial_day = { day: '2026-12-03', through: '2026-12-03T10:00:00Z' };

  it('reads visitors of a listed partial_day row as hidden for that reason', () => {
    const cells = new Cells(
      answer({
        partial_day,
        rows: [{ events: 7, visitors: null }],
        suppressed: [{ cell: {}, reason: 'partial_day' }],
      }),
    );
    expect(cells.total('events')).toEqual({ hidden: false, value: 7 });
    expect(cells.total('visitors')).toEqual({
      hidden: true,
      reason: 'partial_day',
    });
    // A card of nothing but today's visitors is a number to explain, not
    // an "all hidden" card.
    expect(cells.shape('visitors')).toBe('data');
  });

  it('names the reason under hide too, where nothing is listed', () => {
    const cells = new Cells(
      answer({
        suppressed_rows: 'hide',
        partial_day,
        rows: [{ events: 7, visitors: null }],
      }),
    );
    expect(cells.total('visitors')).toEqual({
      hidden: true,
      reason: 'partial_day',
    });
    // The same null without a partial day is left out, never a reason.
    const plain = new Cells(
      answer({
        suppressed_rows: 'hide',
        rows: [{ events: 7, visitors: null }],
      }),
    );
    expect(plain.total('visitors')).toEqual({
      hidden: true,
      reason: 'missing',
    });
  });

  it('keeps below k as below k, and leaves other days and hours alone', () => {
    const cells = new Cells(
      answer({
        partial_day,
        rows: [
          { route: '/a', events: null, visitors: null },
          { route: '/b', events: 3, visitors: null },
        ],
        suppressed: [
          { cell: { route: '/a' }, reason: 'below_k' },
          { cell: { route: '/b' }, reason: 'partial_day' },
        ],
      }),
      ['route'],
    );
    const [a, b] = cells.rows('route', ['events', 'visitors'], '');
    expect(a?.values['visitors']).toEqual({ hidden: true, reason: 'below_k' });
    expect(b?.values['visitors']).toEqual({
      hidden: true,
      reason: 'partial_day',
    });
    const days = new Cells(
      answer({
        partial_day,
        rows: [
          { bucket: '2026-12-02T00:00:00Z', visitors: 9 },
          { bucket: '2026-12-03T00:00:00Z', visitors: null },
        ],
        suppressed: [
          { cell: { bucket: '2026-12-03T00:00:00Z' }, reason: 'partial_day' },
        ],
      }),
    ).series('visitors', ['2026-12-02', '2026-12-03']);
    expect(days.map((p) => p.value)).toEqual([
      { hidden: false, value: 9 },
      { hidden: true, reason: 'partial_day' },
    ]);
  });
});

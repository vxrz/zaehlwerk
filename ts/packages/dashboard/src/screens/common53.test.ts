import { describe, expect, it } from 'vitest';
import type { StatsAnswer } from '../api/types.js';
import { describeQuestion } from './access-log.js';
import { breakdownOf, breakdownState, numOf, totalOf } from './common53.js';
import { t53 } from './texts53.js';
import { answer } from './fakes53.js';

describe('numOf', () => {
  const a: StatsAnswer = answer(
    [
      { d: 'a', events: 5 },
      { d: 'b', events: null },
      { d: 'c', events: 9 },
    ],
    [{ cell: { d: 'b' }, reason: 'complementary' }],
    [{ cell: { d: 'c' } }],
  );
  it('gives a value, a partial value, or a hidden value with its reason', () => {
    expect(numOf(a, { d: 'a' }, 5)).toEqual({ hidden: false, value: 5 });
    expect(numOf(a, { d: 'c' }, 9)).toEqual({
      hidden: false,
      value: 9,
      partial: true,
    });
    expect(numOf(a, { d: 'b' }, null)).toEqual({
      hidden: true,
      reason: 'complementary',
    });
  });
  it('never turns a missing value into zero', () => {
    expect(numOf(a, { d: 'x' }, null)).toEqual({
      hidden: true,
      reason: 'complementary',
    });
    expect(numOf(a, { d: 'x' }, undefined)).toMatchObject({ hidden: true });
  });
});

describe('breakdown', () => {
  it('takes the total from its own answer and never adds the rows', () => {
    const rows = answer([
      { d: 'a', events: 1 },
      { d: 'b', events: 2 },
    ]);
    const b = breakdownOf(
      rows,
      answer([{ events: 100 }]),
      'd',
      ['events'],
      (v) => v,
    );
    expect(b.total).toEqual({ hidden: false, value: 100 });
    expect(b.rows.map((r) => r.key)).toEqual(['a', 'b']);
    expect(breakdownState(b, 'events')).toBe('ready');
  });
  it('has no total when the total answer has no cell', () => {
    expect(totalOf(answer([]), 'events')).toBeUndefined();
  });
  it('is empty with no rows and all hidden when every row is hidden', () => {
    const none = breakdownOf(answer([]), answer([]), 'd', ['events'], (v) => v);
    expect(breakdownState(none, 'events')).toBe('empty-period');
    const hidden = breakdownOf(
      answer(
        [{ d: 'a', events: null }],
        [{ cell: { d: 'a' }, reason: 'below_k' }],
      ),
      answer([]),
      'd',
      ['events'],
      (v) => v,
    );
    expect(breakdownState(hidden, 'events')).toBe('all-hidden');
  });
});

describe('describeQuestion', () => {
  const stats = (q: unknown) => JSON.stringify(q);
  const period = { from: '2026-11-03', to: '2026-12-02' };

  it('writes a stats shape in English and German', () => {
    const q = stats({ metrics: ['events'], dimensions: ['route'], period });
    expect(describeQuestion('en', 'stats', q)).toBe('Views by page, 30 days');
    expect(describeQuestion('de', 'stats', q)).toBe(
      'Aufrufe nach Seite, 30 Tage',
    );
  });
  it('says events, not views, when no route is involved', () => {
    expect(
      describeQuestion(
        'en',
        'stats',
        stats({ metrics: ['events'], dimensions: ['name'], period }),
      ),
    ).toBe('Events by event name, 30 days');
  });
  it('reads a period given as Nd, a single day and hours', () => {
    expect(
      describeQuestion(
        'en',
        'stats',
        stats({ metrics: ['visitors'], period: '7d' }),
      ),
    ).toBe('Visitors, 7 days');
    expect(
      describeQuestion(
        'en',
        'stats',
        stats({
          metrics: ['events'],
          granularity: 'hour',
          period: { from: '2026-12-02', to: '2026-12-02' },
        }),
      ),
    ).toBe('Events, 1 day, per hour');
  });
  it('lists filters and props', () => {
    expect(
      describeQuestion(
        'de',
        'stats',
        stats({
          metrics: ['events'],
          dimensions: ['prop.trigger'],
          filters: { device: ['mobile'] },
          period,
        }),
      ),
    ).toBe('Ereignisse nach Eigenschaft trigger, 30 Tage, nur Gerät: mobile');
  });
  it('writes the access-log reads', () => {
    expect(describeQuestion('en', 'access_log', '{"format":"csv"}')).toBe(
      'Exported the access log',
    );
    expect(describeQuestion('en', 'access_log', '{"limit":5}')).toBe(
      'Read the access log',
    );
  });
  it('does not fail on text it cannot read', () => {
    for (const text of ['', 'nope', 'null', '[]', '{"metrics":[]}'])
      expect(describeQuestion('en', 'stats', text)).toBe(
        t53('en', 'q_unreadable'),
      );
  });
});

describe('texts53', () => {
  it('has the same keys and placeholders in both languages', () => {
    // t53 is typed over one key set; here the placeholders of each pair match.
    const keys = ['q_by', 'q_only', 'unused_title', 'al_loaded'] as const;
    for (const k of keys) {
      const placeholders = (l: 'en' | 'de') =>
        [
          ...t53(l, k, { n: 2, what: '{what}', dims: '{dims}' }).matchAll(
            /\{(\w+)\}/g,
          ),
        ]
          .map((m) => m[1])
          .sort();
      expect(placeholders('de')).toEqual(placeholders('en'));
    }
    expect(t53('en', 'al_loaded', { n: 1 })).toBe('1 more entry loaded.');
    expect(t53('de', 'al_loaded', { n: 3 })).toBe(
      '3 weitere Einträge geladen.',
    );
  });
});

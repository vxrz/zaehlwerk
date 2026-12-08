import { describe, expect, it } from 'vitest';
import { parseChart } from './question.js';

// 2026-12-08 12:00 UTC
const NOW = Date.parse('2026-12-08T12:00:00Z');
const period = { from: '2026-11-01', to: '2026-11-30' };

describe('parseChart', () => {
  it('reads a number from JSON text', () => {
    const spec = parseChart(
      'number',
      JSON.stringify({ metrics: ['events'], period }),
      NOW,
    );
    expect(spec).toEqual({
      type: 'number',
      question: { metrics: ['events'], period },
    });
  });

  it('reads an object, with filters as plain strings or one-value lists', () => {
    const spec = parseChart(
      'bars',
      {
        metrics: ['events', 'visitor_days'],
        dimensions: ['route'],
        filters: { device: ['mobile'], country: 'DE' },
        period,
      },
      NOW,
    );
    expect(spec?.question.filters).toEqual({ device: 'mobile', country: 'DE' });
  });

  it('resolves "<N>d" like the API: N whole days ending yesterday', () => {
    const spec = parseChart(
      'number',
      { metrics: ['events'], period: '30d' },
      NOW,
    );
    expect(spec?.question.period).toEqual({
      from: '2026-11-08',
      to: '2026-12-07',
    });
  });

  it('reads "<from>..<to>"', () => {
    const spec = parseChart(
      'number',
      { metrics: ['events'], period: '2026-11-01..2026-11-30' },
      NOW,
    );
    expect(spec?.question.period).toEqual(period);
  });

  it('sets the day granularity of a line', () => {
    const spec = parseChart('line', { metrics: ['visitors'], period }, NOW);
    expect(spec?.question.granularity).toBe('day');
  });

  it.each([
    ['an unknown type', 'pie', { metrics: ['events'], period }],
    ['text that is not JSON', 'number', '{metrics'],
    ['an array', 'number', []],
    ['an unknown key', 'number', { metrics: ['events'], period, limit: 5 }],
    ['an unknown metric', 'number', { metrics: ['sessions'], period }],
    ['no metrics', 'number', { metrics: [], period }],
    ['no period', 'number', { metrics: ['events'] }],
    [
      'a period that ends before it starts',
      'number',
      { metrics: ['events'], period: { from: '2026-11-30', to: '2026-11-01' } },
    ],
    [
      'a day that does not exist',
      'number',
      { metrics: ['events'], period: { from: '2026-02-30', to: '2026-03-01' } },
    ],
    ['"0d"', 'number', { metrics: ['events'], period: '0d' }],
    [
      'a filter with two values',
      'number',
      { metrics: ['events'], period, filters: { route: ['/a', '/b'] } },
    ],
    [
      'a dimension on a number',
      'number',
      { metrics: ['events'], dimensions: ['route'], period },
    ],
    [
      'two metrics on a line',
      'line',
      { metrics: ['events', 'visitors'], period },
    ],
    ['visitor-days on a line', 'line', { metrics: ['visitor_days'], period }],
    [
      'an hourly line',
      'line',
      { metrics: ['events'], granularity: 'hour', period },
    ],
    [
      'a granularity on bars',
      'bars',
      {
        metrics: ['events'],
        dimensions: ['route'],
        granularity: 'day',
        period,
      },
    ],
    ['bars without a dimension', 'bars', { metrics: ['events'], period }],
    [
      'bars by two dimensions',
      'bars',
      { metrics: ['events'], dimensions: ['route', 'device'], period },
    ],
    [
      'segments of visitor-days (they do not add up)',
      'segments',
      { metrics: ['visitor_days'], dimensions: ['device'], period },
    ],
  ])('refuses %s', (_name, type, question) => {
    expect(parseChart(type, question, NOW)).toBeUndefined();
  });
});

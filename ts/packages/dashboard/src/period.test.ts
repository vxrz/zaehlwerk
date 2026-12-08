import { describe, expect, it } from 'vitest';
import {
  checkCustom,
  comparisonFor,
  days,
  isEmpty,
  previous,
  resolve,
} from './period.js';

const at = (d: string) => Date.parse(`${d}T13:45:00Z`);
const META = { retention: { rollup_day_months: 25 }, max_period_days: 366 };

describe('resolve', () => {
  const now = at('2026-12-03');
  it('ends presets yesterday, like the API', () => {
    expect(resolve({ preset: '7d' }, now)).toEqual({
      from: '2026-11-26',
      to: '2026-12-02',
    });
    expect(resolve({ preset: '30d' }, now)).toEqual({
      from: '2026-11-03',
      to: '2026-12-02',
    });
    expect(days(resolve({ preset: '90d' }, now))).toBe(90);
  });
  it('resolves month and last-month', () => {
    expect(resolve({ preset: 'month' }, now)).toEqual({
      from: '2026-12-01',
      to: '2026-12-02',
    });
    expect(resolve({ preset: 'last-month' }, now)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(resolve({ preset: 'last-month' }, at('2026-01-15'))).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });
  it('returns a custom range as given', () => {
    expect(resolve({ from: '2026-01-01', to: '2026-01-31' }, now)).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    });
  });
  it('is empty for month on the 1st', () => {
    expect(isEmpty(resolve({ preset: 'month' }, at('2026-12-01')))).toBe(true);
  });
});

describe('last-month edge cases', () => {
  it('covers 29 days in a leap-year February, with its previous range', () => {
    const now = at('2028-03-10');
    expect(resolve({ preset: 'last-month' }, now)).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(previous({ preset: 'last-month' }, now)).toEqual({
      range: { from: '2028-01-01', to: '2028-01-29' },
      month: '2028-01',
    });
  });
  it('is December of the year before on 1 January', () => {
    const now = at('2027-01-01');
    expect(resolve({ preset: 'last-month' }, now)).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(previous({ preset: 'last-month' }, now)).toEqual({
      range: { from: '2026-11-01', to: '2026-11-30' },
      month: '2026-11',
    });
  });
});

describe('previous', () => {
  const now = at('2026-12-03');
  it('has the same length and ends the day before', () => {
    expect(previous({ preset: '7d' }, now).range).toEqual({
      from: '2026-11-19',
      to: '2026-11-25',
    });
    expect(
      previous({ from: '2026-11-10', to: '2026-11-19' }, now).range,
    ).toEqual({
      from: '2026-10-31',
      to: '2026-11-09',
    });
  });
  it('aligns months by day of the month and names the month', () => {
    expect(previous({ preset: 'month' }, now)).toEqual({
      range: { from: '2026-11-01', to: '2026-11-02' },
      month: '2026-11',
    });
    expect(previous({ preset: 'last-month' }, now)).toEqual({
      range: { from: '2026-10-01', to: '2026-10-30' },
      month: '2026-10',
    });
  });
  it('caps a longer month at the end of a shorter one', () => {
    // 31 days of March against February's 28.
    expect(previous({ preset: 'last-month' }, at('2026-04-10')).range).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });
});

describe('comparisonFor', () => {
  it('is on within the rollup retention', () => {
    const r = comparisonFor({ preset: '30d' }, META, at('2026-12-03'));
    expect(r).toMatchObject({ on: true });
  });
  it('is off beyond the rollup retention', () => {
    const r = comparisonFor(
      { from: '2024-11-20', to: '2024-12-20' },
      META,
      at('2026-12-03'),
    );
    expect(r).toEqual({ on: false, reason: 'retention' });
  });
  it('is off when the current period has no closed day', () => {
    expect(comparisonFor({ preset: 'month' }, META, at('2026-12-01'))).toEqual({
      on: false,
      reason: 'no-days',
    });
  });
  it('turns off exactly where the previous period starts before the cutoff', () => {
    const now = at('2026-12-03'); // cutoff 2024-11-03
    const ok = comparisonFor(
      { from: '2024-11-13', to: '2024-11-22' },
      META,
      now,
    );
    const off = comparisonFor(
      { from: '2024-11-12', to: '2024-11-21' },
      META,
      now,
    );
    expect(ok.on).toBe(true);
    expect(off.on).toBe(false);
  });
});

describe('retention cut-off at month ends', () => {
  // 31 Dec 2026 minus 25 months clamps to 30 Nov 2024 (the server's rule),
  // where setUTCMonth would overflow to 1 Dec 2024.
  const now = at('2026-12-31');
  it('keeps 30 Nov 2024 and refuses 29 Nov', () => {
    const ok = checkCustom({ from: '2024-11-30', to: '2024-12-05' }, META, now);
    const off = checkCustom(
      { from: '2024-11-29', to: '2024-12-05' },
      META,
      now,
    );
    expect(ok).toBeUndefined();
    expect(off).toBe('beyond what is kept');
  });
  it('compares against the same cut-off', () => {
    // previous of 2024-12-10..2024-12-20 (11 days) starts 2024-11-29
    expect(
      comparisonFor({ from: '2024-12-10', to: '2024-12-20' }, META, now).on,
    ).toBe(false);
    // previous of 2024-12-10..2024-12-19 (10 days) starts 2024-11-30
    expect(
      comparisonFor({ from: '2024-12-10', to: '2024-12-19' }, META, now).on,
    ).toBe(true);
  });
  it('clamps on 29 Feb', () => {
    // 29 Feb 2028 minus 12 months is 28 Feb 2027 (not 1 Mar).
    const leap = { retention: { rollup_day_months: 12 }, max_period_days: 366 };
    const n = at('2028-02-29');
    expect(
      checkCustom({ from: '2027-02-28', to: '2027-03-05' }, leap, n),
    ).toBeUndefined();
    expect(checkCustom({ from: '2027-02-27', to: '2027-03-05' }, leap, n)).toBe(
      'beyond what is kept',
    );
  });
});

describe('checkCustom', () => {
  const now = at('2026-12-03');
  it('accepts a range inside the limits', () => {
    expect(
      checkCustom({ from: '2026-11-01', to: '2026-11-30' }, META, now),
    ).toBeUndefined();
  });
  it.each([
    [{ from: '2026-13-01', to: '2026-13-02' }, 'not a date'],
    [{ from: '2026-11-05', to: '2026-11-01' }, 'the end is before the start'],
    [{ from: '2026-11-05', to: '2026-12-03' }, 'today is not closed yet'],
    [{ from: '2025-01-01', to: '2026-12-02' }, 'longer than 366 days'],
    [{ from: '2024-01-01', to: '2024-01-31' }, 'beyond what is kept'],
  ])('refuses %j', (range, why) => {
    expect(checkCustom(range, META, now)).toBe(why);
  });
});

describe('today', () => {
  const now = at('2026-12-03');
  it('is the one preset that includes today', () => {
    expect(resolve({ preset: 'today' }, now)).toEqual({
      from: '2026-12-03',
      to: '2026-12-03',
    });
    expect(isEmpty(resolve({ preset: 'today' }, now))).toBe(false);
    // Every other preset still ends yesterday.
    expect(resolve({ preset: '7d' }, now).to).toBe('2026-12-02');
  });
  it('has no comparison: part of a day is not set against a whole one', () => {
    expect(comparisonFor({ preset: 'today' }, META, now)).toEqual({
      on: false,
      reason: 'today',
    });
  });
  it('is not a custom range: a typed date today is still refused', () => {
    expect(
      checkCustom({ from: '2026-12-03', to: '2026-12-03' }, META, now),
    ).toBe('today is not closed yet');
  });
});

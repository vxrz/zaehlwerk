import { describe, expect, it } from 'vitest';
import { MAX_MEMBERS, fitsMembers, memberCount, roomFor } from './members.js';
import type { StatsQuestion } from './types.js';

const P = { from: '2026-11-26', to: '2026-12-02' };
const q = (
  dimensions: string[],
  filters: Record<string, string> = {},
): StatsQuestion => ({ metrics: ['events'], dimensions, filters, period: P });

// The questions the core's own probe showed refused or accepted.
describe('memberCount', () => {
  it.each([
    [
      'route list, 3 filters',
      q(['route'], { device: 'd', country: 'DE', referrer_host: 'x' }),
      5,
    ],
    [
      'route list, 2 filters',
      q(['route'], { device: 'd', referrer_host: 'x' }),
      4,
    ],
    [
      'events list, 3 filters',
      q(['name'], {
        kind: 'event',
        device: 'd',
        country: 'DE',
        referrer_host: 'x',
      }),
      5,
    ],
    [
      'events list, 2 filters',
      q(['name'], { kind: 'event', device: 'd', referrer_host: 'x' }),
      4,
    ],
    [
      'event prop, 2 filters',
      q(['prop.trigger'], {
        kind: 'event',
        name: 'e',
        device: 'd',
        referrer_host: 'x',
      }),
      5,
    ],
    [
      'event prop, 1 filter',
      q(['prop.trigger'], { kind: 'event', name: 'e', device: 'd' }),
      4,
    ],
    [
      'route detail by device, 2 filters',
      q(['device'], { route: '/a', referrer_host: 'x', country: 'DE' }),
      5,
    ],
    ['a total', q([], {}), 0],
  ])('%s', (_, question, count) => {
    expect(memberCount(question)).toBe(count);
    expect(fitsMembers(question)).toBe(count <= MAX_MEMBERS);
  });
});

describe('roomFor', () => {
  it('is what the widest main question leaves', () => {
    expect(roomFor([q([], { kind: 'view' }), q(['route'])])).toBe(2);
    expect(roomFor([q(['route'], { device: 'd', country: 'DE' })])).toBe(0);
    expect(roomFor([])).toBe(4);
  });
});

describe('memberCount on small shapes', () => {
  it('counts dimensions and filtered dimensions once each', () => {
    expect(memberCount({})).toBe(0);
    expect(memberCount({ dimensions: ['device'] })).toBe(1);
    expect(
      memberCount({ dimensions: ['device'], filters: { device: 'mobile' } }),
    ).toBe(1);
    expect(
      memberCount({
        dimensions: ['referrer_host'],
        filters: { kind: 'view', device: 'mobile' },
      }),
    ).toBe(3);
  });

  it('counts route as kind and name, like the core planner', () => {
    expect(memberCount({ dimensions: ['route'] })).toBe(2);
    expect(memberCount({ filters: { route: '/a' } })).toBe(2);
    expect(
      memberCount({ dimensions: ['route'], filters: { device: 'mobile' } }),
    ).toBe(3);
    // A name and a route share `name`; `kind` is counted once.
    expect(
      memberCount({ dimensions: ['name'], filters: { route: '/a' } }),
    ).toBe(2);
  });

  it('is over the limit with five members', () => {
    expect(
      memberCount({
        dimensions: ['referrer_host'],
        filters: { kind: 'view', device: 'a', country: 'DE', name: 'x' },
      }),
    ).toBeGreaterThan(MAX_MEMBERS);
  });
});

import { describe, expect, it } from 'vitest';
import { MAX_GROUPED, memberCount } from './members.js';

describe('memberCount', () => {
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
    ).toBeGreaterThan(MAX_GROUPED);
  });
});

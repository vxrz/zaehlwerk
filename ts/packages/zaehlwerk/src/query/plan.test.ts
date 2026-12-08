import { describe, expect, it } from 'vitest';
import { loadProfiles } from '../profiles.js';
import type { ProfileId } from '../profiles.js';
import { QueryRefusal, allowedDimensions, plan } from './plan.js';
import type { PlanRules } from './plan.js';
import type { Question } from './types.js';

const profiles = loadProfiles();
const rules = (id: ProfileId, extra: Partial<PlanRules> = {}): PlanRules => ({
  profile: profiles[id],
  propKeys: new Set(['trigger']),
  country: false,
  ...extra,
});
const day = { from: '2026-12-01', to: '2026-12-01' };
const week = { from: '2026-12-01', to: '2026-12-07' };

function refusal(q: unknown, r: PlanRules): string {
  try {
    plan(q as Question, r);
  } catch (e) {
    if (e instanceof QueryRefusal) return e.code;
    throw e;
  }
  return 'answered';
}

describe('plan', () => {
  it('offers utm_source only where the profile allows it and the host turned it on', () => {
    const q = {
      metrics: ['events'],
      dimensions: ['utm_source'],
      filters: { utm_source: ['newsletter'] },
      period: day,
    };
    const p = plan(q as Question, rules('product', { utmSource: true }));
    expect(p.members).toEqual(['utm_source']);
    expect(p.filters).toEqual({ utm_source: 'newsletter' });
    expect(allowedDimensions(rules('product', { utmSource: true }))).toContain(
      'utm_source',
    );
    for (const r of [
      rules('product'),
      rules('public-site', { utmSource: false }),
      rules('internal-betrvg', { utmSource: true }),
    ]) {
      expect(refusal(q, r)).toBe('not_allowed_by_profile');
      expect(allowedDimensions(r)).not.toContain('utm_source');
    }
  });

  it('groups route as kind and name and fixes kind to view', () => {
    const p = plan(
      { metrics: ['events'], dimensions: ['route'], period: week },
      rules('product'),
    );
    expect(p.members).toEqual(['kind', 'name']);
    expect(p.scope).toEqual({ kind: 'view' });
    expect(p.filters).toEqual({});
    expect(p.days).toHaveLength(7);
  });

  it('takes kind as a dimension and a filter, without fixing the scope', () => {
    const d = plan(
      { metrics: ['events'], dimensions: ['kind'], period: week },
      rules('product'),
    );
    expect(d.members).toEqual(['kind']);
    expect(d.scope).toEqual({});
    const f = plan(
      {
        metrics: ['events'],
        dimensions: ['name'],
        filters: { kind: ['event'] },
        period: week,
      },
      rules('internal-betrvg'),
    );
    expect(f.members).toEqual(['kind', 'name']);
    expect(f.scope).toEqual({});
    expect(f.filters).toEqual({ kind: 'event' });
  });

  it.each([
    ['route dimension, kind dimension', ['route', 'kind'], {}],
    ['kind dimension, route filter', ['kind'], { route: ['/a'] }],
    ['route dimension, kind filter', ['route'], { kind: ['view'] }],
    ['route filter, kind filter', [], { route: ['/a'], kind: ['view'] }],
  ])('refuses route together with kind: %s', (_l, dimensions, filters) => {
    expect(
      refusal(
        { metrics: ['events'], dimensions, filters, period: day },
        rules('product'),
      ),
    ).toBe('invalid_question');
  });

  it('groups module as kind and module, fixed to view, also as a filter', () => {
    const d = plan(
      { metrics: ['events'], dimensions: ['module', 'device'], period: day },
      rules('internal-betrvg'),
    );
    expect(d.members).toEqual(['device', 'kind', 'module.1']);
    expect(d.columns).toEqual(['module.1', 'device']);
    expect(d.scope).toEqual({ kind: 'view' });
    const f = plan(
      {
        metrics: ['events'],
        dimensions: ['device'],
        filters: { module: ['/processes'] },
        period: day,
      },
      rules('product'),
    );
    expect(f.members).toEqual(['device', 'kind', 'module.1']);
    expect(f.scope).toEqual({ kind: 'view' });
    expect(f.filters).toEqual({ 'module.1': '/processes' });
    // The depth is part of the member, so other depths are other cells.
    const deep = plan(
      { metrics: ['events'], dimensions: ['module'], period: day },
      rules('product', { moduleDepth: 2 }),
    );
    expect(deep.members).toEqual(['kind', 'module.2']);
  });

  it.each([
    ['module and route', ['module', 'route'], {}],
    ['module and name', ['module', 'name'], {}],
    ['module and kind', ['module', 'kind'], {}],
    ['module, route filter', ['module'], { route: ['/a'] }],
    ['module, name filter', ['module'], { name: ['/a'] }],
    ['module, kind filter', ['module'], { kind: ['view'] }],
    ['route, module filter', ['route'], { module: ['/a'] }],
  ])('refuses %s', (_l, dimensions, filters) => {
    expect(
      refusal(
        { metrics: ['events'], dimensions, filters, period: day },
        rules('product'),
      ),
    ).toBe('invalid_question');
  });

  it('counts kind among the four members', () => {
    const q = (extra: object) => ({
      metrics: ['events'],
      dimensions: ['kind'],
      period: day,
      ...extra,
    });
    expect(
      refusal(
        q({ filters: { name: ['a'], device: ['d'], 'prop.trigger': ['x'] } }),
        rules('product'),
      ),
    ).toBe('answered');
    expect(
      refusal(
        q({
          filters: {
            name: ['a'],
            device: ['d'],
            'prop.trigger': ['x'],
            referrer_host: ['r'],
          },
        }),
        rules('product'),
      ),
    ).toBe('invalid_question');
  });

  it('adds filtered dimensions to the grouping, sorted', () => {
    const p = plan(
      {
        metrics: ['visitor_days'],
        dimensions: ['prop.trigger'],
        filters: { route: ['/processes'], device: ['mobile'] },
        period: week,
      },
      rules('product'),
    );
    expect(p.members).toEqual(['device', 'kind', 'name', 'prop.trigger']);
    expect(p.scope).toEqual({ kind: 'view' });
    expect(p.filters).toEqual({ name: '/processes', device: 'mobile' });
  });

  it.each<[string, unknown, ProfileId, string]>([
    [
      'hour buckets under betrvg',
      { metrics: ['events'], period: day, granularity: 'hour' },
      'internal-betrvg',
      'not_allowed_by_profile',
    ],
    [
      'referrer under betrvg',
      { metrics: ['events'], dimensions: ['referrer_host'], period: day },
      'internal-betrvg',
      'not_allowed_by_profile',
    ],
    [
      'country when not enabled',
      { metrics: ['events'], dimensions: ['country'], period: day },
      'product',
      'not_allowed_by_profile',
    ],
    [
      'a prop not on the allow-list',
      { metrics: ['events'], dimensions: ['prop.email'], period: day },
      'product',
      'not_allowed_by_profile',
    ],
    [
      'a filter on a forbidden dimension',
      {
        metrics: ['events'],
        filters: { referrer_host: ['x.org'] },
        period: day,
      },
      'internal-betrvg',
      'not_allowed_by_profile',
    ],
    [
      'an unknown metric',
      { metrics: ['sessions'], period: day },
      'product',
      'invalid_question',
    ],
    ['no metrics', { metrics: [], period: day }, 'product', 'invalid_question'],
    [
      'three dimensions',
      {
        metrics: ['events'],
        dimensions: ['name', 'device', 'route'],
        period: day,
      },
      'product',
      'invalid_question',
    ],
    [
      'an unknown dimension',
      { metrics: ['events'], dimensions: ['ip'], period: day },
      'product',
      'invalid_question',
    ],
    [
      'two filter values',
      {
        metrics: ['events'],
        filters: { device: ['mobile', 'desktop'] },
        period: day,
      },
      'product',
      'invalid_question',
    ],
    [
      'an empty filter',
      { metrics: ['events'], filters: { device: [] }, period: day },
      'product',
      'invalid_question',
    ],
    [
      'more than four grouped members',
      {
        metrics: ['events'],
        dimensions: ['route', 'device'],
        filters: { 'prop.trigger': ['x'], referrer_host: ['x.org'] },
        period: day,
      },
      'product',
      'invalid_question',
    ],
    [
      'visitors over several days',
      { metrics: ['visitors'], period: week },
      'product',
      'invalid_question',
    ],
    [
      'visitors per hour',
      { metrics: ['visitors'], period: day, granularity: 'hour' },
      'product',
      'invalid_question',
    ],
    [
      'a reversed period',
      { metrics: ['events'], period: { from: '2026-12-02', to: '2026-12-01' } },
      'product',
      'invalid_question',
    ],
    [
      'a period that is not a date',
      {
        metrics: ['events'],
        period: { from: '2026-12-01T00:00', to: '2026-12-01' },
      },
      'product',
      'invalid_question',
    ],
    [
      'an impossible date',
      { metrics: ['events'], period: { from: '2026-13-01', to: '2026-13-01' } },
      'product',
      'invalid_question',
    ],
    [
      'a day the month does not have',
      { metrics: ['events'], period: { from: '2026-02-30', to: '2026-02-30' } },
      'product',
      'invalid_question',
    ],
    [
      'an unknown granularity',
      { metrics: ['events'], period: day, granularity: 'minute' },
      'product',
      'invalid_question',
    ],
    ['no question at all', null, 'product', 'invalid_question'],
    [
      'a null period',
      { metrics: ['events'], period: null },
      'product',
      'invalid_question',
    ],
    [
      'dimensions that are not a list',
      { metrics: ['events'], dimensions: 5, period: day },
      'product',
      'invalid_question',
    ],
    [
      'a dimension that is not a string',
      { metrics: ['events'], dimensions: [5], period: day },
      'product',
      'invalid_question',
    ],
    [
      'filters that are a list',
      { metrics: ['events'], filters: [['device', 'mobile']], period: day },
      'product',
      'invalid_question',
    ],
    [
      'a filter value that is not a string',
      { metrics: ['events'], filters: { device: [1] }, period: day },
      'product',
      'invalid_question',
    ],
    [
      'metrics that are a string',
      { metrics: 'events', period: day },
      'product',
      'invalid_question',
    ],
    [
      'conflicting route and name filters',
      {
        metrics: ['events'],
        filters: { route: ['/a'], name: ['/b'] },
        period: day,
      },
      'product',
      'invalid_question',
    ],
  ])('refuses %s', (_label, q, id, code) => {
    expect(refusal(q, rules(id))).toBe(code);
  });

  it.each<[string, unknown, ProfileId, Partial<PlanRules>]>([
    [
      'hour buckets under product',
      { metrics: ['events'], period: day, granularity: 'hour' },
      'product',
      {},
    ],
    [
      'country once enabled',
      { metrics: ['events'], dimensions: ['country'], period: day },
      'product',
      { country: true },
    ],
    [
      'visitors per day over a week',
      { metrics: ['visitors'], period: week, granularity: 'day' },
      'internal-betrvg',
      {},
    ],
    [
      'visitors for one day',
      { metrics: ['visitors', 'events'], dimensions: ['route'], period: day },
      'internal-betrvg',
      {},
    ],
    [
      'four grouped members',
      {
        metrics: ['events'],
        dimensions: ['route', 'device'],
        filters: { 'prop.trigger': ['x'] },
        period: day,
      },
      'internal-betrvg',
      {},
    ],
  ])('allows %s', (_label, q, id, extra) => {
    expect(refusal(q, rules(id, extra))).toBe('answered');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isRouteTemplate as collectorRule } from './core/collect.js';
import { VERSION, isRouteTemplate } from './index.js';

describe('isRouteTemplate from the package root', () => {
  it('is the rule the collector uses, not a copy', () => {
    expect(isRouteTemplate).toBe(collectorRule);
  });

  it.each(['/', '/processes', '/processes/:id', '/files/*', '/settings/'])(
    'accepts the template %s',
    (r) => {
      expect(isRouteTemplate(r)).toBe(true);
    },
  );

  it.each([
    ['no leading slash', 'processes'],
    ['a raw id', '/processes/4711'],
    ['a UUID', '/runs/550e8400-e29b-41d4-a716-446655440000'],
    ['an email', '/people/anna@example.com'],
    ['a query', '/processes?tab=runs'],
    ['a fragment', '/processes#top'],
    ['a {name} parameter', '/processes/{id}'],
    ['a splat in the middle', '/a/*/b'],
  ])('refuses %s', (_why, r) => {
    expect(isRouteTemplate(r)).toBe(false);
  });
});

describe('zaehlwerk', () => {
  it('exposes the version of its package.json', () => {
    // A release changes both (docs/RELEASING.md); the release workflow
    // runs this check before it publishes.
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    expect(VERSION).toBe(pkg.version);
  });
});

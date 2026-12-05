import { describe, expect, it } from 'vitest';
import { moduleOf } from './module.js';

describe('moduleOf', () => {
  it.each([
    ['/processes/:id/runs', 1, '/processes'],
    ['/processes/:id/runs', 2, '/processes'],
    ['/admin/users/:id', 2, '/admin/users'],
    ['/admin/users/:id', 8, '/admin/users'],
    ['/admin/users', 1, '/admin'],
    ['/docs/*', 2, '/docs'],
    ['/', 1, '/'],
    ['/:lang/home', 1, '/'],
    ['/a/b/c', 3, '/a/b/c'],
    ['processes/:id', 1, '/processes'],
    ['/processes/', 2, '/processes'],
    ['', 1, '/'],
  ])('%s at depth %i is %s', (route, depth, module) => {
    expect(moduleOf(route, depth)).toBe(module);
  });
});

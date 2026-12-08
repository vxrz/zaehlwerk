import { describe, expect, it } from 'vitest';
import { bracketTemplate } from './bracket-route.js';

describe('bracketTemplate', () => {
  it.each([
    ['/', '/'],
    ['/processes/[id]', '/processes/:id'],
    ['/(shop)/orders/[id=integer]/items', '/orders/:id/items'],
    ['/blog/[[lang]]', '/blog/:lang'],
    ['/docs/[...path]', '/docs/*'],
    ['/docs/[[...path]]', '/docs/*'],
    ['/[...rest]', '/*'],
    ['/[a]/[b]', '/:a/:b'],
  ])('%s is %s', (id, want) => {
    expect(bracketTemplate(id)).toBe(want);
  });

  it.each([
    null,
    undefined,
    '',
    'processes/[id]',
    '/post-[id]',
    '/[a]-[b]',
    '/[...rest]/more',
    '/[bad name]',
    '/[id',
    '/[[id]',
    '/[id]]',
    '/[[...rest]',
    '/[...rest]]',
  ])('has no template for %s', (id) => {
    expect(bracketTemplate(id)).toBeNull();
  });
});

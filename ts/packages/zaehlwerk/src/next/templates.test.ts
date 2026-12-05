import { describe, expect, it } from 'vitest';
import { matchTemplate, templatesFromFile } from './templates.js';

describe('templatesFromFile', () => {
  it.each([
    ['page.tsx', ['/']],
    ['processes/page.tsx', ['/processes']],
    ['processes/[id]/page.tsx', ['/processes/:id']],
    ['processes/[id]/runs/[runId]/page.js', ['/processes/:id/runs/:runId']],
    ['(shop)/products/page.tsx', ['/products']],
    ['(shop)/(eu)/[lang]/page.mdx', ['/:lang']],
    ['(marketing)/page.tsx', ['/']],
    ['processes\\[id]\\page.tsx', ['/processes/:id']],
  ])('%s -> %j', (file, want) => {
    expect(templatesFromFile(file)).toEqual(want);
  });

  it('never records a catch-all at the root, and records it after a prefix', () => {
    expect(templatesFromFile('[...slug]/page.tsx')).toEqual([]);
    expect(templatesFromFile('(site)/[...slug]/page.tsx')).toEqual([]);
    expect(templatesFromFile('docs/[...slug]/page.tsx')).toEqual(['/docs/*']);
    expect(templatesFromFile('[lang]/docs/[...slug]/page.tsx')).toEqual([
      '/:lang/docs/*',
    ]);
  });

  it('records an optional catch-all as its prefix and the prefix with a splat', () => {
    expect(templatesFromFile('[[...slug]]/page.tsx')).toEqual(['/']);
    expect(templatesFromFile('docs/[[...slug]]/page.tsx')).toEqual([
      '/docs',
      '/docs/*',
    ]);
  });

  it('takes only page files', () => {
    for (const file of [
      'route.ts',
      'layout.tsx',
      'loading.tsx',
      'a/page.test.ts',
      'a/page.module.css',
      'a/page.d.ts',
      'a/page',
      'a/mypage.tsx',
      'a/page.tsx.map',
    ])
      expect(templatesFromFile(file), file).toEqual([]);
    expect(templatesFromFile('a/page.vue', ['vue'])).toEqual(['/a']);
    expect(templatesFromFile('a/page.tsx', ['vue'])).toEqual([]);
  });

  it('drops parallel-route slots from the URL', () => {
    expect(templatesFromFile('@modal/page.tsx')).toEqual(['/']);
    expect(templatesFromFile('dashboard/@team/members/page.tsx')).toEqual([
      '/dashboard/members',
    ]);
    expect(templatesFromFile('@modal/(.)photo/[id]/page.tsx')).toEqual([]);
  });

  it('skips intercepting routes and private folders', () => {
    for (const file of [
      '(.)photo/[id]/page.tsx',
      'feed/(..)photo/[id]/page.tsx',
      '(...)photo/[id]/page.tsx',
      'a/b/(..)(..)photo/page.tsx',
      '_components/page.tsx',
      'a/_private/b/page.tsx',
    ])
      expect(templatesFromFile(file), file).toEqual([]);
  });

  it('skips what cannot be a template', () => {
    for (const file of [
      '[user-id]/page.tsx', // not a parameter name the collector accepts
      '[...slug]/more/page.tsx', // a catch-all must be last
      '[[...slug]]/more/page.tsx',
      'a[id]/page.tsx',
      'a:b/page.tsx',
      'a*/page.tsx',
    ])
      expect(templatesFromFile(file), file).toEqual([]);
  });
});

describe('matchTemplate', () => {
  const manifest = [
    '/',
    '/processes',
    '/processes/:id',
    '/processes/new',
    '/processes/:id/runs/:runId',
    '/docs',
    '/docs/*',
    '/docs/api',
    '/:lang/about',
    '/about/team',
    '/:section/team',
  ];

  it.each([
    ['/', '/'],
    ['/processes', '/processes'],
    ['/processes/4711', '/processes/:id'],
    ['/processes/4711/', '/processes/:id'],
    ['/processes/4711/runs/9', '/processes/:id/runs/:runId'],
    ['/docs', '/docs'],
    ['/docs/intro', '/docs/*'],
    ['/docs/a/b/c', '/docs/*'],
    ['/en/about', '/:lang/about'],
    ['/processes?tab=1#x', '/processes'],
  ])('%s -> %s', (path, want) => {
    expect(matchTemplate(manifest, path)).toBe(want);
  });

  it('prefers static over dynamic over catch-all, as Next does', () => {
    expect(matchTemplate(manifest, '/processes/new')).toBe('/processes/new');
    expect(matchTemplate(manifest, '/docs/api')).toBe('/docs/api');
    expect(matchTemplate(manifest, '/about/team')).toBe('/about/team');
    expect(matchTemplate(manifest, '/shop/team')).toBe('/:section/team');
    // The first segment decides before later ones.
    expect(matchTemplate(['/:a/b', '/a/:b'], '/a/b')).toBe('/a/:b');
    expect(matchTemplate(['/*', '/:a'], '/x')).toBe('/:a');
    expect(matchTemplate(['/a/*', '/:a/b/c'], '/a/b/c')).toBe('/a/*');
    expect(matchTemplate(['/:a/*', '/a/*'], '/a/x')).toBe('/a/*');
  });

  it('is independent of the order of the manifest', () => {
    const reversed = [...manifest].reverse();
    for (const p of ['/processes/new', '/docs/api', '/shop/team', '/docs/x'])
      expect(matchTemplate(reversed, p)).toBe(matchTemplate(manifest, p));
  });

  it('returns null without a match and never the raw path', () => {
    expect(matchTemplate(manifest, '/nowhere')).toBeNull();
    expect(matchTemplate(manifest, '/processes/1/2')).toBeNull();
    expect(matchTemplate([], '/')).toBeNull();
    expect(matchTemplate(['/*'], '/')).toBeNull(); // a splat needs a segment
    expect(matchTemplate(['/a/*'], '/a')).toBeNull();
    // A root catch-all is not in a generated manifest, so a stray URL is null.
    expect(matchTemplate(['/docs/*'], '/secret/4711')).toBeNull();
  });

  it('matches an encoded static segment and ignores malformed entries', () => {
    expect(matchTemplate(['/über'], '/%C3%BCber')).toBe('/über');
    expect(matchTemplate(['/a'], '/%E0%A4%A')).toBeNull();
    expect(matchTemplate(['nope', '/ok'], '/ok')).toBe('/ok');
  });
});

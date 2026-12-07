import { describe, expect, it } from 'vitest';
import type { RecordInput } from './config.js';
import {
  clientIp,
  header,
  isBot,
  isExcluded,
  isSameSite,
  isView,
  recordedRoute,
} from './request.js';

const page = (extra: Partial<RecordInput> = {}): RecordInput => ({
  method: 'GET',
  route: '/processes',
  status: 200,
  contentType: 'text/html; charset=utf-8',
  headers: {},
  ...extra,
});

describe('header', () => {
  it('reads Headers objects and Node records case-insensitively', () => {
    expect(header(new Headers({ 'User-Agent': 'x' }), 'user-agent')).toBe('x');
    expect(header({ 'User-Agent': 'y' }, 'user-agent')).toBe('y');
    expect(header({ 'x-forwarded-for': ['a', 'b'] }, 'X-Forwarded-For')).toBe(
      'a, b',
    );
    expect(header(undefined, 'user-agent')).toBeUndefined();
  });
});

describe('clientIp', () => {
  const xff = '203.0.113.7, 10.0.0.2';
  it('ignores X-Forwarded-For without trustProxy', () => {
    expect(clientIp(xff, '10.0.0.1', false)).toBe('10.0.0.1');
    expect(clientIp(undefined, '::ffff:198.51.100.4', false)).toBe(
      '198.51.100.4',
    );
  });
  it('counts hops from the end of the chain', () => {
    expect(clientIp(xff, '10.0.0.1', 1)).toBe('10.0.0.2');
    expect(clientIp(xff, '10.0.0.1', 2)).toBe('203.0.113.7');
    // More hops than addresses: the header is the client's own claim.
    expect(clientIp(xff, '10.0.0.1', 9)).toBe('10.0.0.1');
    expect(clientIp('203.0.113.66', '198.51.100.9', 2)).toBe('198.51.100.9');
    expect(clientIp(undefined, '10.0.0.1', 2)).toBe('10.0.0.1');
  });
  it('normalises address forms and drops what is not an address', () => {
    expect(clientIp(undefined, '::FFFF:198.51.100.4', false)).toBe(
      '198.51.100.4',
    );
    expect(clientIp(undefined, '2001:DB8::1', false)).toBe('2001:db8::1');
    expect(clientIp('[2001:db8::2]:443', '10.0.0.1', 1)).toBe('2001:db8::2');
    expect(clientIp('203.0.113.7:51234', '10.0.0.1', 1)).toBe('203.0.113.7');
    expect(clientIp('unknown', '10.0.0.1', 1)).toBe('10.0.0.1');
    expect(clientIp(undefined, 'not-an-ip', false)).toBeUndefined();
  });
  it('skips listed proxies from the end', () => {
    expect(clientIp(xff, '10.0.0.1', ['10.0.0.1', '10.0.0.2'])).toBe(
      '203.0.113.7',
    );
    expect(clientIp(xff, '10.0.0.1', ['10.0.0.1'])).toBe('10.0.0.2');
    expect(clientIp(xff, '198.51.100.9', ['10.0.0.1'])).toBe('198.51.100.9');
  });
});

describe('isView', () => {
  it('counts a GET answered with a 2xx HTML page', () => {
    expect(isView(page(), 'html')).toBe(true);
    expect(isView(page({ method: 'get' }), 'html')).toBe(true);
  });
  it('skips other methods, statuses, prefetches and non-HTML responses', () => {
    expect(isView(page({ method: 'HEAD' }), 'html')).toBe(false);
    expect(isView(page({ method: 'POST' }), 'html')).toBe(false);
    expect(isView(page({ status: 304 }), 'html')).toBe(false);
    expect(isView(page({ status: 404 }), 'html')).toBe(false);
    expect(isView(page({ contentType: 'application/json' }), 'html')).toBe(
      false,
    );
    expect(isView(page({ contentType: null }), 'html')).toBe(false);
    for (const h of [
      { 'sec-purpose': 'prefetch;prerender' },
      { purpose: 'prefetch' },
      { 'next-router-prefetch': '1' },
    ])
      expect(isView(page({ headers: h }), 'all')).toBe(false);
  });
  it("follows 'all', 'none' and a predicate for the last condition", () => {
    expect(isView(page({ contentType: 'application/json' }), 'all')).toBe(true);
    expect(isView(page(), 'none')).toBe(false);
    expect(isView(page({ route: '/x' }), (r) => r.route === '/x')).toBe(true);
    expect(isView(page({ status: 500 }), () => true)).toBe(false);
  });
});

describe('recordedRoute', () => {
  it('drops routes that are only a catch-all', () => {
    for (const r of [
      '*',
      '/*',
      '/*splat',
      '/{*splat}',
      '/:path(*)',
      '/:path*',
      '/[...slug]',
      '/[[...slug]]',
    ])
      expect(recordedRoute(r), r).toBeNull();
  });
  it('records a catch-all after a prefix as the prefix and *', () => {
    expect(recordedRoute('/docs/*')).toBe('/docs/*');
    expect(recordedRoute('/docs/:rest*')).toBe('/docs/*');
    expect(recordedRoute('/docs/[...slug]')).toBe('/docs/*');
    expect(recordedRoute('/processes/:id')).toBe('/processes/:id');
  });
});

describe('isExcluded and isBot', () => {
  it('matches templates, prefixes and regular expressions', () => {
    const ex = ['/health', '/internal*', /^\/metrics$/];
    expect(isExcluded('/health', ex)).toBe(true);
    expect(isExcluded('/healthz', ex)).toBe(false);
    expect(isExcluded('/internal/jobs', ex)).toBe(true);
    expect(isExcluded('/metrics', ex)).toBe(true);
    expect(isExcluded('/processes', ex)).toBe(false);
  });
  it('knows common bots and HTTP clients', () => {
    for (const ua of [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.0)',
      'curl/8.5.0',
      'python-requests/2.31',
      'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0',
    ])
      expect(isBot(ua), ua).toBe(true);
    expect(
      isBot(
        'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0',
      ),
    ).toBe(false);
    expect(
      isBot(
        'Mozilla/5.0 (Linux; Android 13; CUBOT X30) AppleWebKit/537.36 Mobile Safari/537.36',
      ),
    ).toBe(false);
    expect(isBot(undefined)).toBe(false);
  });
});

describe('isSameSite', () => {
  it('compares the host with Host, and with X-Forwarded-Host only when trusted', () => {
    const h = {
      host: 'app.example',
      'x-forwarded-host': 'public.example, b.example',
    };
    expect(isSameSite('https://APP.example/a', h, false)).toBe(true);
    expect(isSameSite('https://public.example/', h, false)).toBe(false);
    expect(isSameSite('https://public.example/', h, 1)).toBe(true);
    expect(isSameSite('https://app.example:8443/', h, 1)).toBe(false);
    expect(isSameSite('not a url', h, 1)).toBe(false);
    expect(isSameSite('https://app.example/', undefined, 1)).toBe(false);
  });

  it.each([
    ['https://[::1]:8443/x', { host: '[::1]:8443' }, undefined, true],
    ['https://[::1]:8443/x', { host: '[::1]:9000' }, undefined, false],
    ['https://app.example./x', { host: 'app.example' }, undefined, true],
    ['https://app.example/x', { host: 'app.example.' }, undefined, true],
    ['https://app.example/x', { host: 'app.example:443' }, undefined, true],
    ['https://app.example:443/x', { host: 'app.example' }, undefined, true],
    ['http://app.example/x', { host: 'app.example:80' }, undefined, true],
    ['http://app.example/x', { host: 'app.example:443' }, undefined, false],
    ['https://app.example:8443/x', { host: 'app.example' }, undefined, false],
    [
      'https://app.example:8443/x',
      { host: 'app.example:8444' },
      undefined,
      false,
    ],
    ['https://app.example/x', {}, 'https://APP.example/page', true],
    ['https://app.example/x', {}, '/page', false],
    ['https://other.example/x', {}, 'https://app.example/page', false],
  ] as const)('%s with %j and URL %s is %s', (ref, headers, url, expected) => {
    expect(isSameSite(ref, headers, false, url)).toBe(expected);
  });
});

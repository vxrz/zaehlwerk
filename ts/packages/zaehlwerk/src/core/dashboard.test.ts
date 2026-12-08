import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { ZaehlwerkConfig } from './config.js';
import {
  createDashboard,
  escapeHtml,
  pageHtml,
  themeCss,
} from './dashboard.js';
import { resolveConfig } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

function make(extra: Partial<ZaehlwerkConfig> = {}) {
  const zw = createZaehlwerk({
    profile: 'product',
    database: new DatabaseSync(':memory:'),
    jobs: 'manual',
    onWarning: () => undefined,
    // The page and its files are public: authorize is never asked.
    authorize: () => {
      throw new Error('authorize must not be called for the dashboard');
    },
    ...extra,
  });
  open.push(zw);
  return zw;
}

const get = (url: string, init?: RequestInit) =>
  new Request(`http://localhost${url}`, init);

const BUNDLE = readFileSync(
  new URL('../../dashboard/zaehlwerk-dashboard.js', import.meta.url),
  'utf8',
);

describe('dashboard page', () => {
  it('serves the page under basePath with strict headers', async () => {
    const res = await make().handler(get('/zw/'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain('unsafe');
    const html = await res.text();
    expect(html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
    expect(html).toContain('<title>Analytics</title>');
    expect(html).toContain(
      '<zaehlwerk-dashboard api="api/v1" heading="Analytics" locale="en" sync-url></zaehlwerk-dashboard>',
    );
    expect(html).toContain(
      '<script type="module" src="dashboard.js"></script>',
    );
    expect(html).not.toContain('theme.css');
  });

  it('has no inline script, style or handler, and only relative URLs', () => {
    const html = pageHtml({ title: 'T', theme: { '--zw-accent': 'red' } });
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    for (const m of html.matchAll(/(?:src|href|api)="([^"]*)"/g))
      expect(m[1], m[0]).not.toMatch(/^(\/|[a-z]+:)/);
  });

  it('takes title and locale from the configuration, escaped', async () => {
    const title = `Steward <script>alert("x")</script> & 'co'`;
    const zw = make({ dashboard: { title, locale: 'de' } });
    const html = await (await zw.handler(get('/zw/'))).text();
    const safe =
      'Steward &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;co&#39;';
    expect(html).toContain('<html lang="de">');
    expect(html).toContain(`<title>${safe}</title>`);
    expect(html).toContain(`heading="${safe}" locale="de"`);
    expect(html).toContain('Dieses Dashboard braucht JavaScript.');
    expect(html).not.toContain('<script>alert');
  });

  it('sets lang and the noscript text for every dashboard language', async () => {
    const zw = make({ dashboard: { locale: 'nl' } });
    const html = await (await zw.handler(get('/zw/'))).text();
    expect(html).toContain('<html lang="nl">');
    expect(html).toContain('locale="nl"');
    expect(html).toContain('Dit dashboard heeft JavaScript nodig.');
  });

  it('escapes all five HTML characters', () => {
    expect(escapeHtml(`&<>"'x`)).toBe('&amp;&lt;&gt;&quot;&#39;x');
  });

  it('redirects basePath without a slash with 308, keeping the query', async () => {
    const zw = make({ basePath: '/admin/analytics' });
    const res = await zw.handler(get('/admin/analytics?x=1'));
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/admin/analytics/?x=1');
    expect((await zw.handler(get('/admin/analytics/'))).status).toBe(200);
    expect((await zw.handler(get('/zw/'))).status).toBe(404);
  });

  it('serves at the root with basePath "/" and has no redirect', async () => {
    const zw = make({ basePath: '/' });
    expect((await zw.handler(get('/'))).status).toBe(200);
    expect((await zw.handler(get('/dashboard.js'))).status).toBe(200);
    expect((await zw.handler(get('/api/v1/nope'))).status).toBe(404);
  });

  it('answers only the exact paths', async () => {
    const zw = make();
    for (const p of [
      '/zw//',
      '/zw/index.html',
      '/zw/dashboard.js/',
      '/zw/Dashboard.js',
      '/zw/theme.css',
      '/zwx',
    ]) {
      const res = await zw.handler(get(p));
      expect(res.status, p).toBe(404);
    }
  });

  it('allows GET only (HEAD too is 405) and answers 503 after close', async () => {
    const zw = make({ dashboard: { theme: { '--zw-accent': 'red' } } });
    for (const p of ['/zw', '/zw/', '/zw/dashboard.js', '/zw/theme.css'])
      for (const method of ['HEAD', 'POST', 'PUT']) {
        const res = await zw.handler(get(p, { method }));
        expect(res.status, `${method} ${p}`).toBe(405);
        expect(res.headers.get('allow')).toBe('GET');
      }
    await zw.close();
    for (const p of ['/zw', '/zw/', '/zw/dashboard.js'])
      expect((await zw.handler(get(p))).status, p).toBe(503);
  });
});

describe('dashboard script', () => {
  it('serves the bundle shipped in the package with a strong ETag', async () => {
    const res = await make().handler(get('/zw/dashboard.js'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(
      'text/javascript; charset=utf-8',
    );
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const body = await res.text();
    expect(body).toBe(BUNDLE);
    expect(body).toContain('zaehlwerk-dashboard');
    const hash = createHash('sha256').update(BUNDLE).digest('base64url');
    expect(res.headers.get('etag')).toBe(`"${hash.slice(0, 32)}"`);
  });

  it('answers 304 without a body when If-None-Match names the tag', async () => {
    const zw = make();
    const etag = (await zw.handler(get('/zw/dashboard.js'))).headers.get(
      'etag',
    );
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{32}"$/);
    for (const header of [
      String(etag),
      `W/${String(etag)}`,
      `"other", ${String(etag)}`,
      '*',
    ]) {
      const res = await zw.handler(
        get('/zw/dashboard.js', { headers: { 'if-none-match': header } }),
      );
      expect(res.status, header).toBe(304);
      expect(res.headers.get('etag')).toBe(etag);
      expect(await res.text()).toBe('');
    }
    const stale = await zw.handler(
      get('/zw/dashboard.js', { headers: { 'if-none-match': '"old"' } }),
    );
    expect(stale.status).toBe(200);
  });
});

describe('dashboard theme', () => {
  it('serves configured variables as CSS and links them from the page', async () => {
    const theme = { '--zw-accent': '#0b5', '--zw-font': 'Inter, sans-serif' };
    const zw = make({ dashboard: { theme } });
    const html = await (await zw.handler(get('/zw/'))).text();
    expect(html).toContain('<link rel="stylesheet" href="theme.css">');
    const res = await zw.handler(get('/zw/theme.css'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(await res.text()).toBe(
      'zaehlwerk-dashboard {\n  --zw-accent: #0b5;\n  --zw-font: Inter, sans-serif;\n}\n',
    );
    const etag = String(res.headers.get('etag'));
    const again = await zw.handler(
      get('/zw/theme.css', { headers: { 'if-none-match': etag } }),
    );
    expect(again.status).toBe(304);
  });

  it('treats an empty theme as none', async () => {
    const zw = make({ dashboard: { theme: {} } });
    expect((await zw.handler(get('/zw/theme.css'))).status).toBe(404);
    expect(themeCss({})).toBe('zaehlwerk-dashboard {\n\n}\n');
  });
});

describe('dashboard without a built bundle', () => {
  it('answers dashboard.js with 500 dashboard_missing and still serves the page', async () => {
    const cfg = resolveConfig({
      profile: 'product',
      database: new DatabaseSync(':memory:'),
    });
    const missing = new URL('./no-such-bundle.js', import.meta.url);
    const dashboard = createDashboard(cfg, missing);
    const res = dashboard.serve('script', get('/zw/dashboard.js'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'dashboard_missing' });
    expect(dashboard.serve('page', get('/zw/')).status).toBe(200);
  });
});

import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import { renderPrivacyPage } from '../compliance/privacy-page.js';
import { ZaehlwerkConfigError } from './config.js';
import type { ZaehlwerkConfig } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

const calls: unknown[] = [];

function make(extra: Partial<ZaehlwerkConfig> = {}) {
  const zw = createZaehlwerk({
    profile: 'product',
    database: new DatabaseSync(':memory:'),
    jobs: 'manual',
    onWarning: () => undefined,
    authorize: (req) => {
      calls.push(req);
      return false;
    },
    ...extra,
  });
  open.push(zw);
  return zw;
}

const get = (url: string, init?: RequestInit) =>
  new Request(`http://localhost${url}`, init);

describe('privacy page route', () => {
  it('is off unless the host opts in', async () => {
    for (const privacy of [undefined, false] as const) {
      const res = await make({ privacy }).handler(get('/zw/privacy'));
      expect(res.status).toBe(404);
    }
  });

  it('serves HTML with the dashboard page headers, without authorize', async () => {
    calls.length = 0;
    const zw = make({ privacy: true });
    const res = await zw.handler(get('/zw/privacy'));
    const dash = await zw.handler(get('/zw/'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    for (const h of [
      'cache-control',
      'x-content-type-options',
      'referrer-policy',
      'content-security-policy',
    ])
      expect(res.headers.get(h), h).toBe(dash.headers.get(h));
    expect(res.headers.get('content-security-policy')).toContain(
      "default-src 'none'",
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.text()).toContain(
      '<h1>Usage analytics: what is measured</h1>',
    );
    expect(calls).toEqual([]);
  });

  it('renders the description of the running configuration', async () => {
    const operator = {
      controller: 'Invented Example AG',
      contact: 'mailto:privacy@example.org',
    };
    const res = await make({
      profile: 'workforce',
      privacy: { locale: 'de', ...operator },
      collector: { routes: ['/items/:id'] },
    }).handler(get('/zw/privacy'));
    const d = describeConfiguration({
      profile: 'workforce',
      collector: { routes: ['/items/:id'] },
      jobs: 'manual',
      authorize: () => false,
    });
    expect(await res.text()).toBe(
      renderPrivacyPage(d, { locale: 'de', ...operator }),
    );
  });

  it('follows basePath, also at the root', async () => {
    const at = make({ privacy: true, basePath: '/admin/analytics' });
    expect((await at.handler(get('/admin/analytics/privacy'))).status).toBe(
      200,
    );
    expect((await at.handler(get('/zw/privacy'))).status).toBe(404);
    const root = make({ privacy: true, basePath: '/' });
    expect((await root.handler(get('/privacy'))).status).toBe(200);
  });

  it('allows GET only (HEAD too is 405) and answers 503 after close', async () => {
    const zw = make({ privacy: true });
    for (const method of ['HEAD', 'POST', 'PUT', 'DELETE']) {
      const res = await zw.handler(get('/zw/privacy', { method }));
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow')).toBe('GET');
    }
    await zw.close();
    expect((await zw.handler(get('/zw/privacy'))).status).toBe(503);
  });
});

describe('privacy setting', () => {
  const refused = (privacy: unknown): string | undefined => {
    try {
      make({ privacy: privacy as ZaehlwerkConfig['privacy'] });
    } catch (e) {
      if (e instanceof ZaehlwerkConfigError) return e.setting;
      throw e;
    }
    return undefined;
  };

  it('accepts true, false and the object', () => {
    expect(refused(true)).toBeUndefined();
    expect(refused(false)).toBeUndefined();
    expect(refused({})).toBeUndefined();
    expect(
      refused({ locale: 'de', controller: 'X', contact: 'https://a.example/' }),
    ).toBeUndefined();
  });

  it('names the setting that is wrong', () => {
    expect(refused('yes')).toBe('privacy');
    expect(refused([])).toBe('privacy');
    expect(refused({ language: 'en' })).toBe('privacy.language');
    expect(refused({ locale: 'fr' })).toBe('privacy.locale');
    expect(refused({ controller: '' })).toBe('privacy.controller');
    expect(refused({ controller: 'a\nb' })).toBe('privacy.controller');
    expect(refused({ contact: 'javascript:alert(1)' })).toBe('privacy.contact');
    expect(refused({ contact: 42 })).toBe('privacy.contact');
  });

  it('does not change the description or its fingerprint', () => {
    expect(
      describeConfiguration({ profile: 'product', privacy: true }),
    ).toEqual(describeConfiguration({ profile: 'product' }));
  });
});

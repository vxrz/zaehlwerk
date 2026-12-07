import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** A fresh module (it remembers whether the referrer was sent). */
async function load(env: {
  referrer?: string;
  gpc?: boolean;
  beacon?: boolean;
}) {
  const sent: { url: string; data: string }[] = [];
  const fetched: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('location', { origin: 'https://app.example' });
  vi.stubGlobal('document', { referrer: env.referrer ?? '' });
  vi.stubGlobal('navigator', {
    globalPrivacyControl: env.gpc,
    sendBeacon:
      env.beacon === undefined
        ? (url: string, data: string) => {
            sent.push({ url, data });
            return true;
          }
        : env.beacon
          ? () => true
          : () => false,
  });
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    fetched.push({ url, init });
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  const mod = await import('./index.js');
  return { ...mod, sent, fetched };
}

describe('pageview', () => {
  it('sends the route and, once, the external referrer origin', async () => {
    const { pageview, sent } = await load({
      referrer: 'https://news.example/story/42?utm=x',
    });
    expect(pageview('/processes/:id')).toBe(true);
    expect(pageview('/settings', { endpoint: '/admin/zw/collect' })).toBe(true);
    expect(sent).toEqual([
      {
        url: '/zw/collect',
        data: '{"route":"/processes/:id","referrer":"https://news.example"}',
      },
      { url: '/admin/zw/collect', data: '{"route":"/settings"}' },
    ]);
  });

  it('posts to <basePath>/collect, and endpoint wins over basePath', async () => {
    const { pageview, sent } = await load({});
    pageview('/a', { basePath: '/analytics' });
    pageview('/b', { basePath: '/app/zw/' });
    pageview('/c', { basePath: '/analytics', endpoint: '/other/collect' });
    expect(sent.map((s) => s.url)).toEqual([
      '/analytics/collect',
      '/app/zw/collect',
      '/other/collect',
    ]);
  });

  it('never sends an internal referrer', async () => {
    const { pageview, sent } = await load({
      referrer: 'https://app.example/processes/4711',
    });
    pageview('/a');
    expect(sent[0]?.data).toBe('{"route":"/a"}');
  });

  it('falls back to fetch with keepalive when sendBeacon refuses', async () => {
    const { pageview, fetched } = await load({ beacon: false });
    expect(pageview('/a')).toBe(true);
    expect(fetched[0]?.url).toBe('/zw/collect');
    expect(fetched[0]?.init).toMatchObject({
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      body: '{"route":"/a"}',
    });
  });

  it('respects Global Privacy Control only when asked to', async () => {
    const { pageview, sent } = await load({ gpc: true });
    expect(pageview('/a', { respectGpc: true })).toBe(false);
    expect(sent).toEqual([]);
    expect(pageview('/a')).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('ignores a referrer that is not a URL', async () => {
    const { pageview, sent } = await load({ referrer: 'not a url' });
    expect(pageview('/a')).toBe(true);
    expect(sent[0]?.data).toBe('{"route":"/a"}');
  });

  it('never throws', async () => {
    const { pageview } = await load({});
    vi.stubGlobal('navigator', undefined);
    expect(pageview('/a')).toBe(false);
  });
});

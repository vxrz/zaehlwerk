import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import { zaehlwerkNext } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const ORIGIN = 'https://app.example';
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

function make(extra: Partial<ZaehlwerkConfig> = {}) {
  const database = new DatabaseSync(':memory:');
  const zw = createZaehlwerk({
    profile: 'product',
    database,
    app: 'shop',
    jobs: 'manual',
    collector: { routes: ['/processes/:id', '/docs/*'] },
    onWarning: () => undefined,
    authorize: () => true,
    ...extra,
  });
  open.push(zw);
  const routes = async (): Promise<string[]> => {
    await zw.ready;
    return (
      database
        .prepare("SELECT name FROM zw_events WHERE kind = 'view'")
        .all() as { name: string }[]
    ).map((r) => r.name);
  };
  return { zw, routes };
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, {
    headers: { 'user-agent': UA, ...headers },
  });
const beacon = (route: string, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/zw/collect`, {
    method: 'POST',
    body: JSON.stringify({ route }),
    headers: {
      'content-type': 'text/plain;charset=UTF-8',
      'user-agent': UA,
      origin: ORIGIN,
      ...headers,
    },
  });

describe('zaehlwerkNext', () => {
  it('exports the handlers a route file needs', () => {
    const { zw } = make();
    const handlers = zaehlwerkNext(zw);
    expect(Object.keys(handlers).sort()).toEqual(['GET', 'OPTIONS', 'POST']);
    expect(handlers.GET).toBeTypeOf('function');
  });

  it('serves meta with authorize true, and 403 with authorize false', async () => {
    const yes = zaehlwerkNext(make().zw);
    const res = await yes.GET(get('/zw/api/v1/meta'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ profile: 'product' });

    const no = zaehlwerkNext(make({ authorize: () => false }).zw);
    expect((await no.GET(get('/zw/api/v1/meta'))).status).toBe(403);
  });

  it('hands the Request to authorize and identify', async () => {
    const seen: unknown[] = [];
    const { zw } = make({
      authorize: (req) => {
        seen.push(req);
        return true;
      },
    });
    const request = get('/zw/api/v1/meta');
    await zaehlwerkNext(zw).GET(request);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r === request)).toBe(true);
  });

  it('serves the dashboard page', async () => {
    const { GET } = zaehlwerkNext(make().zw);
    const page = await GET(get('/zw/'));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect((await GET(get('/zw'))).status).toBeLessThan(400);
  });

  it('answers a path outside basePath with 404', async () => {
    const { GET } = zaehlwerkNext(make().zw);
    expect((await GET(get('/other'))).status).toBe(404);
  });

  it('takes a beacon on POST and records the template', async () => {
    const { zw, routes } = make();
    const { POST } = zaehlwerkNext(zw);
    expect((await POST(beacon('/processes/:id'))).status).toBe(204);
    expect(await routes()).toEqual(['/processes/:id']);
  });

  it('drops a raw path and an unlisted route without storing them', async () => {
    const { zw, routes } = make();
    const { POST } = zaehlwerkNext(zw);
    expect((await POST(beacon('/processes/4711'))).status).toBe(400);
    expect((await POST(beacon('/secret/page'))).status).toBe(400);
    expect(await routes()).toEqual([]);
  });

  describe('prefetch requests', () => {
    // Next prefetches a page with a GET carrying these headers. The criterion
    // "prefetch is never a view" holds by construction: views come only from
    // <Pageview />'s beacon, sent from an effect, and a Next prefetch fetches
    // the payload without running client effects. What can be tested here:
    // the handlers record nothing for any request, and the core's `record`
    // (the one entry for server views) refuses a prefetch.
    const PREFETCH = [
      ['Next-Router-Prefetch', { 'next-router-prefetch': '1' }],
      ['Purpose: prefetch', { purpose: 'prefetch' }],
      ['Sec-Purpose: prefetch', { 'sec-purpose': 'prefetch;prerender' }],
    ] as const;

    it.each(PREFETCH)('%s: the handlers record no view', async (_n, h) => {
      const { zw, routes } = make();
      const { GET } = zaehlwerkNext(zw);
      for (const path of ['/zw/', '/zw/api/v1/meta', '/zw/collect'])
        await GET(get(path, h));
      expect(await routes()).toEqual([]);
    });

    it.each(PREFETCH)('%s: the core does not count it', async (_n, h) => {
      const { zw, routes } = make();
      const result = await zw.record({
        method: 'GET',
        route: '/processes/:id',
        status: 200,
        contentType: 'text/html',
        headers: { 'user-agent': UA, ...h },
      });
      expect(result).toEqual({ recorded: false, reason: 'not_a_view' });
      expect(await routes()).toEqual([]);
    });
  });

  it('answers another method on the collector with 405', async () => {
    const { GET } = zaehlwerkNext(make().zw);
    const res = await GET(get('/zw/collect'));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('answers a preflight through OPTIONS when an origin is allowed', async () => {
    const { zw } = make({
      collector: { routes: ['/a'], origins: ['https://www.example'] },
    });
    const res = await zaehlwerkNext(zw).OPTIONS(
      new Request(`${ORIGIN}/zw/collect`, {
        method: 'OPTIONS',
        headers: { origin: 'https://www.example' },
      }),
    );
    expect(res.status).toBe(204);
  });

  describe('client address', () => {
    // Every beacon shares one rate-limit bucket unless the core has an address.
    const limited = async (options?: Parameters<typeof zaehlwerkNext>[1]) => {
      const { zw } = make({
        collector: { routes: ['/processes/:id'], rateLimit: 2 },
        trustProxy: 1,
      });
      const { POST } = zaehlwerkNext(zw, options);
      const out: number[] = [];
      for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
        out.push(
          (
            await POST(
              beacon('/processes/:id', {
                'x-real-ip': ip,
                'x-forwarded-for': ip,
              }),
            )
          ).status,
        );
      }
      return out;
    };

    it('is missing by default: all clients share one limit', async () => {
      expect(await limited()).toEqual([204, 204, 429]);
    });

    it('comes from clientAddress, and the core applies trustProxy', async () => {
      const calls: Request[] = [];
      const statuses = await limited({
        clientAddress: (request) => {
          calls.push(request);
          return request.headers.get('x-real-ip') ?? undefined;
        },
      });
      expect(statuses).toEqual([204, 204, 204]);
      expect(calls).toHaveLength(3);
    });

    it('does not read X-Forwarded-For itself', async () => {
      // A single hop: the proxy's own address is the last one in the chain,
      // so the client is the forwarded one; the adapter only passes the
      // connection's address on and the core does the rest.
      const { zw } = make({
        collector: { routes: ['/processes/:id'], rateLimit: 1 },
        trustProxy: 1,
      });
      const { POST } = zaehlwerkNext(zw, { clientAddress: () => '10.0.0.1' });
      const send = (xff: string) =>
        POST(beacon('/processes/:id', { 'x-forwarded-for': xff }));
      expect((await send('198.51.100.1')).status).toBe(204);
      expect((await send('198.51.100.2')).status).toBe(204);
      expect((await send('198.51.100.1')).status).toBe(429);
    });
  });
});

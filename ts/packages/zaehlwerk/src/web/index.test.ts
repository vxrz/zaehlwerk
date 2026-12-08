import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { withZaehlwerk } from './index.js';
import type { WithZaehlwerkOptions } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

function setup(
  extra: Partial<ZaehlwerkConfig> = {},
  options: Partial<WithZaehlwerkOptions<[string]>> = {},
  respond: () => Response = () =>
    new Response('<html></html>', {
      headers: { 'content-type': 'text/html' },
    }),
) {
  const database = new DatabaseSync(':memory:');
  const warnings: ZwWarning[] = [];
  const zw = createZaehlwerk({
    profile: 'product',
    database,
    jobs: 'manual',
    authorize: () => true,
    onWarning: (w) => warnings.push(w),
    ...extra,
  });
  open.push(zw);
  const pending: Promise<unknown>[] = [];
  const record = zw.record.bind(zw);
  zw.record = (input) => {
    const p = record(input);
    pending.push(p.catch(() => undefined));
    return p;
  };
  const fetchApp = withZaehlwerk<[string]>(
    zw,
    {
      route: (request) =>
        new URL(request.url).pathname.startsWith('/p/') ? '/p/:id' : null,
      ...options,
    },
    respond,
  );
  const call = (
    path: string,
    headers: Record<string, string> = {},
    init: RequestInit = {},
  ) =>
    fetchApp(
      new Request(`http://app.test${path}`, {
        headers: { 'user-agent': UA, ...headers },
        ...init,
      }),
      'env',
    );
  const events = async () => {
    await Promise.all(pending.splice(0));
    return (
      database
        .prepare('SELECT kind, name FROM zw_events ORDER BY id')
        .all() as {
        kind: string;
        name: string;
      }[]
    ).map((r) => `${r.kind} ${r.name}`);
  };
  return { zw, warnings, call, events, database };
}

describe('zaehlwerk/web', () => {
  it('records the template, not the raw path, and returns the app response', async () => {
    const { call, events } = setup();
    const res = await call('/p/4711?x=1');
    expect(await res.text()).toBe('<html></html>');
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('hands the URL to the core for the UTM source, which keeps nothing else of it', async () => {
    const { call, events, database } = setup({ utmSource: true });
    await call('/p/4711?utm_source=Newsletter&x=1');
    expect(await events()).toEqual(['view /p/:id']);
    expect(
      database.prepare('SELECT name, utm_source FROM zw_events').all(),
    ).toEqual([{ name: '/p/:id', utm_source: 'newsletter' }]);
  });

  it('records nothing for a catch-all, no route, non-GET, non-2xx, prefetch, JSON', async () => {
    const catchAll = setup({}, { route: () => '/*' });
    await catchAll.call('/x');
    expect(await catchAll.events()).toEqual([]);

    const s = setup();
    await s.call('/other');
    await s.call('/p/1', {}, { method: 'POST', body: 'x' });
    await s.call('/p/1', { 'sec-purpose': 'prefetch' });
    await s.call('/p/1', { purpose: 'prefetch' });
    expect(await s.events()).toEqual([]);

    const missing = setup({}, {}, () => new Response('no', { status: 404 }));
    await missing.call('/p/1');
    const json = setup({}, {}, () => Response.json({}));
    await json.call('/p/1');
    expect(await missing.events()).toEqual([]);
    expect(await json.events()).toEqual([]);
  });

  it('answers basePath through the core: API with authorize, dashboard, collector', async () => {
    const { call, events } = setup(
      { collector: { routes: ['/p/:id'] } },
      { route: () => '/never' },
    );
    const meta = await call('/zw/api/v1/meta');
    expect(meta.status).toBe(200);
    expect(((await meta.json()) as { profile: string }).profile).toBe(
      'product',
    );
    const page = await call('/zw/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    const beacon = await call(
      '/zw/collect',
      { 'content-type': 'text/plain' },
      { method: 'POST', body: JSON.stringify({ route: '/p/:id' }) },
    );
    expect(beacon.status).toBe(204);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('denies when authorize does, and falls through outside a custom basePath', async () => {
    const { call } = setup({ basePath: '/admin/a', authorize: () => false });
    expect((await call('/admin/a/api/v1/meta')).status).toBe(403);
    expect(await (await call('/zw/api/v1/meta')).text()).toBe('<html></html>');
  });

  it("a prefix sibling of basePath is the app's, not the core's", async () => {
    const { call } = setup();
    expect(await (await call('/zwx/api/v1/meta')).text()).toBe('<html></html>');
  });

  it('passes a binary, streamed app response through untouched', async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 100));
        c.enqueue(bytes.slice(100));
        c.close();
      },
    });
    const { call } = setup(
      {},
      {},
      () =>
        new Response(stream, {
          headers: { 'content-type': 'application/octet-stream' },
        }),
    );
    const res = await call('/p/1');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it('hands the client address to the core and to waitUntil', async () => {
    const waited: Promise<unknown>[] = [];
    const seen: unknown[] = [];
    const { call, events, zw } = setup(
      { authorize: (req) => (seen.push(req), true) },
      {
        clientAddress: (_r, env) => (env === 'env' ? '203.0.113.7' : undefined),
        waitUntil: (p) => waited.push(p),
      },
    );
    const record = zw.record.bind(zw);
    const addresses: (string | undefined)[] = [];
    zw.record = (input) => {
      addresses.push(input.remoteAddress);
      return record(input);
    };
    await call('/p/1');
    await call('/zw/api/v1/meta');
    expect(addresses).toEqual(['203.0.113.7']);
    expect(waited).toHaveLength(1);
    expect(seen[0]).toBeInstanceOf(Request);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('without clientAddress the view is still recorded, with no address', async () => {
    const { zw, call, events } = setup();
    const inputs: (string | undefined)[] = [];
    const record = zw.record.bind(zw);
    zw.record = (input) => {
      inputs.push(input.remoteAddress);
      return record(input);
    };
    await call('/p/1', { 'x-forwarded-for': '203.0.113.9' });
    expect(inputs).toEqual([undefined]);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('never fails the response when recording or its helpers fail', async () => {
    const failing = setup({
      profile: 'internal-betrvg',
      identify: () => {
        throw new Error('session store down');
      },
    });
    expect((await failing.call('/p/1')).status).toBe(200);
    await failing.events();
    expect(failing.warnings.map((w) => w.code)).toEqual(['record_failed']);

    const route = setup(
      {},
      {
        route: () => {
          throw new Error('router gone');
        },
      },
    );
    expect((await route.call('/p/1')).status).toBe(200);
    expect(route.warnings.map((w) => w.code)).toEqual(['record_failed']);

    const address = setup(
      {},
      {
        clientAddress: () => {
          throw new Error('no address');
        },
      },
    );
    expect((await address.call('/p/1')).status).toBe(200);
    expect(address.warnings.map((w) => w.code)).toEqual(['record_failed']);
    expect(await address.events()).toEqual(['view /p/:id']);
  });

  it('requires a core', () => {
    expect(() =>
      withZaehlwerk(
        undefined as unknown as Zaehlwerk,
        { route: () => null },
        () => new Response(),
      ),
    ).toThrow(TypeError);
  });
});

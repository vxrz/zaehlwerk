import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { zaehlwerkNode } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const open: Zaehlwerk[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  for (const zw of open.splice(0)) await zw.close();
});

function setup(
  extra: Partial<ZaehlwerkConfig> = {},
  app?: (req: IncomingMessage, res: ServerResponse) => string | null,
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
  // Responses still open: record() runs on 'finish', which can come after
  // the client has the response, so events() waits for 'close' first.
  const closing: Promise<unknown>[] = [];
  const record = zw.record.bind(zw);
  zw.record = (input) => {
    const p = record(input);
    pending.push(p.catch(() => undefined));
    return p;
  };
  const node = zaehlwerkNode(zw);
  const server = createServer((req, res) => {
    closing.push(new Promise((r) => res.once('close', r)));
    void (async () => {
      if (await node.handle(req, res)) return;
      // The host's own "router": the route template it matched.
      const route = app?.(req, res) ?? null;
      node.record(req, res, route);
      if (res.writableEnded) return;
      const url = req.url ?? '';
      if (url.startsWith('/bin')) {
        res.setHeader('content-type', 'application/octet-stream');
        res.end(Buffer.from(Array.from({ length: 256 }, (_, i) => i)));
        return;
      }
      if (url.startsWith('/json')) {
        res.setHeader('content-type', 'application/json');
        res.end('{}');
        return;
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.statusCode = url.startsWith('/missing') ? 404 : 200;
      res.end('<html></html>');
    })();
  });
  servers.push(server);
  const ready = new Promise<string>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(
        `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      );
    });
  });
  const events = async () => {
    await Promise.all(closing.splice(0));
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
  return { zw, warnings, events, base: () => ready, closing };
}

/** A raw request, so the Host header can be anything. */
function raw(base: string, path: string, host: string) {
  const { port } = new URL(base);
  return new Promise<{ status: number; type: string; body: string }>(
    (resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port, path, headers: { host, 'user-agent': UA } },
        (res) => {
          let body = '';
          res.on('data', (c: Buffer) => (body += c.toString()));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              type: String(res.headers['content-type']),
              body,
            });
          });
        },
      );
      req.on('error', reject);
      req.end();
    },
  );
}

const get = (url: string, headers: Record<string, string> = {}, init = {}) =>
  fetch(url, { headers: { 'user-agent': UA, ...headers }, ...init });

describe('zaehlwerk/node', () => {
  it('records the host-given template, not the raw path', async () => {
    const { events, base } = setup({}, (req) =>
      req.url?.startsWith('/processes/') ? '/processes/:id' : null,
    );
    const b = await base();
    expect((await get(`${b}/processes/4711?tab=runs`)).status).toBe(200);
    expect(await events()).toEqual(['view /processes/:id']);
  });

  it('records nothing for catch-all routes, no route, non-GET, non-2xx, prefetch, JSON', async () => {
    const { events, base } = setup({}, (req) =>
      req.url === '/any/thing' ? '/*' : '/p/:id',
    );
    const b = await base();
    await get(`${b}/any/thing`);
    await get(`${b}/p/1`, {}, { method: 'POST', body: 'x' });
    await get(`${b}/missing`);
    await get(`${b}/p/1`, { 'sec-purpose': 'prefetch' });
    await get(`${b}/p/1`, { purpose: 'prefetch' });
    await get(`${b}/json`);
    expect(await events()).toEqual([]);
    await get(`${b}/p/2`);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('a request with no route is not recorded', async () => {
    const { events, base } = setup();
    await get(`${await base()}/whatever`);
    expect(await events()).toEqual([]);
  });

  it('answers the API and dashboard under basePath and does not record them', async () => {
    const seen: string[] = [];
    const { events, base } = setup(
      {
        authorize: (req) => {
          seen.push(typeof req);
          return true;
        },
      },
      () => '/never',
    );
    const b = await base();
    const meta = await get(`${b}/zw/api/v1/meta`);
    expect(meta.status).toBe(200);
    expect(((await meta.json()) as { profile: string }).profile).toBe(
      'product',
    );
    expect(seen.length).toBeGreaterThan(0);
    const page = await get(`${b}/zw/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await events()).toEqual([]);
  });

  it('respects authorize and honors a custom basePath', async () => {
    const { base } = setup({ basePath: '/admin/a', authorize: () => false });
    const b = await base();
    expect((await get(`${b}/admin/a/api/v1/meta`)).status).toBe(403);
    // Outside basePath: falls through to the host.
    const res = await get(`${b}/zw/api/v1/meta`);
    expect(await res.text()).toBe('<html></html>');
  });

  it('streams a body into the collector and lets the core judge its limit', async () => {
    const { events, base } = setup({ collector: { routes: ['/p/:id'] } });
    const b = await base();
    const post = (body: string) =>
      get(
        `${b}/zw/collect`,
        { 'content-type': 'text/plain' },
        {
          method: 'POST',
          body,
        },
      );
    expect((await post(JSON.stringify({ route: '/p/:id' }))).status).toBe(204);
    expect(await events()).toEqual(['view /p/:id']);
    expect((await post('x'.repeat(2000))).status).toBe(413);
    // Above the bridge's own 64 KiB cap.
    expect((await post('x'.repeat(70_000))).status).toBe(413);
  });

  it('round-trips a binary body outside the mount untouched', async () => {
    const { base } = setup();
    const res = await get(`${await base()}/bin`);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual(
      Array.from({ length: 256 }, (_, i) => i),
    );
  });

  it('answers HEAD with no body and unknown mount paths with 404', async () => {
    const { base } = setup();
    const b = await base();
    const res = await get(`${b}/zw/api/v1/meta`, {}, { method: 'HEAD' });
    expect(res.status).toBe(405); // the core allows GET only
    expect(await res.text()).toBe('');
    expect((await get(`${b}/zw/nope`)).status).toBe(404);
  });

  it('never fails the response when recording fails; warns record_failed', async () => {
    const { events, warnings, base } = setup(
      {
        profile: 'internal-betrvg',
        identify: () => {
          throw new Error('session store down');
        },
      },
      () => '/a',
    );
    const res = await get(`${await base()}/a`);
    expect(res.status).toBe(200);
    await events();
    expect(warnings.map((w) => w.code)).toEqual(['record_failed']);
  });

  it('does not read x-forwarded-for itself: the core trustProxy does', async () => {
    const { events, base } = setup({ trustProxy: false }, () => '/a');
    await get(`${await base()}/a`, { 'x-forwarded-for': '203.0.113.9' });
    expect(await events()).toEqual(['view /a']);
  });

  it('decides the mount on the path alone: a prefix sibling falls through', async () => {
    const { events, base } = setup({}, () => '/zwx');
    const res = await get(`${await base()}/zwx/api/v1/meta`);
    expect(await res.text()).toBe('<html></html>');
    expect(await events()).toEqual(['view /zwx']);
  });

  it('a crafted Host header cannot move a request into or out of basePath', async () => {
    const { events, base } = setup({}, () => '/p');
    const b = await base();
    // Host smuggling a path: the request for /p stays the host's.
    const smuggled = await raw(b, '/p', 'x/zw/api/v1/meta?');
    expect(smuggled.body).toBe('<html></html>');
    // Host with a path of its own: /zw/... is still answered by the core.
    const mounted = await raw(b, '/zw/api/v1/meta', 'a/x');
    expect(mounted.status).toBe(200);
    expect(mounted.type).toContain('application/json');
    expect(await events()).toEqual(['view /p']);
  });

  it('records a response once even if record is called twice', async () => {
    const { zw, events, closing } = setup();
    const node = zaehlwerkNode(zw);
    const server = createServer((req, res) => {
      closing.push(new Promise((r) => res.once('close', r)));
      node.record(req, res, '/twice');
      node.record(req, res, '/twice');
      res.setHeader('content-type', 'text/html');
      res.end('<html></html>');
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = String((server.address() as AddressInfo).port);
    await (await get(`http://127.0.0.1:${port}/twice`)).text();
    expect(await events()).toEqual(['view /twice']);
  });

  it('requires a core', () => {
    expect(() => zaehlwerkNode(undefined as unknown as Zaehlwerk)).toThrow(
      TypeError,
    );
  });
});

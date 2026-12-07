import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import Router from '@koa/router';
import Koa from 'koa';
import type { Middleware } from 'koa';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { describeZ11 } from '../internal/z11.fixture.js';
import { zaehlwerkKoa } from './index.js';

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

/** Starts `app` on a free port; the caller closes it through `servers`. */
async function listen(app: Koa): Promise<string> {
  const server = createServer((req, res) => {
    void app.callback()(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

function setup(
  routes: (router: Router, zw: Zaehlwerk, app: Koa) => void,
  extra: Partial<ZaehlwerkConfig> = {},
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
  const closing: Promise<unknown>[] = [];
  const record = zw.record.bind(zw);
  zw.record = (input) => {
    const p = record(input);
    pending.push(p.catch(() => undefined));
    return p;
  };
  const app = new Koa();
  app.use(async (ctx, next) => {
    closing.push(new Promise((r) => ctx.res.once('close', r)));
    await next();
  });
  app.use(zaehlwerkKoa(zw));
  const router = new Router();
  routes(router, zw, app);
  app.use(router.routes());
  // record() runs on 'finish', which can come after the client has the
  // response: wait for 'close', then for the pending records.
  const events = async () => {
    await Promise.all(closing.splice(0));
    await Promise.all(pending.splice(0));
    return (
      database
        .prepare('SELECT kind, name FROM zw_events ORDER BY id')
        .all() as { kind: string; name: string }[]
    ).map((r) => `${r.kind} ${r.name}`);
  };
  return { zw, warnings, events, base: () => listen(app) };
}

const html =
  (body = '<html></html>'): Middleware =>
  (ctx) => {
    ctx.type = 'html';
    ctx.body = body;
  };

const get = (url: string, headers: Record<string, string> = {}, init = {}) =>
  fetch(url, { headers: { 'user-agent': UA, ...headers }, ...init });

describe('zaehlwerk/koa', () => {
  it('records the route template, not the raw path', async () => {
    const { events, base } = setup((r) => {
      r.get('/processes/:id', html());
    });
    const b = await base();
    expect((await get(`${b}/processes/4711?tab=runs`)).status).toBe(200);
    expect(await events()).toEqual(['view /processes/:id']);
  });

  it('puts the prefix of nested routers into the template', async () => {
    const { events, base } = setup((r) => {
      const inner = new Router();
      inner.get('/runs/:run', html());
      inner.get('/', html());
      r.use('/app/processes/:id', inner.routes());
    });
    const b = await base();
    await get(`${b}/app/processes/7/runs/9`);
    await get(`${b}/app/processes/7`);
    expect(await events()).toEqual([
      'view /app/processes/:id/runs/:run',
      'view /app/processes/:id',
    ]);
  });

  it('records nothing for catch-alls', async () => {
    const { events, base } = setup((r) => {
      r.get('/files/{*rest}', html());
      r.get('/{*splat}', html());
    });
    const b = await base();
    // A catch-all alone is no view; after a fixed prefix the core keeps the
    // prefix and `*`.
    await get(`${b}/anything/else`);
    expect(await events()).toEqual([]);
    await get(`${b}/files/a/b`);
    expect(await events()).toEqual(['view /files/*']);
  });

  it('records nothing when only middleware answered or nothing matched', async () => {
    const { events, base } = setup((_r, _zw, app) => {
      app.use(html());
    });
    const b = await base();
    expect((await get(`${b}/mw/x`)).status).toBe(200);
    expect(await events()).toEqual([]);
    const none = setup(() => undefined);
    expect((await get(`${await none.base()}/nothing`)).status).toBe(404);
    expect(await none.events()).toEqual([]);
  });

  it('records nothing for non-GET, non-2xx, prefetch and JSON', async () => {
    const { events, base } = setup((r) => {
      r.all('/p/:id', html());
      r.get('/json/:id', (ctx) => {
        ctx.body = {};
      });
      r.get('/gone/:id', (ctx) => {
        ctx.status = 404;
        ctx.type = 'html';
        ctx.body = 'x';
      });
    });
    const b = await base();
    await get(`${b}/p/1`, {}, { method: 'POST', body: 'x' });
    await get(`${b}/gone/1`);
    await get(`${b}/p/1`, { 'sec-purpose': 'prefetch' });
    await get(`${b}/p/1`, { purpose: 'prefetch' });
    await get(`${b}/json/1`);
    expect(await events()).toEqual([]);
    await get(`${b}/p/2`);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('records nothing for HEAD', async () => {
    const { events, base } = setup((r) => {
      r.get('/p/:id', html());
    });
    const b = await base();
    expect((await get(`${b}/p/1`, {}, { method: 'HEAD' })).status).toBe(200);
    expect(await events()).toEqual([]);
    await get(`${b}/p/2`);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('records nothing when a downstream handler throws', async () => {
    const { events, base } = setup((r) => {
      r.get('/err/:id', () => {
        throw new Error('boom');
      });
      r.get('/ok/:id', html());
    }, {});
    const b = await base();
    expect((await get(`${b}/err/1`)).status).toBe(500);
    expect(await events()).toEqual([]);
    await get(`${b}/ok/1`);
    expect(await events()).toEqual(['view /ok/:id']);
  });

  it('answers meta and the dashboard page, and does not record them', async () => {
    const { events, base } = setup((r) => {
      r.get('/{*splat}', html());
    });
    const b = await base();
    const meta = await get(`${b}/zw/api/v1/meta`);
    expect(meta.status).toBe(200);
    expect(((await meta.json()) as { profile: string }).profile).toBe(
      'product',
    );
    const page = await get(`${b}/zw/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await events()).toEqual([]);
  });

  it('respects authorize and a custom basePath', async () => {
    const { base } = setup(
      (r) => {
        r.get('/zw/api/v1/meta', html('host'));
      },
      { basePath: '/admin/a', authorize: () => false },
    );
    const b = await base();
    expect((await get(`${b}/admin/a/api/v1/meta`)).status).toBe(403);
    expect(await (await get(`${b}/zw/api/v1/meta`)).text()).toBe('host');
  });

  it('takes the collector beacon by POST and lets the core judge the body', async () => {
    const { events, base } = setup(() => undefined, {
      collector: { routes: ['/p/:id'] },
    });
    const b = await base();
    const post = (body: string) =>
      get(
        `${b}/zw/collect`,
        { 'content-type': 'text/plain' },
        { method: 'POST', body },
      );
    expect((await post(JSON.stringify({ route: '/p/:id' }))).status).toBe(204);
    expect(await events()).toEqual(['view /p/:id']);
    expect((await post('x'.repeat(2000))).status).toBe(413);
  });

  it('falls through outside basePath, including a prefix sibling', async () => {
    const { events, base } = setup((r) => {
      r.get('/zwx/:id', html('sibling'));
    });
    const b = await base();
    expect(await (await get(`${b}/zwx/1`)).text()).toBe('sibling');
    expect(await events()).toEqual(['view /zwx/:id']);
  });

  it('never fails the response when recording fails; warns record_failed', async () => {
    const { events, warnings, base } = setup(
      (r) => {
        r.get('/a', html());
      },
      {
        profile: 'internal-betrvg',
        identify: () => {
          throw new Error('session store down');
        },
      },
    );
    expect((await get(`${await base()}/a`)).status).toBe(200);
    await events();
    expect(warnings.map((w) => w.code)).toEqual(['record_failed']);
  });

  it('lets track() find the request in sync and async handlers', async () => {
    const { events, base } = setup((r, zw) => {
      r.get('/sync/:id', (ctx) => {
        void zw.track('sync.seen');
        ctx.type = 'html';
        ctx.body = 'x';
      });
      r.get('/async/:id', async (ctx) => {
        await new Promise((res) => setTimeout(res, 5));
        await zw.track('async.seen');
        await new Promise((res) => setImmediate(res));
        await zw.track('async.again');
        ctx.type = 'html';
        ctx.body = 'x';
      });
    });
    const b = await base();
    await get(`${b}/sync/1`);
    await get(`${b}/async/1`);
    const seen = await events();
    expect(seen).toContain('event sync.seen');
    expect(seen).toContain('event async.seen');
    expect(seen).toContain('event async.again');
  });

  it('requires a Zählwerk core', () => {
    expect(() => zaehlwerkKoa(undefined as unknown as Zaehlwerk)).toThrow(
      /core is required/,
    );
  });
});

describeZ11('zaehlwerk/koa', async (zw, route) => {
  const app = new Koa();
  app.use(zaehlwerkKoa(zw));
  if (route !== null) {
    const router = new Router();
    router.register(
      route.path.replace(/\*$/, '{*splat}'),
      [route.method],
      (ctx) => {
        ctx.status = route.status;
        ctx.type = route.contentType;
        ctx.body = '{}';
      },
    );
    app.use(router.routes());
  }
  const url = await listen(app);
  return {
    url,
    close: async () => {
      for (const s of servers.splice(0)) {
        s.closeAllConnections();
        await new Promise((r) => s.close(r));
      }
    },
  };
});

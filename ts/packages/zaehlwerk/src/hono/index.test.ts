import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { routeTemplate, zaehlwerkHono } from './index.js';
import type { ZaehlwerkHonoOptions } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

function setup(
  routes: (app: Hono, zw: Zaehlwerk) => void,
  extra: Partial<ZaehlwerkConfig> = {},
  options: ZaehlwerkHonoOptions = {},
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
  const app = new Hono();
  app.use(zaehlwerkHono(zw, options));
  routes(app, zw);
  const events = async () => {
    await Promise.all(pending.splice(0));
    return (
      database
        .prepare('SELECT kind, name FROM zw_events ORDER BY id')
        .all() as { kind: string; name: string }[]
    ).map((r) => `${r.kind} ${r.name}`);
  };
  const get = (path: string, headers: Record<string, string> = {}, init = {}) =>
    app.request(`http://localhost${path}`, {
      headers: { 'user-agent': UA, ...headers },
      ...init,
    });
  return { zw, warnings, events, get, app };
}

describe('routeTemplate', () => {
  it('drops constraints and optional markers, keeps catch-alls', () => {
    expect(routeTemplate('/p/:id{[0-9]{3}}/x')).toBe('/p/:id/x');
    expect(routeTemplate('/p/:id?')).toBe('/p/:id');
    expect(routeTemplate('/files/:rest{.*}')).toBe('/files/*');
    expect(routeTemplate('/files/*')).toBe('/files/*');
  });
});

describe('zaehlwerk/hono', () => {
  it('records the route template, not the raw path', async () => {
    const { events, get } = setup((app) => {
      app.get('/processes/:id', (c) => c.html('<p>x</p>'));
    });
    expect((await get('/processes/4711?tab=runs')).status).toBe(200);
    expect(await events()).toEqual(['view /processes/:id']);
  });

  it('includes the prefix of route() mounts and strips constraints', async () => {
    const { events, get } = setup((app) => {
      const inner = new Hono();
      inner.get('/runs/:run{[0-9]+}', (c) => c.html('x'));
      const api = new Hono();
      api.route('/processes/:id', inner);
      app.route('/app', api);
    });
    await get('/app/processes/7/runs/9');
    expect(await events()).toEqual(['view /app/processes/:id/runs/:run']);
  });

  it('records nothing for catch-alls, middleware only and 404s', async () => {
    const { events, get } = setup((app) => {
      app.use('/mw/*', async (_c, next) => {
        await next();
      });
      app.get('/known/:id', (c) => c.html('x'));
      app.get('*', (c) => c.html('x'));
    });
    await get('/anything/else');
    await get('/mw/x');
    expect(await events()).toEqual([]);

    const other = setup((app) => {
      app.use('/*', async (_c, next) => {
        await next();
      });
    });
    expect((await other.get('/nothing')).status).toBe(404);
    expect(await other.events()).toEqual([]);
  });

  it('records the route that answered, not a catch-all registered after it', async () => {
    const { events, get } = setup((app) => {
      app.get('/known/:id', (c) => c.html('x'));
      app.get('*', (c) => c.html('x'));
    });
    await get('/known/1');
    expect(await events()).toEqual(['view /known/:id']);
  });

  it('keeps a prefix catch-all as prefix and *, like the core rule', async () => {
    const { events, get } = setup((app) => {
      app.get('/files/*', (c) => c.html('x'));
    });
    await get('/files/a/b');
    expect(await events()).toEqual(['view /files/*']);
  });

  it('records nothing for non-GET, non-2xx, prefetch and JSON', async () => {
    const { events, get } = setup((app) => {
      app.all('/p/:id', (c) => c.html('x'));
      app.post('/p/:id', (c) => c.html('x'));
      app.get('/json/:id', (c) => c.json({}));
      app.get('/gone/:id', (c) => c.html('x', 404));
    });
    await get('/p/1', {}, { method: 'POST', body: 'x' });
    await get('/gone/1');
    await get('/p/1', { 'sec-purpose': 'prefetch' });
    await get('/json/1');
    expect(await events()).toEqual([]);
  });

  it('answers meta and the dashboard page, and does not record them', async () => {
    const { events, get } = setup((app) => {
      app.get('/:any{.*}', (c) => c.html('x'));
    });
    const meta = await get('/zw/api/v1/meta');
    expect(meta.status).toBe(200);
    expect(((await meta.json()) as { profile: string }).profile).toBe(
      'product',
    );
    const page = await get('/zw/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await events()).toEqual([]);
  });

  it('respects authorize and a custom basePath', async () => {
    const { get } = setup(
      (app) => {
        app.get('/zw/api/v1/meta', (c) => c.text('host'));
      },
      { basePath: '/admin/a', authorize: () => false },
    );
    expect((await get('/admin/a/api/v1/meta')).status).toBe(403);
    expect(await (await get('/zw/api/v1/meta')).text()).toBe('host');
  });

  it('takes the collector beacon by POST', async () => {
    const { events, get } = setup(() => undefined, {
      collector: { routes: ['/p/:id'] },
    });
    const post = (body: string) =>
      get(
        '/zw/collect',
        { 'content-type': 'text/plain' },
        { method: 'POST', body },
      );
    expect((await post(JSON.stringify({ route: '/p/:id' }))).status).toBe(204);
    expect(await events()).toEqual(['view /p/:id']);
    expect((await post('x'.repeat(2000))).status).toBe(413);
  });

  it('falls through outside basePath, including a prefix sibling', async () => {
    const { events, get } = setup((app) => {
      app.get('/zwx/:id', (c) => c.html('sibling'));
    });
    expect(await (await get('/zwx/1')).text()).toBe('sibling');
    expect(await events()).toEqual(['view /zwx/:id']);
  });

  it('passes the address from clientAddress to the core, and survives its failure', async () => {
    const seen: (string | undefined)[] = [];
    const a = setup(
      (app) => {
        app.get('/a', (c) => c.html('x'));
      },
      {},
      { clientAddress: () => '203.0.113.7' },
    );
    const record = a.zw.record.bind(a.zw);
    a.zw.record = (input) => {
      seen.push(input.remoteAddress);
      return record(input);
    };
    await a.get('/a');
    expect(seen).toEqual(['203.0.113.7']);

    const b = setup(
      (app) => {
        app.get('/a', (c) => c.html('x'));
      },
      {},
      {
        clientAddress: () => {
          throw new Error('no conninfo');
        },
      },
    );
    expect((await b.get('/a')).status).toBe(200);
    await b.events();
    expect(b.warnings.map((w) => w.code)).toContain('record_failed');
  });

  it('never fails the response when recording fails; warns record_failed', async () => {
    const { events, warnings, get } = setup(
      (app) => {
        app.get('/a', (c) => c.html('x'));
      },
      {
        profile: 'internal-betrvg',
        identify: () => {
          throw new Error('session store down');
        },
      },
    );
    expect((await get('/a')).status).toBe(200);
    await events();
    expect(warnings.map((w) => w.code)).toEqual(['record_failed']);
  });

  it('keeps a Workers-style executionCtx alive until recording is done', async () => {
    const { app, events } = setup((a) => {
      a.get('/a', (c) => c.html('x'));
    });
    const waited: Promise<unknown>[] = [];
    const res = await app.fetch(
      new Request('http://localhost/a', { headers: { 'user-agent': UA } }),
      {},
      {
        waitUntil: (p: Promise<unknown>) => waited.push(p),
        passThroughOnException: () => undefined,
        props: {},
      },
    );
    expect(res.status).toBe(200);
    expect(waited).toHaveLength(1);
    await Promise.all(waited);
    expect(await events()).toEqual(['view /a']);
  });

  it('lets track() find the request in sync and async handlers', async () => {
    const { events, get } = setup((app, zw) => {
      app.get('/sync/:id', (c) => {
        void zw.track('sync.seen');
        return c.html('x');
      });
      app.get('/async/:id', async (c) => {
        await new Promise((r) => setTimeout(r, 5));
        await zw.track('async.seen');
        return c.html('x');
      });
    });
    await get('/sync/1');
    await get('/async/1');
    const seen = await events();
    expect(seen).toContain('event sync.seen');
    expect(seen).toContain('event async.seen');
  });
});

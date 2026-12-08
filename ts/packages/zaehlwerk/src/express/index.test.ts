import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import type { Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { zaehlwerkExpress } from './index.js';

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
  routes: (app: Express, zw: Zaehlwerk) => void,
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
  const app = express();
  app.use((_req, res, next) => {
    closing.push(new Promise((r) => res.once('close', r)));
    next();
  });
  app.use(zaehlwerkExpress(zw));
  routes(app, zw);
  const server = createServer(app);
  servers.push(server);
  const ready = new Promise<string>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(
        `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      );
    });
  });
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
  return { zw, warnings, events, base: () => ready };
}

const html = (body = '<html></html>') =>
  ((_req, res) => {
    res.type('html').send(body);
  }) satisfies express.RequestHandler;

const get = (url: string, headers: Record<string, string> = {}, init = {}) =>
  fetch(url, { headers: { 'user-agent': UA, ...headers }, ...init });

describe('zaehlwerk/express', () => {
  it('records the route template, not the raw path', async () => {
    const { events, base } = setup((app) => {
      app.get('/processes/:id', html());
    });
    const b = await base();
    expect((await get(`${b}/processes/4711?tab=runs`)).status).toBe(200);
    expect(await events()).toEqual(['view /processes/:id']);
  });

  it('hands the original URL to the core, also under a nested router', async () => {
    const { zw, events, base } = setup(
      (app) => {
        const api = express.Router();
        api.get('/processes/:id', html());
        app.use('/app', api);
      },
      { utmSource: true },
    );
    const urls: (string | undefined)[] = [];
    const record = zw.record.bind(zw);
    zw.record = (input) => {
      urls.push(input.url);
      return record(input);
    };
    const b = await base();
    await get(`${b}/app/processes/7?utm_source=Newsletter`);
    expect(await events()).toEqual(['view /app/processes/:id']);
    expect(urls).toEqual(['/app/processes/7?utm_source=Newsletter']);
  });

  it('puts the mount path of nested routers into the template', async () => {
    const { events, base } = setup((app) => {
      const inner = express.Router();
      inner.get('/runs/:run', html());
      inner.get('/', html());
      const api = express.Router();
      api.use('/processes/:id', inner);
      app.use('/app', api);
    });
    const b = await base();
    await get(`${b}/app/processes/7/runs/9`);
    await get(`${b}/app/processes/7`);
    expect(await events()).toEqual([
      'view /app/processes/:id/runs/:run',
      'view /app/processes/:id',
    ]);
  });

  it('records nothing when an error handler answers for a nested route', async () => {
    const { events, base } = setup((app) => {
      const r = express.Router();
      r.get('/err', (_req, _res, next) => {
        next(new Error('boom'));
      });
      app.use('/a', r);
      app.get('/err', html());
      // Express knows an error handler by its four parameters.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      app.use(((_err, _req, res, _next) => {
        res.type('html').send('<html>sorry</html>');
      }) satisfies express.ErrorRequestHandler);
    });
    const b = await base();
    // The router resets baseUrl before the error handler; req.route is
    // still /err under /a, which is no top-level /err.
    expect((await get(`${b}/a/err`)).status).toBe(200);
    expect(await events()).toEqual([]);
    await get(`${b}/err`);
    expect(await events()).toEqual(['view /err']);
  });

  it('keeps param routers and mergeParams on their templates', async () => {
    const { events, base } = setup((app) => {
      const r = express.Router({ mergeParams: true });
      r.get('/q', html());
      app.use('/processes/:id', r);
    });
    await get(`${await base()}/processes/4711/q`);
    expect(await events()).toEqual(['view /processes/:id/q']);
  });

  it('records nothing for catch-alls, middleware, static files and 404s', async () => {
    const { events, base } = setup((app) => {
      app.get('/known/:id', html());
      app.get('/files/{*rest}', html());
      app.get('/glob/*splat', html());
      const sub = express.Router();
      sub.get('/{*splat}', html());
      app.use('/sub', sub);
      app.get('/{*splat}', html());
    });
    const b = await base();
    // A catch-all alone is no view; after a fixed prefix the core keeps the
    // prefix and `*`.
    await get(`${b}/anything/else`);
    await get(`${b}/glob/a/b`);
    await get(`${b}/sub/x`);
    expect(await events()).toEqual(['view /glob/*', 'view /sub/*']);
    await get(`${b}/files/a/b`);
    expect(await events()).toEqual([
      'view /glob/*',
      'view /sub/*',
      'view /files/*',
    ]);
  });

  it('records nothing when only middleware answered or nothing matched', async () => {
    const { events, base } = setup((app) => {
      app.use('/mw', (_req, res) => {
        res.type('html').send('<html></html>');
      });
      app.use(express.static('/nonexistent-dir'));
    });
    const b = await base();
    expect((await get(`${b}/mw/x`)).status).toBe(200);
    expect((await get(`${b}/nothing`)).status).toBe(404);
    expect(await events()).toEqual([]);
  });

  it('records nothing for non-GET, non-2xx, prefetch and JSON', async () => {
    const { events, base } = setup((app) => {
      app.all('/p/:id', html());
      app.get('/json/:id', (_req, res) => {
        res.json({});
      });
      app.get('/gone/:id', (_req, res) => {
        res.status(404).type('html').send('x');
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

  it('answers meta and the dashboard page, and does not record them', async () => {
    const { events, base } = setup((app) => {
      app.get('/{*splat}', html());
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
      (app) => {
        app.get('/zw/api/v1/meta', html('host'));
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
    const { events, base } = setup((app) => {
      app.get('/zwx/:id', html('sibling'));
    });
    const b = await base();
    expect(await (await get(`${b}/zwx/1`)).text()).toBe('sibling');
    expect(await events()).toEqual(['view /zwx/:id']);
  });

  it('never fails the response when recording fails; warns record_failed', async () => {
    const { events, warnings, base } = setup(
      (app) => {
        app.get('/a', html());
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
    const { events, base } = setup((app, zw) => {
      app.get('/sync/:id', (_req, res) => {
        void zw.track('sync.seen');
        res.type('html').send('x');
      });
      app.get('/async/:id', async (_req, res) => {
        await new Promise((r) => setTimeout(r, 5));
        await zw.track('async.seen');
        await new Promise((r) => setImmediate(r));
        await zw.track('async.again');
        res.type('html').send('x');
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
});

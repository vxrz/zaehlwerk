import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import {
  createApp,
  createRouter,
  defineEventHandler,
  setResponseHeader,
  setResponseStatus,
  toNodeListener,
} from 'h3';
import type { App, H3Event, Router } from 'h3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { describeZ11 } from '../internal/z11.fixture.js';
import {
  pageviewForRoute,
  routeTemplate,
  setPageRoute,
  zaehlwerkNuxt,
} from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const open: Zaehlwerk[] = [];
const servers: Server[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await closeServers();
  for (const zw of open.splice(0)) await zw.close();
});

async function closeServers(): Promise<void> {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
}

/** Serves an h3 app, the server Nitro builds Nuxt on, on a free port. */
async function listen(app: App): Promise<string> {
  const server = createServer(toNodeListener(app));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

const html = (event: H3Event, status = 200, type = 'text/html') => {
  setResponseStatus(event, status);
  setResponseHeader(event, 'content-type', type);
  return '<p>x</p>';
};

function setup(
  routes: (router: Router, zw: Zaehlwerk) => void,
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
  const nuxt = zaehlwerkNuxt(zw);
  const app = createApp();
  // As a Nitro server middleware: before the routes.
  app.use(
    defineEventHandler((event) => {
      closing.push(new Promise((r) => event.node.res.once('close', r)));
      return nuxt.handler(event);
    }),
  );
  const router = createRouter();
  routes(router, zw);
  app.use(router);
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
  return { zw, nuxt, warnings, events, base: () => listen(app) };
}

const get = (url: string, headers: Record<string, string> = {}, init = {}) =>
  fetch(url, { headers: { 'user-agent': UA, ...headers }, ...init });

describe('routeTemplate', () => {
  it.each([
    ['/', '/'],
    ['/processes/:id', '/processes/:id'],
    ['/processes/:id()', '/processes/:id'],
    ['/orders/:id(\\d+)/items', '/orders/:id/items'],
    ['/blog/:lang?', '/blog/:lang'],
    ['/docs/:path(.*)*', '/docs/*'],
    ['/docs/:path+', '/docs/*'],
    ['/docs/:path(.*)', '/docs/*'],
    ['/docs/**', '/docs/*'],
    ['/docs/**:rest', '/docs/*'],
    ['/**', '/*'],
  ])('%s is %s', (path, want) => {
    expect(routeTemplate(path)).toBe(want);
  });

  it.each([null, undefined, '', 'a/b', '/a-:id', '/:a-:b', '/:path(.*)*/x'])(
    'has no template for %s',
    (path) => {
      expect(routeTemplate(path)).toBeNull();
    },
  );
});

describe('zaehlwerk/nuxt', () => {
  it('records the route Nitro matched, not the raw path', async () => {
    const { events, base } = setup((r) => {
      r.get('/api/processes/:id', (e) => html(e));
    });
    const b = await base();
    expect((await get(`${b}/api/processes/4711?tab=runs`)).status).toBe(200);
    expect(await events()).toEqual(['view /api/processes/:id']);
  });

  it('prefers the vue-router path an app plugin set for a page', async () => {
    const { events, base } = setup((r) => {
      // Nitro's renderer is one catch-all route; the plugin knows the page.
      r.get('/**', (e) => {
        setPageRoute(e, '/users/:id()');
        return html(e);
      });
    });
    const b = await base();
    await get(`${b}/users/7`);
    expect(await events()).toEqual(['view /users/:id']);
  });

  it('records nothing for the catch-all renderer alone, or a 404', async () => {
    const { events, base } = setup((r) => {
      r.get('/**', (e) => html(e));
      r.get('/gone/:id', (e) => html(e, 404));
    });
    const b = await base();
    await get(`${b}/anything/else`);
    await get(`${b}/gone/1`);
    expect(await events()).toEqual([]);
  });

  it('answers under basePath without recording', async () => {
    const { events, base } = setup((r) => {
      r.get('/**', (e) => html(e));
    });
    const b = await base();
    const meta = await get(`${b}/zw/api/v1/meta`);
    expect(meta.status).toBe(200);
    expect(await meta.json()).toBeTypeOf('object');
    const dash = await get(`${b}/zw/`);
    expect(dash.headers.get('content-type')).toContain('text/html');
    expect(await events()).toEqual([]);
  });

  it('respects authorize and a custom basePath; a sibling prefix falls through', async () => {
    const { events, base } = setup(
      (r) => {
        r.get('/admin/ax/:id', (e) => html(e));
      },
      { basePath: '/admin/a', authorize: () => false },
    );
    const b = await base();
    expect((await get(`${b}/admin/a/api/v1/meta`)).status).toBe(403);
    expect((await get(`${b}/admin/ax/1`)).status).toBe(200);
    expect(await events()).toEqual(['view /admin/ax/:id']);
  });

  it('takes the collector beacon by POST', async () => {
    const { events, base } = setup(() => undefined, {
      collector: { routes: ['/p/:id'] },
    });
    const b = await base();
    const res = await get(
      `${b}/zw/collect`,
      { 'content-type': 'text/plain' },
      { method: 'POST', body: JSON.stringify({ route: '/p/:id' }) },
    );
    expect(res.status).toBe(204);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('never fails the response when recording fails; warns record_failed', async () => {
    const { events, warnings, base } = setup(
      (r) => {
        r.get('/a', (e) => html(e));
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

  it('gives track() the request through requestContext()', async () => {
    const identified: unknown[] = [];
    const { zw, nuxt, events, base } = setup(
      (r) => {
        r.get('/a', async (e) => {
          await zw.track('page.seen', undefined, {
            request: nuxt.requestContext(e),
          });
          return html(e);
        });
      },
      {
        profile: 'internal-betrvg',
        identify: (request) => {
          identified.push(request);
          return 'u1';
        },
      },
    );
    await get(`${await base()}/a`);
    expect(await events()).toContain('event page.seen');
    // identify() gets the node request, as on the view path.
    expect((identified[0] as IncomingMessage).url).toBe('/a');
    expect(identified[1]).toBe(identified[0]);
  });

  it('rejects a missing core', () => {
    expect(() => zaehlwerkNuxt(undefined as unknown as Zaehlwerk)).toThrow(
      TypeError,
    );
  });
});

describe('setPageRoute', () => {
  it('ignores a missing event and stores no raw path', () => {
    expect(() => {
      setPageRoute(undefined, '/a');
    }).not.toThrow();
    const event = { context: {} };
    setPageRoute(event, 'not/a/template');
    expect(event.context).toEqual({ zaehlwerkRoute: null });
  });
});

describe('pageviewForRoute', () => {
  const browser = () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon });
    vi.stubGlobal('document', { referrer: '' });
    vi.stubGlobal('location', { origin: 'http://localhost' });
    return sendBeacon;
  };

  it('sends the template of the last matched record', () => {
    const sendBeacon = browser();
    expect(
      pageviewForRoute(
        { matched: [{ path: '/users' }, { path: '/users/:id()' }] },
        { endpoint: '/admin/a/collect' },
      ),
    ).toBe(true);
    expect(sendBeacon).toHaveBeenCalledWith(
      '/admin/a/collect',
      JSON.stringify({ route: '/users/:id' }),
    );
  });

  it('sends nothing for a catch-all-less miss or without matches', () => {
    const sendBeacon = browser();
    expect(pageviewForRoute({ matched: [] })).toBe(false);
    expect(pageviewForRoute({ matched: [{ path: '/a-:id' }] })).toBe(false);
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});

describeZ11('zaehlwerk/nuxt', async (zw, route) => {
  const nuxt = zaehlwerkNuxt(zw);
  const app = createApp();
  app.use(defineEventHandler((event) => nuxt.handler(event)));
  if (route !== null) {
    const router = createRouter();
    router.use(route.path.replace(/\/\*$/, '/**'), (event) =>
      html(event, route.status, route.contentType),
    );
    app.use(router);
  }
  const url = await listen(app);
  return { url, close: closeServers };
});

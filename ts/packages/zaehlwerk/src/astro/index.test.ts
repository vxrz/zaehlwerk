import { DatabaseSync } from 'node:sqlite';
import type { APIContext } from 'astro';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { describeZ11 } from '../internal/z11.fixture.js';
import { serveWeb } from '../internal/web-server.fixture.js';
import { pageviewOnPageLoad, routeTemplate, zaehlwerkAstro } from './index.js';
import type { ZaehlwerkAstroOptions } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const open: Zaehlwerk[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const zw of open.splice(0)) await zw.close();
});

interface ContextInit {
  path: string;
  pattern: string;
  method?: string;
  address?: string | Error;
  body?: string;
}

/**
 * The part of Astro's APIContext the middleware reads, with real `Request`
 * and `URL` objects. Building Astro's own server needs a Vite build, so the
 * middleware is tested at its boundary.
 */
function contextFor(init: ContextInit): APIContext {
  const url = new URL(init.path, 'http://localhost');
  return {
    request: new Request(url, {
      method: init.method ?? 'GET',
      headers: { 'user-agent': UA },
      body: init.body ?? null,
    }),
    url,
    routePattern: init.pattern,
    get clientAddress() {
      if (init.address instanceof Error) throw init.address;
      return init.address ?? '203.0.113.7';
    },
  } as unknown as APIContext;
}

const page = () =>
  new Response('<p>x</p>', { headers: { 'content-type': 'text/html' } });

function setup(
  extra: Partial<ZaehlwerkConfig> = {},
  options: ZaehlwerkAstroOptions = {},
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
  const middleware = zaehlwerkAstro(zw, options);
  const events = async () => {
    await Promise.all(pending.splice(0));
    return (
      database
        .prepare('SELECT kind, name FROM zw_events ORDER BY id')
        .all() as { kind: string; name: string }[]
    ).map((r) => `${r.kind} ${r.name}`);
  };
  const run = async (
    init: ContextInit,
    next: (context: APIContext) => Response | Promise<Response> = page,
  ) => {
    const context = contextFor(init);
    return (await middleware(context, async () => next(context))) as Response;
  };
  return { zw, warnings, events, run };
}

describe('routeTemplate', () => {
  it('converts Astro route patterns', () => {
    expect(routeTemplate('/blog/[slug]')).toBe('/blog/:slug');
    expect(routeTemplate('/docs/[...path]')).toBe('/docs/*');
  });
});

describe('zaehlwerk/astro', () => {
  it('records context.routePattern as a template, not the raw path', async () => {
    const { events, run } = setup();
    const res = await run({
      path: '/processes/4711?tab=runs',
      pattern: '/processes/[id]',
    });
    expect(res.status).toBe(200);
    expect(await events()).toEqual(['view /processes/:id']);
  });

  it('reads the pattern after next(), so a rewrite counts as its target', async () => {
    const { events, run } = setup();
    await run({ path: '/old', pattern: '/old' }, (context) => {
      (context as { routePattern: string }).routePattern = '/new/[id]';
      return page();
    });
    expect(await events()).toEqual(['view /new/:id']);
  });

  it('records nothing for a catch-all, a mixed segment or a 404', async () => {
    const { events, run } = setup();
    await run({ path: '/anything/else', pattern: '/[...rest]' });
    await run({ path: '/post-1', pattern: '/post-[id]' });
    const res = await run(
      { path: '/nothing', pattern: '/404' },
      () => new Response('x', { status: 404 }),
    );
    expect(res.status).toBe(404);
    expect(await events()).toEqual([]);
  });

  it('answers under basePath without calling next or recording', async () => {
    const { events, run } = setup();
    const next = vi.fn(page);
    expect(
      (await run({ path: '/zw/api/v1/meta', pattern: '/[...rest]' }, next))
        .status,
    ).toBe(200);
    const dash = await run({ path: '/zw/', pattern: '/[...rest]' }, next);
    expect(dash.headers.get('content-type')).toContain('text/html');
    expect(next).not.toHaveBeenCalled();
    expect(await events()).toEqual([]);
  });

  it('respects authorize and a custom basePath; a sibling prefix falls through', async () => {
    const { events, run } = setup({
      basePath: '/admin/a',
      authorize: () => false,
    });
    expect(
      (await run({ path: '/admin/a/api/v1/meta', pattern: '/x' })).status,
    ).toBe(403);
    await run({ path: '/admin/ax/1', pattern: '/admin/ax/[id]' });
    expect(await events()).toEqual(['view /admin/ax/:id']);
  });

  it('takes the collector beacon by POST', async () => {
    const { events, run } = setup({ collector: { routes: ['/p/:id'] } });
    const res = await run({
      path: '/zw/collect',
      pattern: '/[...rest]',
      method: 'POST',
      body: JSON.stringify({ route: '/p/:id' }),
    });
    expect(res.status).toBe(204);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('passes the address, and survives clientAddress throwing', async () => {
    const { zw, run, events } = setup();
    const seen: (string | undefined)[] = [];
    const record = zw.record.bind(zw);
    zw.record = (input) => {
      seen.push(input.remoteAddress);
      return record(input);
    };
    await run({ path: '/a', pattern: '/a' });
    await run({ path: '/a', pattern: '/a', address: new Error('none') });
    expect(seen).toEqual(['203.0.113.7', undefined]);
    expect(await events()).toEqual(['view /a', 'view /a']);
  });

  it('never fails the response when recording fails; warns record_failed', async () => {
    const { events, warnings, run } = setup({
      profile: 'internal-betrvg',
      identify: () => {
        throw new Error('session store down');
      },
    });
    expect((await run({ path: '/a', pattern: '/a' })).status).toBe(200);
    await events();
    expect(warnings.map((w) => w.code)).toEqual(['record_failed']);
  });

  it('hands recording to waitUntil', async () => {
    const waited: Promise<unknown>[] = [];
    const { events, run } = setup({}, { waitUntil: (p) => waited.push(p) });
    await run({ path: '/a', pattern: '/a' });
    expect(waited).toHaveLength(1);
    await Promise.all(waited);
    expect(await events()).toEqual(['view /a']);
  });

  it('lets track() find the request while the page renders', async () => {
    const identified: unknown[] = [];
    const { zw, events, run } = setup({
      profile: 'internal-betrvg',
      identify: (request) => {
        identified.push(request);
        return 'u1';
      },
    });
    await run({ path: '/a', pattern: '/a' }, async (context) => {
      await new Promise((r) => setTimeout(r, 5));
      await zw.track('page.seen');
      identified.push(context.request);
      return new Response('x');
    });
    expect(await events()).toContain('event page.seen');
    expect(identified).toHaveLength(2);
    expect(new Set(identified).size).toBe(1);
  });

  it('rejects a missing core', () => {
    expect(() => zaehlwerkAstro(undefined as unknown as Zaehlwerk)).toThrow(
      TypeError,
    );
  });
});

describe('pageviewOnPageLoad', () => {
  function browser(route: string | null) {
    const sendBeacon = vi.fn(() => true);
    const listeners = new Map<string, () => void>();
    vi.stubGlobal('navigator', { sendBeacon });
    vi.stubGlobal('location', { origin: 'http://localhost' });
    vi.stubGlobal('document', {
      referrer: '',
      documentElement: { getAttribute: () => route },
      addEventListener: (type: string, fn: () => void) =>
        listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    });
    return { sendBeacon, fire: () => listeners.get('astro:page-load')?.() };
  }

  it('sends the template of client-side navigations, not the first load', () => {
    const { sendBeacon, fire } = browser('/blog/[slug]');
    const stop = pageviewOnPageLoad({ endpoint: '/admin/a/collect' });
    fire();
    expect(sendBeacon).not.toHaveBeenCalled();
    fire();
    expect(sendBeacon).toHaveBeenCalledWith(
      '/admin/a/collect',
      JSON.stringify({ route: '/blog/:slug' }),
    );
    stop();
    expect(fire()).toBeUndefined();
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });

  it('sends the first load with enter, and nothing without a template', () => {
    const a = browser('/a');
    pageviewOnPageLoad({ enter: true });
    a.fire();
    expect(a.sendBeacon).toHaveBeenCalledTimes(1);
    const b = browser(null);
    pageviewOnPageLoad({ enter: true });
    b.fire();
    expect(b.sendBeacon).not.toHaveBeenCalled();
  });
});

describeZ11('zaehlwerk/astro', async (zw, route) => {
  const middleware = zaehlwerkAstro(zw);
  // The scenarios write templates; Astro writes brackets.
  const pattern =
    route === null
      ? '/404'
      : route.path.replace(/\/\*$/, '/[...rest]').replace(/:(\w+)/g, '[$1]');
  return serveWeb(async (request, address) => {
    const context = {
      request,
      url: new URL(request.url),
      routePattern: pattern,
      clientAddress: address ?? '127.0.0.1',
    } as unknown as APIContext;
    return (await middleware(context, () =>
      Promise.resolve(
        route === null
          ? new Response('{}', { status: 404 })
          : new Response('{}', {
              status: route.status,
              headers: { 'content-type': route.contentType },
            }),
      ),
    )) as Response;
  });
});

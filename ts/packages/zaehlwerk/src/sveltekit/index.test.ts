import { DatabaseSync } from 'node:sqlite';
import type { RequestEvent } from '@sveltejs/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { describeZ11 } from '../internal/z11.fixture.js';
import { serveWeb } from '../internal/web-server.fixture.js';
import {
  pageviewOnNavigate,
  routeTemplate,
  zaehlwerkSvelteKit,
} from './index.js';
import type { ZaehlwerkSvelteKitOptions } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const open: Zaehlwerk[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const zw of open.splice(0)) await zw.close();
});

interface EventInit {
  path: string;
  routeId: string | null;
  method?: string;
  address?: string | Error;
  body?: string;
}

/**
 * The part of SvelteKit's RequestEvent the hook reads, with real `Request`
 * and `URL` objects. Building SvelteKit's own server needs a Vite build, so
 * the hook is tested at its boundary.
 */
function eventFor(init: EventInit): RequestEvent {
  const url = new URL(init.path, 'http://localhost');
  const method = init.method ?? 'GET';
  return {
    request: new Request(url, {
      method,
      headers: { 'user-agent': UA },
      body: init.body ?? null,
    }),
    url,
    route: { id: init.routeId },
    getClientAddress: () => {
      if (init.address instanceof Error) throw init.address;
      return init.address ?? '203.0.113.7';
    },
  } as unknown as RequestEvent;
}

function setup(
  extra: Partial<ZaehlwerkConfig> = {},
  options: ZaehlwerkSvelteKitOptions = {},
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
  const handle = zaehlwerkSvelteKit(zw, options);
  const events = async () => {
    await Promise.all(pending.splice(0));
    return (
      database
        .prepare('SELECT kind, name FROM zw_events ORDER BY id')
        .all() as { kind: string; name: string }[]
    ).map((r) => `${r.kind} ${r.name}`);
  };
  const run = (
    init: EventInit,
    resolve: (event: RequestEvent) => Response | Promise<Response> = () =>
      new Response('<p>x</p>', { headers: { 'content-type': 'text/html' } }),
  ) =>
    handle({
      event: eventFor(init),
      resolve: async (event) => resolve(event),
    });
  return { zw, warnings, events, run, record };
}

describe('routeTemplate', () => {
  it('converts SvelteKit route ids', () => {
    expect(routeTemplate('/(app)/processes/[id=integer]/[[tab]]')).toBe(
      '/processes/:id/:tab',
    );
    expect(routeTemplate('/docs/[...path]')).toBe('/docs/*');
  });
});

describe('zaehlwerk/sveltekit', () => {
  it('records event.route.id as a template, not the raw path', async () => {
    const { events, run } = setup();
    const res = await run({
      path: '/processes/4711?tab=runs',
      routeId: '/processes/[id]',
    });
    expect(res.status).toBe(200);
    expect(await events()).toEqual(['view /processes/:id']);
  });

  it('records nothing without a matched route, for a catch-all or a 404', async () => {
    const { events, run } = setup();
    await run({ path: '/anything/else', routeId: '/[...rest]' });
    const res = await run(
      { path: '/nothing', routeId: null },
      () => new Response('not found', { status: 404 }),
    );
    expect(res.status).toBe(404);
    expect(await events()).toEqual([]);
  });

  it('answers under basePath without calling resolve or recording', async () => {
    const { events, run } = setup();
    const resolve = vi.fn(() => new Response('host'));
    const meta = await run({ path: '/zw/api/v1/meta', routeId: null }, resolve);
    expect(meta.status).toBe(200);
    const page = await run({ path: '/zw/', routeId: null }, resolve);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(resolve).not.toHaveBeenCalled();
    expect(await events()).toEqual([]);
  });

  it('respects authorize and a custom basePath; a sibling prefix falls through', async () => {
    const { events, run } = setup({
      basePath: '/admin/a',
      authorize: () => false,
    });
    expect(
      (await run({ path: '/admin/a/api/v1/meta', routeId: null })).status,
    ).toBe(403);
    const sibling = await run(
      { path: '/admin/ax/1', routeId: '/admin/ax/[id]' },
      () =>
        new Response('sibling', { headers: { 'content-type': 'text/html' } }),
    );
    expect(await sibling.text()).toBe('sibling');
    expect(await events()).toEqual(['view /admin/ax/:id']);
  });

  it('takes the collector beacon by POST', async () => {
    const { events, run } = setup({ collector: { routes: ['/p/:id'] } });
    const post = (body: string) =>
      run({ path: '/zw/collect', routeId: null, method: 'POST', body });
    expect((await post(JSON.stringify({ route: '/p/:id' }))).status).toBe(204);
    expect(await events()).toEqual(['view /p/:id']);
  });

  it('passes the address, and survives getClientAddress() throwing', async () => {
    const { zw, run, events } = setup();
    const seen: (string | undefined)[] = [];
    const record = zw.record.bind(zw);
    zw.record = (input) => {
      seen.push(input.remoteAddress);
      return record(input);
    };
    await run({ path: '/a', routeId: '/a' });
    await run({ path: '/a', routeId: '/a', address: new Error('none') });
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
    expect((await run({ path: '/a', routeId: '/a' })).status).toBe(200);
    await events();
    expect(warnings.map((w) => w.code)).toEqual(['record_failed']);
  });

  it('hands recording to waitUntil', async () => {
    const waited: Promise<unknown>[] = [];
    const { events, run } = setup({}, { waitUntil: (p) => waited.push(p) });
    await run({ path: '/a', routeId: '/a' });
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
    const init = { path: '/a', routeId: '/a' };
    await run(init, async (event) => {
      await new Promise((r) => setTimeout(r, 5));
      await zw.track('page.seen');
      identified.push(event.request);
      return new Response('x');
    });
    // identify() got, in track(), the request the page was rendered for.
    expect(await events()).toContain('event page.seen');
    expect(identified).toHaveLength(2);
    expect(new Set(identified).size).toBe(1);
  });

  it('rejects a missing core', () => {
    expect(() => zaehlwerkSvelteKit(undefined as unknown as Zaehlwerk)).toThrow(
      TypeError,
    );
  });
});

describe('pageviewOnNavigate', () => {
  function browser() {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon });
    vi.stubGlobal('document', { referrer: '' });
    vi.stubGlobal('location', { origin: 'http://localhost' });
    return sendBeacon;
  }
  const to = (id: string | null) => ({ route: { id } });

  it('sends the template of a client-side navigation, not the first load', () => {
    const sendBeacon = browser();
    const after = pageviewOnNavigate({ endpoint: '/admin/a/collect' });
    after({ type: 'enter', to: to('/processes/[id]') });
    expect(sendBeacon).not.toHaveBeenCalled();
    after({ type: 'link', to: to('/processes/[id]') });
    after({ type: 'goto', to: to(null) });
    after({ type: 'leave', to: null });
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(sendBeacon).toHaveBeenCalledWith(
      '/admin/a/collect',
      JSON.stringify({ route: '/processes/:id' }),
    );
  });

  it('sends the first load with enter, and honours GPC', () => {
    const sendBeacon = browser();
    pageviewOnNavigate({ enter: true })({
      type: 'enter',
      to: to('/docs/[...p]'),
    });
    expect(sendBeacon).toHaveBeenCalledWith(
      '/zw/collect',
      expect.stringContaining('"/docs/*"'),
    );
    vi.stubGlobal('navigator', { sendBeacon, globalPrivacyControl: true });
    pageviewOnNavigate({ respectGpc: true })({
      type: 'link',
      to: to('/a'),
    });
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });
});

describeZ11('zaehlwerk/sveltekit', async (zw, route) => {
  const handle = zaehlwerkSvelteKit(zw);
  // The scenarios write templates; SvelteKit writes brackets.
  const routeId =
    route === null
      ? null
      : route.path.replace(/\/\*$/, '/[...rest]').replace(/:(\w+)/g, '[$1]');
  return serveWeb(async (request, address) => {
    const event = {
      request,
      url: new URL(request.url),
      route: { id: routeId },
      getClientAddress: () => address ?? '127.0.0.1',
    } as unknown as RequestEvent;
    return handle({
      event,
      resolve: () =>
        Promise.resolve(
          route === null
            ? new Response('{}', { status: 404 })
            : new Response('{}', {
                status: route.status,
                headers: { 'content-type': route.contentType },
              }),
        ),
    });
  });
});

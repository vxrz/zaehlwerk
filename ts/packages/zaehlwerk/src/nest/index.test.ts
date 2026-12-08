import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import {
  Controller,
  Delete,
  Get,
  Head,
  Module,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { describeZ11 } from '../internal/z11.fixture.js';
import type { Z11Route } from '../internal/z11.fixture.js';
import { zaehlwerkNest } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const open: Zaehlwerk[] = [];
const apps: INestApplication[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const zw of open.splice(0)) await zw.close();
});

type Platform = 'express' | 'fastify';
const adapter = (p: Platform) =>
  p === 'express' ? new ExpressAdapter() : new FastifyAdapter();

// A Nest route written without decorator syntax (the test build has no
// decorator transform): the decorators are plain functions.
interface RouteDef {
  method: string;
  path: string;
  status?: number;
  contentType?: string;
  body?: string;
  before?: () => void;
}
const verbs: Record<string, (path: string) => MethodDecorator> = {
  GET: Get,
  HEAD: Head,
  POST: Post,
  PUT: Put,
  PATCH: Patch,
  DELETE: Delete,
};

async function startNest(
  platform: Platform,
  zw: Zaehlwerk,
  routes: RouteDef[],
  prefix?: string,
  controller = '',
): Promise<{ app: INestApplication; url: string }> {
  // eslint-disable-next-line @typescript-eslint/no-extraneous-class
  class Routes {}
  const proto = Routes.prototype as unknown as Record<string, unknown>;
  routes.forEach((r, i) => {
    const name = `route${String(i)}`;
    proto[name] = function (res: {
      status(n: number): void;
      type(t: string): void;
      send(b: string): void;
    }) {
      r.before?.();
      // Nest's Express and Fastify replies both have status() and send().
      res.status(r.status ?? 200);
      if (platform === 'express') res.type(r.contentType ?? 'text/html');
      else
        (res as unknown as { header(n: string, v: string): void }).header(
          'content-type',
          r.contentType ?? 'text/html',
        );
      res.send(r.body ?? '<html></html>');
      return undefined;
    };
    const desc = Object.getOwnPropertyDescriptor(
      proto,
      name,
    ) as PropertyDescriptor;
    (verbs[r.method] ?? Get)(r.path)(Routes.prototype, name, desc);
    // @Res() on the first parameter: the handler answers itself.
    Res()(Routes.prototype, name, 0);
  });
  Controller(controller)(Routes);
  // eslint-disable-next-line @typescript-eslint/no-extraneous-class
  class AppModule {}
  Module({ controllers: [Routes] })(AppModule);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule, adapter(platform), {
    logger: false,
  });
  apps.push(app);
  if (prefix !== undefined) app.setGlobalPrefix(prefix);
  await zaehlwerkNest(app, zw);
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  return { app, url: `http://127.0.0.1:${String(port)}` };
}

function setup(
  platform: Platform,
  routes: RouteDef[],
  extra: Partial<ZaehlwerkConfig> = {},
  prefix?: string,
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
  const events = async () => {
    await new Promise((r) => setTimeout(r, 30)); // 'finish' after the client
    await Promise.all(pending.splice(0));
    return (
      database
        .prepare('SELECT kind, name FROM zw_events ORDER BY id')
        .all() as { kind: string; name: string }[]
    ).map((r) => `${r.kind} ${r.name}`);
  };
  return {
    zw,
    warnings,
    events,
    base: async () => (await startNest(platform, zw, routes, prefix)).url,
  };
}

const get = (url: string, headers: Record<string, string> = {}, init = {}) =>
  fetch(url, { headers: { 'user-agent': UA, ...headers }, ...init });

describe.each<Platform>(['express', 'fastify'])(
  'zaehlwerk/nest on %s',
  (platform) => {
    it('records the route template, including the global prefix', async () => {
      const { events, base } = setup(
        platform,
        [{ method: 'GET', path: 'processes/:id' }],
        {},
        'api',
      );
      const b = await base();
      expect((await get(`${b}/api/processes/4711?tab=runs`)).status).toBe(200);
      expect(await events()).toEqual(['view /api/processes/:id']);
      // A GET without a Nest route is not recorded.
      expect((await get(`${b}/nothing`)).status).toBe(404);
      expect(await events()).toEqual(['view /api/processes/:id']);
    });

    it('answers meta and the dashboard page, and does not record them', async () => {
      const { events, base } = setup(platform, [
        { method: 'GET', path: 'other' },
      ]);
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

    it('lets track() find the request in a handler', async () => {
      let tracked: Promise<unknown> = Promise.resolve();
      const database = new DatabaseSync(':memory:');
      const zw = createZaehlwerk({
        profile: 'product',
        database,
        jobs: 'manual',
        authorize: () => true,
      });
      open.push(zw);
      const { url } = await startNest(platform, zw, [
        {
          method: 'GET',
          path: 'seen/:id',
          before: () => {
            tracked = zw.track('nest.seen');
          },
        },
      ]);
      await get(`${url}/seen/1`);
      await tracked;
      const rows = database
        .prepare("SELECT name FROM zw_events WHERE kind = 'event'")
        .all() as { name: string }[];
      expect(rows).toEqual([{ name: 'nest.seen' }]);
    });

    describeZ11(`zaehlwerk/nest on ${platform}`, async (zw, route) => {
      const defs: RouteDef[] = route === null ? [] : [toDef(route, platform)];
      const { app, url } = await startNest(platform, zw, defs);
      return {
        url,
        close: async () => {
          await app.close();
          apps.splice(apps.indexOf(app), 1);
        },
      };
    });
  },
);

/** A Z11 route as Nest writes it: no leading slash, `*` catch-all. */
function toDef(route: Z11Route, platform: Platform): RouteDef {
  const path = route.path.replace(/^\//, '');
  return {
    method: route.method,
    // Express 5 takes a named wildcard, Fastify the bare `*`.
    path: platform === 'express' ? path.replace(/\*$/, '{*splat}') : path,
    status: route.status,
    contentType: route.contentType,
    body: '{}',
  };
}

describe('zaehlwerk/nest', () => {
  it('requires a Zählwerk core and a supported platform', async () => {
    await expect(
      zaehlwerkNest({} as INestApplication, undefined as unknown as Zaehlwerk),
    ).rejects.toThrow(/core is required/);
    const zw = createZaehlwerk({
      profile: 'product',
      database: new DatabaseSync(':memory:'),
      jobs: 'manual',
    });
    open.push(zw);
    const app = {
      getHttpAdapter: () => ({ getType: () => 'other' }),
    } as unknown as INestApplication;
    await expect(zaehlwerkNest(app, zw)).rejects.toThrow(/unsupported/);
  });
});

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';
import type { ZwWarning } from '../jobs/index.js';
import { routeTemplate, zaehlwerk } from './index.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
const open: Zaehlwerk[] = [];
const apps: FastifyInstance[] = [];
const drops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const zw of open.splice(0)) await zw.close();
  for (const d of drops.splice(0)) await d();
});
afterAll(async () => {
  await pool?.end();
});

describe('routeTemplate', () => {
  it.each([
    ['/processes/:id', '/processes/:id'],
    ['/processes/:id/runs/:runId', '/processes/:id/runs/:runId'],
    ['/a/:id(^\\d+)/b', '/a/:id/b'],
    ['/a/:id(^\\d+)', '/a/:id'],
    ['/a/:id((a|b))/x', '/a/:id/x'],
    ['/a/:id(\\))/x', '/a/:id/x'],
    ['/x/:id?', '/x/:id'],
    ['/near/:lat-:lng/r', '/near/:lat-:lng/r'],
    ['/files/*', '/files/*'],
    ['/*', '/*'],
    ['/', '/'],
  ])('%s -> %s', (url, want) => {
    expect(routeTemplate(url)).toBe(want);
  });

  it('is null without a matched route', () => {
    expect(routeTemplate(undefined)).toBeNull();
    expect(routeTemplate('')).toBeNull();
  });
});

interface Backend {
  database: () => { database: ZaehlwerkConfig['database']; prefix: string };
  all(
    db: ZaehlwerkConfig['database'],
    sql: string,
  ): Promise<Record<string, unknown>[]>;
  tables(db: ZaehlwerkConfig['database'], prefix: string): Promise<string[]>;
}

const sqlite: Backend = {
  database: () => ({ database: new DatabaseSync(':memory:'), prefix: 'zw_' }),
  all: (db, sql) =>
    Promise.resolve(
      (db as DatabaseSync).prepare(sql).all() as Record<string, unknown>[],
    ),
  tables: (db) =>
    Promise.resolve(
      (
        (db as DatabaseSync)
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as { name: string }[]
      ).map((r) => r.name),
    ),
};

const postgres: Backend = {
  database: () => {
    if (pool === undefined) throw new Error('ZW_TEST_PG_URL is not set');
    const prefix = `f${randomBytes(6).toString('hex')}_`;
    drops.push(async () => {
      for (const t of await postgres.tables(pool, prefix))
        await pool.query(`DROP TABLE IF EXISTS ${t}`);
    });
    return { database: pool, prefix };
  },
  all: async (db, sql) =>
    (await (db as pg.Pool).query(sql)).rows as Record<string, unknown>[],
  tables: async (db, prefix) =>
    (
      await (db as pg.Pool).query<{ t: string }>(
        `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, ${String(prefix.length)}) = '${prefix}'`,
      )
    ).rows.map((r) => r.t),
};

const backends: [string, Backend, boolean][] = [
  ['sqlite', sqlite, false],
  ['postgres', postgres, pgUrl === undefined],
];

describe.each(backends)('zaehlwerk/fastify on %s', (_label, backend, skip) => {
  describe.skipIf(skip)('suite', () => {
    function make(extra: Partial<ZaehlwerkConfig> = {}) {
      const { database, prefix } = backend.database();
      const warnings: ZwWarning[] = [];
      const zw = createZaehlwerk({
        profile: 'product',
        database,
        tablePrefix: prefix,
        app: 'steward',
        jobs: 'manual',
        authorize: () => true,
        onWarning: (w) => warnings.push(w),
        ...extra,
      });
      open.push(zw);
      // The adapter does not await record(); the tests do, through this.
      const pending: Promise<unknown>[] = [];
      const record = zw.record.bind(zw);
      zw.record = (input) => {
        const p = record(input);
        pending.push(p.catch(() => undefined));
        return p;
      };
      const settle = async () => {
        await Promise.all(pending.splice(0));
      };
      const all = (sql: string) =>
        backend.all(database, sql.replaceAll('zw_', prefix));
      const events = () => all('SELECT kind, name FROM zw_events ORDER BY id');
      return { zw, warnings, all, events, settle, database, prefix };
    }

    async function build(
      zw: Zaehlwerk,
      routes?: (app: FastifyInstance) => void,
    ) {
      const app = Fastify();
      apps.push(app);
      await app.register(zaehlwerk, { zw });
      routes?.(app);
      await app.ready();
      return app;
    }

    const html = (app: FastifyInstance, url: string) => {
      app.get(url, (_req, reply) => {
        void reply.type('text/html; charset=utf-8').send('<html></html>');
      });
    };

    it('decorates the app and records an HTML page with its template', async () => {
      const { zw, events, settle } = make();
      const app = await build(zw, (a) => {
        html(a, '/processes/:id');
      });
      expect(app.zw).toBe(zw);
      const res = await app.inject({
        url: '/processes/4711?tab=runs',
        headers: { 'user-agent': UA },
      });
      expect(res.statusCode).toBe(200);
      await settle();
      expect(await events()).toEqual([
        { kind: 'view', name: '/processes/:id' },
      ]);
    });

    it('converts regex constraints and covers routes registered before the plugin', async () => {
      const { zw, events, settle } = make();
      const app = Fastify();
      apps.push(app);
      html(app, '/runs/:id(^\\d+)');
      await app.register(zaehlwerk, { zw });
      await app.ready();
      await app.inject({ url: '/runs/12', headers: { 'user-agent': UA } });
      await settle();
      expect(await events()).toEqual([{ kind: 'view', name: '/runs/:id' }]);
    });

    it('records a wildcard after a prefix as the prefix and *', async () => {
      const { zw, events, settle } = make();
      const app = await build(zw, (a) => {
        html(a, '/docs/*');
      });
      await app.inject({ url: '/docs/a/b', headers: { 'user-agent': UA } });
      await settle();
      expect(await events()).toEqual([{ kind: 'view', name: '/docs/*' }]);
    });

    it('records with views: all, a predicate, and not with none', async () => {
      const seen: string[] = [];
      for (const views of [
        'all',
        (r: { route: string | null }) => r.route === '/x',
        'none',
      ] as const) {
        const { zw, events, settle } = make({ views });
        const app = await build(zw, (a) => {
          a.get('/x', () => ({ ok: true }));
        });
        await app.inject({ url: '/x', headers: { 'user-agent': UA } });
        await settle();
        seen.push(String((await events()).length));
      }
      expect(seen).toEqual(['1', '1', '0']);
    });

    it('never fails the response when recording fails; warns record_failed', async () => {
      const { zw, warnings, settle } = make({
        profile: 'internal-betrvg',
        identify: () => {
          throw new Error('session store down');
        },
      });
      const app = await build(zw, (a) => {
        html(a, '/a');
      });
      const res = await app.inject({
        url: '/a',
        headers: { 'user-agent': UA },
      });
      expect(res.statusCode).toBe(200);
      await settle();
      expect(warnings.map((w) => w.code)).toEqual(['record_failed']);
    });

    it('lets track() inside a handler find its visitor', async () => {
      const { zw, all } = make({
        props: { 'process.run_started': ['trigger'] },
      });
      const app = await build(zw, (a) => {
        a.post('/run', async () => {
          await a.zw.track('process.run_started', { trigger: 'manual' });
          return { ok: true };
        });
      });
      const res = await app.inject({
        method: 'POST',
        url: '/run',
        headers: { 'user-agent': UA },
        remoteAddress: '198.51.100.9',
      });
      expect(res.statusCode).toBe(200);
      const rows = await all(
        "SELECT name, visitor FROM zw_events WHERE kind = 'event'",
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.name).toBe('process.run_started');
      expect(rows[0]?.visitor).not.toBeNull();
    });

    describe('mounted core handler', () => {
      const meta = '/admin/analytics/api/v1/meta';

      it('serves the API under basePath, authorized by the host', async () => {
        const authorize = vi.fn(
          (req: unknown) =>
            (req as { headers: Record<string, string> }).headers['x-role'] ===
            'auditor',
        );
        const { zw, events, settle } = make({
          basePath: '/admin/analytics',
          authorize,
          views: 'all',
        });
        const app = await build(zw);
        const denied = await app.inject({ url: meta });
        expect(denied.statusCode).toBe(403);
        const ok = await app.inject({
          url: meta,
          headers: { 'x-role': 'auditor' },
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.headers['content-type']).toContain('application/json');
        expect(ok.json<{ profile: string }>().profile).toBe('product');
        // authorize got the Fastify request.
        expect(authorize.mock.calls[0]?.[0]).toHaveProperty('routeOptions');
        // The core's own 404, and none of the mounted routes is a view.
        const missing = await app.inject({
          url: '/admin/analytics/nothing',
        });
        expect(missing.statusCode).toBe(404);
        await settle();
        expect(await events()).toEqual([]);
      });

      it('serves the root when basePath is /', async () => {
        const { zw } = make({ basePath: '/' });
        const app = await build(zw);
        const res = await app.inject({ url: '/api/v1/meta' });
        expect(res.statusCode).toBe(200);
      });

      it('takes beacons as text/plain and application/json, and keeps the core answers', async () => {
        const { zw, events } = make({
          collector: { routes: ['/processes/:id'] },
        });
        const app = await build(zw);
        const post = (payload: string, type: string) =>
          app.inject({
            method: 'POST',
            url: '/zw/collect',
            payload,
            headers: { 'content-type': type, 'user-agent': UA },
            remoteAddress: '198.51.100.7',
          });
        const route = JSON.stringify({ route: '/processes/:id' });
        expect((await post(route, 'text/plain;charset=UTF-8')).statusCode).toBe(
          204,
        );
        expect((await post(route, 'application/json')).statusCode).toBe(204);
        // The core's own refusals, not Fastify's.
        const bad = await post(
          JSON.stringify({ route: '/processes/4711' }),
          'text/plain',
        );
        expect(bad.statusCode).toBe(400);
        expect(bad.json()).toEqual({
          error: 'invalid_beacon',
          reason: 'invalid_route',
        });
        expect((await post('{', 'application/json')).statusCode).toBe(400);
        expect(
          (await post('route=/a', 'application/x-www-form-urlencoded'))
            .statusCode,
        ).toBe(415);
        expect((await post('x'.repeat(2000), 'text/plain')).statusCode).toBe(
          413,
        );
        expect((await post('x'.repeat(20_000), 'text/plain')).statusCode).toBe(
          413,
        );
        const get = await app.inject({ url: '/zw/collect' });
        expect(get.statusCode).toBe(405);
        expect(await events()).toEqual([
          { kind: 'view', name: '/processes/:id' },
          { kind: 'view', name: '/processes/:id' },
        ]);
      });

      it('lets a larger collector.bodyLimit decide, not Fastify', async () => {
        const { zw } = make({
          collector: { routes: ['/a'], bodyLimit: 16_384 },
        });
        const app = await build(zw);
        const post = (payload: string) =>
          app.inject({
            method: 'POST',
            url: '/zw/collect',
            payload,
            headers: { 'content-type': 'text/plain', 'user-agent': UA },
            remoteAddress: '198.51.100.7',
          });
        // 10 kB reaches the collector (an invalid beacon, not a 413).
        const padded = JSON.stringify({
          route: '/a',
          referrer: 'x'.repeat(10_000),
        });
        expect((await post(padded)).statusCode).toBe(204);
        const over = await post('x'.repeat(20_000));
        expect(over.statusCode).toBe(413);
        expect(over.json()).toEqual({ error: 'payload_too_large' });
      });

      it('answers 400 for a Host header a web Request cannot hold', async () => {
        const { zw } = make();
        const app = await build(zw);
        const res = await app.inject({
          url: '/zw/api/v1/meta',
          headers: { host: 'bad host' },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: 'bad_request' });
      });

      it("leaves the host's own JSON parsing alone", async () => {
        const { zw } = make();
        const app = await build(zw, (a) => {
          a.post('/echo', (req) => req.body);
        });
        const res = await app.inject({
          method: 'POST',
          url: '/echo',
          payload: { a: 1 },
        });
        expect(res.json()).toEqual({ a: 1 });
        const bad = await app.inject({
          method: 'POST',
          url: '/echo',
          payload: '{',
          headers: { 'content-type': 'application/json' },
        });
        expect(bad.statusCode).toBe(400);
      });
    });

    describe('Steward: a single-page app shell with views: none', () => {
      it('records no shell page, tracks events, and counts the beacon once', async () => {
        const { zw, all, events, settle } = make({
          profile: 'internal-betrvg',
          app: 'steward',
          basePath: '/admin/analytics',
          views: 'none',
          collector: { routes: ['/processes', '/processes/:id'] },
          props: { 'process.run_started': ['trigger'] },
          identify: (req) =>
            (req as { headers: Record<string, string | undefined> }).headers[
              'x-test-user'
            ],
        });
        const app = await build(zw, (a) => {
          a.get('/api/processes', () => []);
          a.post('/api/processes/:id/run', async (req) => {
            await a.zw.track('process.run_started', { trigger: 'manual' });
            return { id: (req.params as { id: string }).id };
          });
          html(a, '/*'); // the React Router shell for every other path
        });
        const headers = { 'user-agent': UA, 'x-test-user': 'u-anna-3c1f' };
        for (const url of ['/', '/processes/4711', '/api/processes'])
          await app.inject({ url, headers, remoteAddress: '203.0.113.7' });
        await app.inject({
          method: 'POST',
          url: '/api/processes/4711/run',
          headers,
          remoteAddress: '203.0.113.7',
        });
        const beacon = await app.inject({
          method: 'POST',
          url: '/admin/analytics/collect',
          payload: JSON.stringify({ route: '/processes/:id' }),
          headers: { ...headers, 'content-type': 'text/plain;charset=UTF-8' },
          remoteAddress: '203.0.113.7',
        });
        expect(beacon.statusCode).toBe(204);
        await settle();
        expect(await events()).toEqual([
          { kind: 'event', name: 'process.run_started' },
          { kind: 'view', name: '/processes/:id' },
        ]);
        // internal-betrvg: no identifier anywhere (Z03 in miniature).
        const text = JSON.stringify(
          await all('SELECT * FROM zw_events'),
        ).toLowerCase();
        for (const f of ['u-anna-3c1f', '203.0.113.7', '4711', 'x11'])
          expect(text).not.toContain(f.toLowerCase());
      });
    });

    describe('Z11 (spec/scenarios)', () => {
      interface Step {
        at?: string;
        view?: {
          path: string;
          route: string | null;
          method?: string;
          status?: number;
          content_type?: string;
          prefetch?: boolean;
        };
        collect?: { route: string };
        expect?: { tables: Record<string, Record<string, unknown>[]> };
        scan?: { forbid: string[] };
      }
      interface Scenario {
        profiles: ZaehlwerkConfig['profile'][];
        config: {
          app: string;
          views?: 'html' | 'all' | 'none';
          collector?: { routes: string[] };
        };
        defaults: { ip: string; user_agent: string };
        steps: Step[];
      }

      async function runScenario(
        s: Scenario,
        profile: ZaehlwerkConfig['profile'],
      ) {
        const { zw, settle, all, database, prefix } = make({
          profile,
          app: s.config.app,
          views: s.config.views,
          collector: s.config.collector,
        });
        const { ip, user_agent: ua } = s.defaults;
        for (const step of s.steps) {
          if (step.view !== undefined) {
            const v = step.view;
            const method = v.method ?? 'GET';
            // One real route of the framework per request, as the step says.
            const app = Fastify();
            apps.push(app);
            await app.register(zaehlwerk, { zw });
            if (v.route !== null)
              app.route({
                method: method === 'HEAD' ? 'GET' : method,
                url: v.route,
                handler: (_req, reply) => {
                  void reply
                    .code(v.status ?? 200)
                    .type(v.content_type ?? 'text/html; charset=utf-8')
                    .send('{}');
                },
              });
            const res = await app.inject({
              method: method as 'GET',
              url: v.path,
              headers: {
                'user-agent': ua,
                ...(v.prefetch === true ? { 'sec-purpose': 'prefetch' } : {}),
              },
              remoteAddress: ip,
            });
            expect(res.statusCode).toBe(
              v.route === null ? 404 : (v.status ?? 200),
            );
            await settle();
          } else if (step.collect !== undefined) {
            const app = await build(zw);
            const res = await app.inject({
              method: 'POST',
              url: '/zw/collect',
              payload: JSON.stringify(step.collect),
              headers: {
                'content-type': 'text/plain;charset=UTF-8',
                'user-agent': ua,
              },
              remoteAddress: ip,
            });
            expect(res.statusCode).toBe(204);
          } else if (step.expect !== undefined) {
            for (const [table, want] of Object.entries(step.expect.tables)) {
              const cols = Object.keys(want[0] ?? { id: 0 }).join(', ');
              expect(
                await all(`SELECT ${cols} FROM ${table} ORDER BY id`),
              ).toEqual(want);
            }
          } else if (step.scan !== undefined) {
            for (const t of await backend.tables(database, prefix)) {
              const text = JSON.stringify(
                await backend.all(database, `SELECT * FROM ${t}`),
              ).toLowerCase();
              for (const f of step.scan.forbid)
                expect(text, `${f} in ${t}`).not.toContain(f.toLowerCase());
            }
          }
        }
      }

      it.each(['Z11-views.yaml', 'Z11-views-none.yaml'])(
        'runs %s',
        async (name) => {
          const file = new URL(
            `../../../../../spec/scenarios/${name}`,
            import.meta.url,
          );
          const s = parse(readFileSync(file, 'utf8')) as Scenario;
          for (const profile of s.profiles) await runScenario(s, profile);
        },
      );
    });
  });
});

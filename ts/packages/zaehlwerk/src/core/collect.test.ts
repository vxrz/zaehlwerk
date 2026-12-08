import { randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { ZwWarning } from '../jobs/index.js';
import {
  createRateLimiter,
  isAllowedRoute,
  isRouteTemplate,
  originOf,
  ownHosts,
  parseBeacon,
  readLimited,
} from './collect.js';
import type { ZaehlwerkConfig } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const ORIGIN = 'https://app.example';
const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
const open: Zaehlwerk[] = [];
const drops: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const zw of open.splice(0)) await zw.close();
  for (const d of drops.splice(0)) await d();
});
afterAll(async () => {
  await pool?.end();
});

describe('route validation', () => {
  it.each([
    '/',
    '/processes',
    '/processes/:id',
    '/processes/:id/runs/:runId',
    '/files/*',
    '/settings/',
    '/v2/report.pdf',
  ])('accepts the template %s', (r) => {
    expect(isRouteTemplate(r)).toBe(true);
  });

  it.each([
    ['no leading slash', 'processes'],
    ['empty', ''],
    ['digits', '/processes/4711'],
    ['a UUID', '/runs/550e8400-e29b-41d4-a716-446655440000'],
    ['a UUID without dashes', '/runs/550e8400e29b41d4a716446655440000'],
    ['16 hex digits', '/t/deadbeefdeadbeef'],
    ['an email', '/people/anna@example.com'],
    ['a query', '/processes?tab=runs'],
    ['a fragment', '/processes#top'],
    ['percent-encoding', '/people/anna%40example.com'],
    ['whitespace', '/a b'],
    ['a malformed parameter', '/processes/:1d'],
    ['a {name} parameter', '/processes/{id}'],
    ['a splat in the middle', '/a/*/b'],
    ['an empty segment', '/a//b'],
    ['17 segments', '/a'.repeat(17)],
    ['201 characters', `/${'a'.repeat(200)}`],
  ])('rejects %s', (_why, r) => {
    expect(isRouteTemplate(r)).toBe(false);
  });

  it('applies the allow-list as a list or a predicate', () => {
    expect(isAllowedRoute('/a', undefined)).toBe(true);
    expect(isAllowedRoute('/a', ['/a'])).toBe(true);
    expect(isAllowedRoute('/b', ['/a'])).toBe(false);
    expect(isAllowedRoute('/a', (r) => r === '/a')).toBe(true);
    expect(
      isAllowedRoute('/a', () => {
        throw new Error('no');
      }),
    ).toBe(false);
  });

  it('parses only { route, referrer }', () => {
    expect(parseBeacon('{"route":"/a"}')).toEqual({ route: '/a' });
    expect(
      parseBeacon('{"route":"/a","referrer":"https://x.example"}'),
    ).toEqual({ route: '/a', referrer: 'https://x.example' });
    expect(parseBeacon('{"route":"/a","referrer":null}')).toEqual({
      route: '/a',
    });
    for (const bad of [
      'nope',
      '[]',
      'null',
      '{"route":1}',
      '{"route":"/a","path":"/a/1"}',
      '{"route":"/a","referrer":5}',
    ])
      expect(parseBeacon(bad), bad).toBe('malformed');
  });

  it('parses { route, vitals } only when Web Vitals are on', () => {
    const sample = '{"route":"/a","vitals":{"lcp":1200,"inp":0,"cls":30}}';
    expect(parseBeacon(sample)).toBe('malformed');
    expect(parseBeacon(sample, true)).toEqual({
      route: '/a',
      vitals: { lcp: 1200, inp: 0, cls: 30 },
    });
    expect(parseBeacon('{"route":"/a"}', true)).toEqual({ route: '/a' });
    for (const bad of [
      '{"route":"/a","vitals":{}}',
      '{"route":"/a","vitals":null}',
      '{"route":"/a","vitals":[1]}',
      '{"route":"/a","vitals":{"lcp":1.5}}',
      '{"route":"/a","vitals":{"lcp":-1}}',
      '{"route":"/a","vitals":{"lcp":"1200"}}',
      '{"route":"/a","vitals":{"lcp":2147483648}}',
      '{"route":"/a","vitals":{"fcp":800}}',
      '{"route":"/a","vitals":{"lcp":1200},"referrer":"https://x.example"}',
    ])
      expect(parseBeacon(bad, true), bad).toBe('malformed');
  });

  it('keeps at most maxKeys windows, the oldest giving way', () => {
    const l = createRateLimiter(1, 2);
    expect(l.take('a', 0)).toBeUndefined();
    expect(l.take('a', 1)).toBeDefined();
    l.take('b', 2);
    l.take('c', 3); // evicts a
    expect(l.take('a', 4)).toBeUndefined();
    expect(l.take('c', 5)).toBeDefined();
  });

  it('reads a body without Content-Length only up to the limit', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1;
        if (pulled > 100) c.close();
        else c.enqueue(new Uint8Array(64));
      },
    });
    const req = new Request('https://a.example/zw/collect', {
      method: 'POST',
      body,
      duplex: 'half',
    } as RequestInit);
    expect(await readLimited(req, 200)).toBeUndefined();
    expect(pulled).toBeLessThan(10);
    const lying = new Request('https://a.example/zw/collect', {
      method: 'POST',
      body: 'x'.repeat(300),
      headers: { 'content-length': 'abc' },
    });
    expect(await readLimited(lying, 200)).toBeUndefined();
  });

  it('decides same-origin by Sec-Fetch-Site, else by host, also behind a proxy', () => {
    const req = (headers: Record<string, string>) =>
      new Request('http://app:3000/zw/collect', { method: 'POST', headers });
    const check = (headers: Record<string, string>, trust = false) => {
      const r = req(headers);
      return originOf(r, ['https://partner.example'], ownHosts(r, trust));
    };
    const ok = { ok: true };
    // The browser's verdict wins, whatever the internal host is.
    expect(
      check({ origin: 'https://example.com', 'sec-fetch-site': 'same-origin' }),
    ).toEqual(ok);
    // Older browsers: Origin against Host (a proxy that keeps Host).
    expect(
      check({ origin: 'https://example.com', host: 'example.com' }),
    ).toEqual(ok);
    // Against X-Forwarded-Host only behind a trusted proxy.
    const fwd = {
      origin: 'https://example.com',
      'x-forwarded-host': 'example.com',
    };
    expect(check(fwd)).toEqual({ ok: false });
    expect(check(fwd, true)).toEqual(ok);
    expect(
      check({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }),
    ).toEqual({ ok: false });
    expect(
      check({
        origin: 'https://example.com',
        'sec-fetch-site': 'same-site',
        host: 'example.com',
      }),
    ).toEqual({ ok: false });
    expect(
      check({
        origin: 'https://partner.example',
        'sec-fetch-site': 'cross-site',
      }),
    ).toEqual({ ok: true, cors: 'https://partner.example' });
    expect(check({ origin: 'null', 'sec-fetch-site': 'cross-site' })).toEqual({
      ok: false,
    });
    expect(check({ origin: 'null' })).toEqual(ok);
    expect(check({})).toEqual(ok);
  });

  it('limits per key within a one-minute window', () => {
    const l = createRateLimiter(2);
    expect(l.take('a', 0)).toBeUndefined();
    expect(l.take('a', 1)).toBeUndefined();
    expect(l.take('a', 2_000)).toBe(58);
    expect(l.take('b', 2_000)).toBeUndefined();
    expect(l.take('a', 60_000)).toBeUndefined();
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
    const prefix = `b${randomBytes(6).toString('hex')}_`;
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

describe.each(backends)('collector on %s', (_label, backend, skip) => {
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
        collector: true,
        onWarning: (w) => warnings.push(w),
        authorize: () => true,
        ...extra,
      });
      open.push(zw);
      const all = (sql: string) =>
        backend.all(database, sql.replaceAll('zw_', prefix));
      return { zw, warnings, all, database, prefix };
    }

    const beacon = (
      body: unknown,
      init: { origin?: string | null; type?: string; method?: string } = {},
      headers: Record<string, string> = {},
    ) =>
      new Request(`${ORIGIN}/zw/collect`, {
        method: init.method ?? 'POST',
        body:
          init.method === 'OPTIONS' || init.method === 'GET'
            ? null
            : typeof body === 'string'
              ? body
              : JSON.stringify(body),
        headers: {
          'content-type': init.type ?? 'text/plain;charset=UTF-8',
          'user-agent': UA,
          ...(init.origin === null ? {} : { origin: init.origin ?? ORIGIN }),
          ...headers,
        },
      });
    const ctx = (ip = '198.51.100.7') => ({ remoteAddress: ip });
    const meta = async (zw: Zaehlwerk) =>
      (await (
        await zw.handler(new Request(`${ORIGIN}/zw/api/v1/meta`))
      ).json()) as Record<string, unknown>;

    it('is off by default: 404', async () => {
      const { zw } = make({ collector: false });
      const res = await zw.handler(beacon({ route: '/a' }), ctx());
      expect(res.status).toBe(404);
    });

    it('records a valid beacon like a server view, with the same visitor', async () => {
      const { zw, all } = make();
      const res = await zw.handler(
        beacon(
          { route: '/processes/:id', referrer: 'https://news.example/a?b=1' },
          {},
          { referer: `${ORIGIN}/processes/4711?tab=runs` },
        ),
        ctx(),
      );
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      await zw.record({
        method: 'GET',
        route: '/settings',
        status: 200,
        contentType: 'text/html',
        headers: { 'user-agent': UA },
        remoteAddress: '198.51.100.7',
      });
      const rows = await all(
        'SELECT kind, name, referrer_host, visitor FROM zw_events ORDER BY id',
      );
      expect(rows).toMatchObject([
        { kind: 'view', name: '/processes/:id', referrer_host: 'news.example' },
        { kind: 'view', name: '/settings' },
      ]);
      // The page's own Referer header (a raw URL) is never read.
      expect(JSON.stringify(rows)).not.toContain('4711');
      expect(rows[0]?.visitor).toBe(rows[1]?.visitor);
      expect((await meta(zw)).collector).toBe(true);
    });

    it('drops invalid and unknown routes before storage and counts them', async () => {
      const { zw, all } = make({ collector: { routes: ['/processes/:id'] } });
      const cases: [unknown, string][] = [
        [{ route: '/processes/4711' }, 'invalid_route'],
        [{ route: '/people/a@b.example' }, 'invalid_route'],
        [{ route: '/admin' }, 'unknown_route'],
        ['{"route":', 'malformed'],
        [{ route: '/processes/:id', path: '/processes/1' }, 'malformed'],
      ];
      for (const [body, reason] of cases) {
        const res = await zw.handler(beacon(body), ctx());
        expect(res.status, reason).toBe(400);
        expect(await res.json()).toEqual({ error: 'invalid_beacon', reason });
      }
      expect(await all('SELECT name FROM zw_events')).toEqual([]);
      expect((await meta(zw)).collector_rejected).toBe(5);
    });

    it('skips excluded routes, catch-alls and bots without counting them', async () => {
      const { zw, all } = make({ routes: { exclude: ['/health'] } });
      expect(
        (await zw.handler(beacon({ route: '/health' }), ctx())).status,
      ).toBe(204);
      expect((await zw.handler(beacon({ route: '/*' }), ctx())).status).toBe(
        204,
      );
      const bot = beacon(
        { route: '/a' },
        {},
        { 'user-agent': 'Googlebot/2.1' },
      );
      expect((await zw.handler(bot, ctx())).status).toBe(204);
      expect(await all('SELECT name FROM zw_events')).toEqual([]);
      expect((await meta(zw)).collector_rejected).toBe(0);
    });

    it('records a Web Vitals sample as histogram counts, once per visitor, never as a view', async () => {
      const { zw, all } = make({
        collector: { vitals: true },
        routes: { exclude: ['/health'] },
      });
      const sample = (route: string, headers: Record<string, string> = {}) =>
        zw.handler(
          beacon({ route, vitals: { lcp: 1200, cls: 30 } }, {}, headers),
          ctx(),
        );
      expect((await sample('/processes/:id')).status).toBe(204);
      // A reload by the same visitor: answered 204, not counted again.
      expect((await sample('/processes/:id')).status).toBe(204);
      // Excluded routes, catch-alls and bots: answered 204, not recorded.
      expect((await sample('/health')).status).toBe(204);
      expect((await sample('/*')).status).toBe(204);
      expect(
        (await sample('/a', { 'user-agent': 'Googlebot/2.1' })).status,
      ).toBe(204);
      expect(await all('SELECT name FROM zw_events')).toEqual([]);
      const rows = await all(
        'SELECT route, metric, bucket, samples FROM zw_vitals ORDER BY metric',
      );
      expect(
        rows.map((r) => ({
          ...r,
          bucket: Number(r.bucket),
          samples: Number(r.samples),
        })),
      ).toEqual([
        { route: '/processes/:id', metric: 'cls', bucket: 50, samples: 1 },
        { route: '/processes/:id', metric: 'lcp', bucket: 1500, samples: 1 },
      ]);
      const seen = await all('SELECT visitor FROM zw_vitals_seen');
      expect(seen).toHaveLength(2);
      expect(seen.every((r) => /^[0-9a-f]{32}$/.test(String(r.visitor)))).toBe(
        true,
      );
    });

    it('treats a sample as malformed while Web Vitals are off', async () => {
      const { zw, all } = make();
      const res = await zw.handler(
        beacon({ route: '/processes/:id', vitals: { lcp: 1200 } }),
        ctx(),
      );
      expect(res.status).toBe(400);
      expect(await all('SELECT route FROM zw_vitals')).toEqual([]);
    });

    it('accepts the same origin, refuses others unless allow-listed (CORS)', async () => {
      const { zw } = make({ collector: { origins: ['https://www.example'] } });
      const other = await zw.handler(
        beacon({ route: '/a' }, { origin: 'https://evil.example' }),
        ctx(),
      );
      expect(other.status).toBe(403);
      const site = await zw.handler(
        beacon(
          { route: '/a' },
          { origin: null },
          { 'sec-fetch-site': 'cross-site' },
        ),
        ctx(),
      );
      expect(site.status).toBe(403);
      const server = await zw.handler(
        beacon({ route: '/a' }, { origin: null }),
        ctx(),
      );
      expect(server.status).toBe(204);

      const listed = await zw.handler(
        beacon({ route: '/a' }, { origin: 'https://www.example' }),
        ctx(),
      );
      expect(listed.status).toBe(204);
      expect(listed.headers.get('access-control-allow-origin')).toBe(
        'https://www.example',
      );
      const pre = await zw.handler(
        beacon(null, { method: 'OPTIONS', origin: 'https://www.example' }),
        ctx(),
      );
      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-methods')).toBe('POST');
      const badPre = await zw.handler(
        beacon(null, { method: 'OPTIONS', origin: 'https://evil.example' }),
        ctx(),
      );
      expect(badPre.status).toBe(403);
    });

    it('answers 405, 415 and 413 for the wrong method, type or size', async () => {
      const { zw } = make({ collector: { bodyLimit: 64 } });
      const get = await zw.handler(beacon(null, { method: 'GET' }), ctx());
      expect(get.status).toBe(405);
      expect(get.headers.get('allow')).toBe('POST');
      const form = await zw.handler(
        beacon({ route: '/a' }, { type: 'application/x-www-form-urlencoded' }),
        ctx(),
      );
      expect(form.status).toBe(415);
      const json = await zw.handler(
        beacon({ route: '/a' }, { type: 'application/json' }),
        ctx(),
      );
      expect(json.status).toBe(204);
      const big = await zw.handler(
        beacon({ route: `/${'a'.repeat(80)}` }),
        ctx(),
      );
      expect(big.status).toBe(413);
    });

    it('rate-limits per client address', async () => {
      const { zw } = make({ collector: { rateLimit: 2 } });
      for (let i = 0; i < 2; i++)
        expect((await zw.handler(beacon({ route: '/a' }), ctx())).status).toBe(
          204,
        );
      const third = await zw.handler(beacon({ route: '/a' }), ctx());
      expect(third.status).toBe(429);
      expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
      const other = await zw.handler(
        beacon({ route: '/a' }),
        ctx('198.51.100.8'),
      );
      expect(other.status).toBe(204);
    });

    describe('rateLimitKey', () => {
      const session = (id?: string) =>
        beacon({ route: '/a' }, {}, id === undefined ? {} : { 'x-sess': id });
      const keyOf = (req: unknown) =>
        (req as Request).headers.get('x-sess') ?? undefined;
      const status = async (zw: Zaehlwerk, id?: string, ip?: string) =>
        (await zw.handler(session(id), ctx(ip))).status;

      it('gives two keys behind one address separate buckets', async () => {
        const { zw } = make({
          collector: { rateLimit: 2, rateLimitKey: keyOf },
        });
        expect([await status(zw, 'k1'), await status(zw, 'k1')]).toEqual([
          204, 204,
        ]);
        expect(await status(zw, 'k1')).toBe(429);
        expect(await status(zw, 'k2')).toBe(204);
      });

      it('still bounds the address by 10 x rateLimit', async () => {
        const { zw } = make({
          collector: { rateLimit: 1, rateLimitKey: keyOf },
        });
        for (let i = 0; i < 10; i++)
          expect(await status(zw, `k${String(i)}`)).toBe(204);
        // A fresh key, but the address ceiling is used up.
        expect(await status(zw, 'k10')).toBe(429);
        expect(await status(zw, 'k11', '198.51.100.8')).toBe(204);
      });

      it('does not count key refusals against the address ceiling', async () => {
        const { zw } = make({
          collector: {
            rateLimit: 1,
            rateLimitPerAddress: 3,
            rateLimitKey: keyOf,
          },
        });
        expect(await status(zw, 'a')).toBe(204);
        for (let i = 0; i < 20; i++) expect(await status(zw, 'a')).toBe(429);
        expect(await status(zw, 'b')).toBe(204);
        expect(await status(zw, 'c')).toBe(204);
        expect(await status(zw, 'd')).toBe(429);
      });

      it('answers 429 with Retry-After for a key and for the ceiling', async () => {
        const { zw } = make({
          collector: {
            rateLimit: 1,
            rateLimitPerAddress: 2,
            rateLimitKey: keyOf,
          },
        });
        await status(zw, 'a');
        const byKey = await zw.handler(session('a'), ctx());
        expect(byKey.status).toBe(429);
        expect(Number(byKey.headers.get('retry-after'))).toBeGreaterThan(0);
        await status(zw, 'b');
        const byCeiling = await zw.handler(session('c'), ctx());
        expect(byCeiling.status).toBe(429);
        expect(Number(byCeiling.headers.get('retry-after'))).toBeGreaterThan(0);
      });

      it('uses rateLimitPerAddress as the address ceiling', async () => {
        const { zw } = make({
          collector: {
            rateLimit: 5,
            rateLimitPerAddress: 2,
            rateLimitKey: keyOf,
          },
        });
        expect(await status(zw, 'a')).toBe(204);
        expect(await status(zw, 'b')).toBe(204);
        expect(await status(zw, 'c')).toBe(429);
      });

      it('behaves as before for an undefined or empty key', async () => {
        const { zw } = make({
          collector: { rateLimit: 2, rateLimitKey: keyOf },
        });
        expect([await status(zw), await status(zw, '')]).toEqual([204, 204]);
        expect(await status(zw)).toBe(429);
      });

      it('treats a key over 256 characters as no key', async () => {
        const { zw } = make({
          collector: { rateLimit: 1, rateLimitKey: keyOf },
        });
        expect(await status(zw, 'a'.repeat(256))).toBe(204);
        expect(await status(zw, 'b'.repeat(256))).toBe(204);
        expect(await status(zw, 'c'.repeat(257))).toBe(204);
        expect(await status(zw, 'd'.repeat(257))).toBe(429);
      });

      it('falls back to the address when the callback throws', async () => {
        const { zw } = make({
          collector: {
            rateLimit: 1,
            rateLimitKey: () => {
              throw new Error('session store down');
            },
          },
        });
        expect(await status(zw, 'k1')).toBe(204);
        expect(await status(zw, 'k2')).toBe(429);
      });

      it('never stores the key', async () => {
        const secret = 'sess-7f3a9c-secret';
        const { zw, database, prefix } = make({
          collector: { rateLimitKey: keyOf },
        });
        expect(await status(zw, secret)).toBe(204);
        for (const t of await backend.tables(database, prefix)) {
          const text = JSON.stringify(
            await backend.all(database, `SELECT * FROM ${t}`),
          ).toLowerCase();
          expect(text, t).not.toContain(secret);
        }
      });
    });

    it('is public: authorize is never asked', async () => {
      const authorize = vi.fn(() => false);
      const { zw } = make({ authorize });
      expect((await zw.handler(beacon({ route: '/a' }), ctx())).status).toBe(
        204,
      );
      expect(authorize).not.toHaveBeenCalled();
    });

    it('answers 500 and warns record_failed when recording fails', async () => {
      const { zw, warnings } = make({
        profile: 'internal-betrvg',
        collector: { routes: ['/a'] },
        identify: () => {
          throw new Error('session store down');
        },
      });
      const res = await zw.handler(beacon({ route: '/a' }), ctx());
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal' });
      expect(warnings.map((w) => w.code)).toEqual(['record_failed']);
    });

    it('runs scenario Z10 (spec/scenarios)', async () => {
      const file = new URL(
        '../../../../../spec/scenarios/Z10-collector.internal-betrvg.yaml',
        import.meta.url,
      );
      const z10 = parse(readFileSync(file, 'utf8')) as Scenario;
      for (const profile of z10.profiles)
        await runCollectScenario(z10, profile);
    });

    interface Scenario {
      profiles: ZaehlwerkConfig['profile'][];
      config: { app: string; collector: { routes: string[] } };
      defaults: { user_agent: string };
      steps: Record<string, unknown>[];
    }

    async function runCollectScenario(
      s: Scenario,
      profile: ZaehlwerkConfig['profile'],
    ) {
      const { zw, all, database, prefix } = make({
        profile,
        app: s.config.app,
        collector: s.config.collector,
        identify: (req) =>
          (req as Request).headers.get('x-test-user') ?? undefined,
      });
      for (const step of s.steps) {
        if ('collect' in step) {
          const c = step.collect as { route: string; referrer?: string };
          const res = await zw.handler(
            beacon(
              c,
              {},
              {
                'user-agent': s.defaults.user_agent,
                'x-test-user': String(step.user_id),
              },
            ),
            ctx(String(step.ip)),
          );
          const exp = step.expect as { rejected?: string } | undefined;
          if (exp?.rejected === undefined) expect(res.status).toBe(204);
          else
            expect(await res.json()).toEqual({
              error: 'invalid_beacon',
              reason: exp.rejected,
            });
        } else if ('expect' in step) {
          const exp = step.expect as {
            meta: Record<string, unknown>;
            tables: Record<string, Record<string, unknown>[]>;
          };
          expect(await meta(zw)).toMatchObject(exp.meta);
          for (const [table, want] of Object.entries(exp.tables)) {
            const cols = Object.keys(want[0] ?? { id: 0 }).join(', ');
            expect(
              await all(`SELECT ${cols} FROM ${table} ORDER BY id`),
            ).toEqual(want);
          }
        } else if ('scan' in step) {
          const forbid = (step.scan as { forbid: unknown[] }).forbid;
          for (const t of await backend.tables(database, prefix)) {
            const text = JSON.stringify(
              await backend.all(database, `SELECT * FROM ${t}`),
            ).toLowerCase();
            for (const f of forbid.map(String))
              expect(text, `${f} in ${t}`).not.toContain(f.toLowerCase());
          }
        }
      }
    }
  });
});

describe('zaehlwerk/browser', () => {
  it('stays under 1 kB without comments and indentation', () => {
    const file = new URL('../../dist/browser/index.js', import.meta.url);
    const text = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      .replace(/\s+/g, ' ');
    expect(statSync(file).size).toBeGreaterThan(0);
    expect(Buffer.byteLength(text)).toBeLessThan(1024);
  });
});

describe('zaehlwerk/vitals', () => {
  it('stays under 1.5 kB without comments and indentation', () => {
    const file = new URL('../../dist/vitals/index.js', import.meta.url);
    const text = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      .replace(/\s+/g, ' ');
    expect(statSync(file).size).toBeGreaterThan(0);
    expect(text).not.toMatch(
      /\bimport\b|localStorage|sessionStorage|indexedDB|cookie/,
    );
    expect(Buffer.byteLength(text)).toBeLessThan(1536);
  });
});

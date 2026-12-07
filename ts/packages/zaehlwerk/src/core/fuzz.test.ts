// Generated-input tests (task S3). A small seeded generator, fixed seeds and a
// bounded number of runs: the same inputs on every machine, a few seconds in
// total, no dependency. Three properties hold for every input:
//   1. nothing escapes as a 500 (or any 5xx, or a thrown error);
//   2. a refusal carries one of the documented error codes;
//   3. the tables hold nothing outside the allowed shape.
// A failure prints the seed and the index of the input, so it can be replayed.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { isRouteTemplate } from './collect.js';
import type { ZaehlwerkConfig } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';
import { filterProps } from '../ingest/props.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0';
const ORIGIN = 'https://app.example';
const RUNS = 400;

/** mulberry32: a tiny seeded generator. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)] as T;
  const chance = (p: number) => next() < p;
  return { next, int, pick, chance };
}
type Rng = ReturnType<typeof rng>;

const HOSTILE = [
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'hasOwnProperty',
  '',
  ' ',
  '\u0000',
  '\n',
  '%',
  '%00',
  '%zz',
  '../',
  '..',
  '.',
  '*',
  ':',
  ':id',
  '/',
  '//',
  '?',
  '#',
  '@',
  '‮',
  'ä',
  '日本語',
  '😀',
  '\ud800',
  'null',
  'true',
  '0',
  '-1',
  '1e999',
  'NaN',
  '[]',
  '{}',
  'a'.repeat(300),
  'prop.',
  'prop.__proto__',
  'prop.trigger',
  'filter.',
  'module',
  'route',
  'kind',
  'name',
  'device',
  'country',
  'referrer_host',
];

/** A random string: hostile words, ascii, unicode, control characters. */
function str(r: Rng, max = 24): string {
  if (r.chance(0.35)) return r.pick(HOSTILE);
  const alphabets = [
    'abcdefghijklmnopqrstuvwxyz/:*-._',
    '0123456789abcdef-/',
    'äöüß日本語😀​‮',
    '\u0000\u0001\u001f\u007f\t\r\n "\'\\%?#@',
  ];
  const a = Array.from(r.pick(alphabets));
  let out = '';
  for (let n = r.int(max + 1); n > 0; n--) out += r.pick(a);
  return out;
}

/** A random JSON value, nested up to `depth`. */
function json(r: Rng, depth = 3): unknown {
  const t = r.int(depth > 0 ? 8 : 6);
  switch (t) {
    case 0:
      return null;
    case 1:
      return r.chance(0.5);
    case 2:
      return r.pick([0, 1, -1, 1.5, 1e21, 2 ** 53, -(2 ** 53), 1e-7]);
    case 3:
    case 4:
      return str(r);
    case 5:
      return r.pick([[], {}, '', 0]);
    case 6:
      return Array.from({ length: r.int(4) }, () => json(r, depth - 1));
    default:
      return obj(r, depth - 1);
  }
}

function obj(r: Rng, depth: number): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (let n = r.int(4); n > 0; n--)
    Object.defineProperty(o, str(r, 8), {
      value: json(r, depth),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  return o;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

const ROUTES = ['/', '/processes', '/processes/:id', '/settings', '/files/*'];
const PROPS = { 'process.run_started': ['trigger', 'mode'] };
const EVENTS = ['report.exported'];

function make(
  profile: ZaehlwerkConfig['profile'],
  extra: Partial<ZaehlwerkConfig> = {},
) {
  const database = new DatabaseSync(':memory:');
  const warnings: unknown[] = [];
  const zw = createZaehlwerk({
    profile,
    database,
    app: 'steward',
    jobs: 'manual',
    collector: {
      routes: ROUTES,
      rateLimit: 1_000_000,
      rateLimitPerAddress: 1_000_000,
    },
    props: PROPS,
    events: EVENTS,
    onWarning: (w) => warnings.push(w),
    authorize: () => true,
    ...extra,
  });
  open.push(zw);
  const all = (sql: string) =>
    database.prepare(sql).all() as Record<string, unknown>[];
  return { zw, database, warnings, all };
}

const post = (
  body: BodyInit | null,
  headers: Record<string, string> = {},
  method = 'POST',
) =>
  new Request(`${ORIGIN}/zw/collect`, {
    method,
    body: method === 'POST' ? body : null,
    headers: { 'user-agent': UA, origin: ORIGIN, ...headers },
  });

const BEACON_STATUS = [204, 400, 403, 405, 413, 415, 429];
const BEACON_REASONS = ['malformed', 'invalid_route', 'unknown_route'];

/** A beacon body as text, valid or not; the shapes the property must survive. */
function beaconBody(r: Rng): string {
  switch (r.int(12)) {
    case 0:
      return JSON.stringify({ route: r.pick(ROUTES) });
    case 1:
      return JSON.stringify({
        route: r.pick(ROUTES),
        referrer: r.pick([
          'https://news.example/a?b=1#c',
          'https://user:pw@news.example:8443/x',
          'javascript:alert(1)',
          'http://[::1]/x',
          'data:text/html,<b>',
          str(r, 400),
          null,
        ]),
      });
    case 2:
      return JSON.stringify({ route: str(r, 260) });
    case 3:
      return JSON.stringify(obj(r, 2));
    case 4:
      return JSON.stringify(json(r));
    case 5:
      return `{"route":${JSON.stringify(r.pick(ROUTES))},"__proto__":{"route":"/x"}}`;
    case 6:
      return `{"__proto__":{"route":"/settings"},"route":"/settings"}`;
    case 7:
      return str(r, 120);
    case 8:
      return `{"route":"/a","referrer":"${'é'.repeat(r.int(700))}"}`;
    case 9:
      return `{"route":"${r.pick(ROUTES)}","at":${String(r.int(1e9))}}`;
    case 10:
      return '{"route":"/settings"'.slice(0, r.int(20));
    default:
      return JSON.stringify({
        route: `/${Array.from({ length: r.int(30) }, () => str(r, 6)).join('/')}`,
      });
  }
}

describe('collector body, generated', () => {
  for (const seed of [1, 2, 3]) {
    it(`never 5xx, only documented refusals, stores only known routes (seed ${String(seed)})`, async () => {
      const r = rng(seed);
      const { zw, all, warnings } = make('internal-betrvg');
      for (let i = 0; i < RUNS; i++) {
        const type = r.pick([
          'text/plain;charset=UTF-8',
          'application/json',
          'application/json; charset=utf-8',
          'text/plain',
          'text/html',
          'application/x-www-form-urlencoded',
          'multipart/form-data; boundary=x',
          '',
          str(r, 20).replace(/[^\x21-\x7e]/g, '-'),
        ]);
        const method = r.pick([
          'POST',
          'POST',
          'POST',
          'GET',
          'PUT',
          'OPTIONS',
        ]);
        const raw = r.chance(0.1)
          ? new Uint8Array(Array.from({ length: r.int(64) }, () => r.int(256)))
          : r.chance(0.05)
            ? beaconBody(r).padEnd(2000, ' ')
            : beaconBody(r);
        const res = await zw.handler(
          post(
            raw as BodyInit,
            type === '' ? {} : { 'content-type': type },
            method,
          ),
          { remoteAddress: '198.51.100.7' },
        );
        const at = `seed ${String(seed)} #${String(i)}`;
        expect(BEACON_STATUS, at).toContain(res.status);
        if (res.status === 400) {
          const body = (await res.json()) as { error: string; reason: string };
          expect(body.error, at).toBe('invalid_beacon');
          expect(BEACON_REASONS, at).toContain(body.reason);
        }
      }
      expect(warnings).toEqual([]);
      const rows = all('SELECT * FROM zw_events');
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.kind).toBe('view');
        expect(ROUTES).toContain(row.name);
        expect(row.props).toBeNull();
        // Only a bare host name is kept of a referrer.
        expect(text(row.referrer_host)).toMatch(/^[a-z0-9.\-[\]:]*$/);
        expect(text(row.referrer_host)).not.toMatch(/[/?#@\s]/);
        expect(row.country).toBeNull();
      }
    });
  }

  it('gives the same verdicts as isRouteTemplate and the allow-list', async () => {
    const r = rng(11);
    const { zw, all } = make('internal-betrvg');
    let stored = 0;
    for (let i = 0; i < RUNS; i++) {
      const route = r.chance(0.5) ? str(r, 40) : `/${str(r, 10)}/${str(r, 10)}`;
      const res = await zw.handler(
        post(JSON.stringify({ route }), { 'content-type': 'application/json' }),
        { remoteAddress: '198.51.100.8' },
      );
      if (res.status === 204) stored += 1;
      expect(res.status === 204, `route ${JSON.stringify(route)}`).toBe(
        isRouteTemplate(route) && ROUTES.includes(route),
      );
    }
    expect(all('SELECT name FROM zw_events')).toHaveLength(stored);
  });

  it('refuses a route that is very long or has very many segments', async () => {
    const { zw, all } = make('product', { collector: true });
    for (const route of [
      `/${'a'.repeat(100_000)}`,
      `/${'a/'.repeat(50_000)}`,
      `/${'😀'.repeat(150)}`,
      `/${'a'.repeat(199)}`.concat('\u0000'),
    ]) {
      const res = await zw.handler(
        post(JSON.stringify({ route }), { 'content-type': 'text/plain' }),
        { remoteAddress: '198.51.100.9' },
      );
      expect([400, 413], route.slice(0, 20)).toContain(res.status);
    }
    expect(all('SELECT name FROM zw_events')).toEqual([]);
  });
});

const STATS_KEYS = [
  'metrics',
  'dimension',
  'granularity',
  'period',
  'from',
  'to',
  'format',
  'limit',
  'before',
  'actor',
  'outcome',
  'filter.device',
  'filter.route',
  'filter.module',
  'filter.kind',
  'filter.name',
  'filter.country',
  'filter.prop.trigger',
  'filter.prop.nope',
  'filter.__proto__',
  'filter.constructor',
  'filter.toString',
  'filter.',
];
const DIMENSIONS = [
  'route',
  'module',
  'kind',
  'name',
  'device',
  'country',
  'referrer_host',
  'prop.trigger',
  'prop.mode',
  'prop.nope',
  'prop.',
  'prop.__proto__',
];
const DAYS = [
  '2026-12-01',
  '2026-12-02',
  '2026-02-29',
  '2024-02-29',
  '2026-13-01',
  '2026-00-10',
  '0000-01-01',
  '9999-12-31',
  '2026-12-1',
  '+2026-12-01',
  '２０２６-12-01',
];

function value(r: Rng, key: string): string {
  if (key === 'metrics')
    return r.pick([
      'events',
      'visitors',
      'visitor_days',
      'events,visitors',
      'events,',
      ',',
      'bogus',
      str(r),
    ]);
  if (key === 'dimension') return r.chance(0.8) ? r.pick(DIMENSIONS) : str(r);
  if (key === 'granularity') return r.pick(['day', 'hour', 'week', '', str(r)]);
  if (key === 'format') return r.pick(['json', 'csv', 'xml', '', str(r)]);
  if (key === 'period')
    return r.pick([
      '7d',
      '30d',
      '0d',
      '1d',
      '999999d',
      '1000000d',
      '-1d',
      '7D',
      `${r.pick(DAYS)}..${r.pick(DAYS)}`,
      '2026-12-01..2026-12-01',
      str(r),
    ]);
  if (key === 'from' || key === 'to') return r.pick(DAYS);
  if (key === 'limit' || key === 'before')
    return r.pick([
      '1',
      '100',
      '1000',
      '1001',
      '0',
      '-1',
      '1.5',
      '1e3',
      '9'.repeat(30),
      str(r),
    ]);
  if (key === 'outcome')
    return r.pick([
      'answered',
      'not_allowed_by_profile',
      'invalid_question',
      str(r),
    ]);
  return str(r);
}

function statsUrl(r: Rng, path: string): string {
  const q = new URLSearchParams();
  const base = r.chance(0.7);
  if (base && path === 'stats') {
    q.set('metrics', r.pick(['events', 'visitor_days', 'events,visitors']));
    q.set('period', r.pick(['7d', '30d', '2026-12-01..2026-12-03']));
  }
  for (let n = r.int(6); n > 0; n--) {
    const key = r.chance(0.9) ? r.pick(STATS_KEYS) : str(r, 12);
    q.append(key, value(r, key));
  }
  const text = q.toString();
  // Sometimes send the raw, unescaped text instead.
  return `${ORIGIN}/zw/api/v1/${path}${r.chance(0.1) ? `?${str(r, 40)}` : text === '' ? '' : `?${text}`}`;
}

async function seeded(profile: ZaehlwerkConfig['profile']) {
  const h = make(profile);
  const day = Date.parse('2026-12-01T09:00:00Z');
  for (let u = 1; u <= 8; u++) {
    for (const route of ROUTES.slice(0, 3))
      await h.zw.record({
        method: 'GET',
        route,
        status: 200,
        contentType: 'text/html',
        headers: { 'user-agent': UA },
        remoteAddress: `198.51.100.${String(u)}`,
        at: day,
      });
    await h.zw.track('process.run_started', { trigger: 'cron' });
  }
  await h.zw.runJobs(Date.parse('2026-12-02T00:10:00Z'));
  return h;
}

describe('stats and access-log query parameters, generated', () => {
  for (const profile of ['internal-betrvg', 'product', 'public-site'] as const)
    for (const path of ['stats', 'access-log'])
      it(`${path} on ${profile}: 200, 400 invalid_question or 403 only`, async () => {
        const r = rng(path.length * 100 + profile.length);
        const h = await seeded(profile);
        const seen = new Set<number>();
        for (let i = 0; i < RUNS; i++) {
          const url = statsUrl(r, path);
          const res = await h.zw.handler(new Request(url));
          seen.add(res.status);
          const at = `${path} ${profile} #${String(i)} ${url}`;
          const ok = res.status === 200;
          expect([200, 400, 403], at).toContain(res.status);
          if (ok) continue;
          const body = (await res.json()) as { error: string };
          expect(
            res.status === 400
              ? ['invalid_question']
              : ['not_allowed_by_profile'],
            at,
          ).toContain(body.error);
        }
        expect(h.warnings).toEqual([]);
        // The generator reaches both the answers and the refusals.
        expect(seen.has(400)).toBe(true);
        // (public-site keeps no access log, so that endpoint always refuses.)
        if (path === 'stats' || profile !== 'public-site')
          expect(seen.has(200)).toBe(true);
        // Every logged question is valid JSON of its own shape.
        for (const row of h.all('SELECT question, outcome FROM zw_access_log'))
          expect(() => void JSON.parse(text(row.question))).not.toThrow();
      });

  it('answers questions asked as objects with a refusal, never a throw', async () => {
    const h = await seeded('internal-betrvg');
    const r = rng(77);
    const codes = ['invalid_question', 'not_allowed_by_profile'];
    for (let i = 0; i < RUNS; i++) {
      const q = {
        metrics: r.chance(0.8)
          ? [r.pick(['events', 'visitors', 'x'])]
          : json(r),
        dimensions: r.chance(0.5)
          ? Array.from({ length: r.int(4) }, () =>
              r.chance(0.8) ? r.pick(DIMENSIONS) : json(r, 1),
            )
          : json(r, 1),
        filters: r.chance(0.5)
          ? (JSON.parse(
              `{${Array.from(
                { length: r.int(4) },
                () =>
                  `${JSON.stringify(r.pick([...DIMENSIONS, '__proto__', 'constructor']))}: ${JSON.stringify(r.chance(0.7) ? [str(r)] : json(r, 1))}`,
              ).join(',')}}`,
            ) as unknown)
          : json(r, 2),
        period: r.chance(0.7)
          ? { from: r.pick(DAYS.slice(0, 4)), to: r.pick(DAYS.slice(0, 4)) }
          : json(r, 2),
        granularity: r.chance(0.6) ? undefined : json(r, 1),
      };
      const res = await h.zw.ask('actor', q as never);
      if ('error' in res) expect(codes, JSON.stringify(q)).toContain(res.error);
      else expect(res.rows).toBeInstanceOf(Array);
    }
  });
});

describe('regressions found by the generated inputs', () => {
  it('reads filter.<name> for an inherited object name as an unknown dimension', async () => {
    const h = make('product');
    for (const name of ['__proto__', 'constructor', 'toString']) {
      const res = await h.zw.handler(
        new Request(
          `${ORIGIN}/zw/api/v1/stats?metrics=events&period=7d&filter.${name}=x`,
        ),
      );
      expect(res.status, name).toBe(400);
      const body = (await res.json()) as { error: string; message: string };
      expect(body.error).toBe('invalid_question');
      expect(body.message, name).toBe(`unknown dimension ${name}`);
    }
  });
});

describe('props allow-list, generated', () => {
  it('stores only allow-listed keys with string, number or boolean values', async () => {
    const r = rng(5);
    const h = make('product');
    const names = [
      'process.run_started',
      'report.exported',
      'unlisted',
      '__proto__',
      'constructor',
      'toString',
      str(r),
    ];
    for (let i = 0; i < RUNS; i++) {
      const props: unknown = r.chance(0.1)
        ? r.pick([null, 'trigger', 5, true, ['trigger'], undefined])
        : (() => {
            const o = obj(r, 2);
            for (const key of ['trigger', 'mode', 'secret', '__proto__'])
              if (r.chance(0.5))
                Object.defineProperty(o, key, {
                  value: r.chance(0.5)
                    ? str(r, 120)
                    : r.pick([
                        1,
                        -0,
                        NaN,
                        Infinity,
                        2 ** 53,
                        true,
                        null,
                        [1],
                        { a: 1 },
                      ]),
                  enumerable: true,
                  configurable: true,
                  writable: true,
                });
            return o;
          })();
      const name = r.pick(names);
      if (name === '') continue;
      await h.zw.track(name, props as never);
    }
    const rows = h.all(
      "SELECT name, props FROM zw_events WHERE kind = 'event'",
    );
    expect(rows.length).toBeGreaterThan(0);
    const allowed: Record<string, string[]> = {
      ...PROPS,
      'report.exported': [],
    };
    for (const row of rows) {
      if (row.props === null) continue;
      const stored = JSON.parse(text(row.props)) as Record<string, unknown>;
      const keys = Object.keys(stored);
      expect(keys.length).toBeGreaterThan(0);
      for (const [key, v] of Object.entries(stored)) {
        expect(Object.hasOwn(allowed, text(row.name)), text(row.name)).toBe(
          true,
        );
        expect(allowed[text(row.name)], text(row.name)).toContain(key);
        expect(['string', 'number', 'boolean']).toContain(typeof v);
        if (typeof v === 'string') expect(v.length).toBeLessThanOrEqual(64);
        if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it('filterProps ignores everything that is not a plain record', () => {
    for (const bad of [null, 'trigger', 5, true, ['trigger']])
      expect(filterProps(bad as never, ['trigger', 'length', '0'])).toBeNull();
  });
});

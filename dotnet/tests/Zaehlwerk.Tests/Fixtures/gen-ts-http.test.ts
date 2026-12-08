// Writes `ts_http.json`: the answers of the TypeScript SDK's HTTP handler to
// the requests below, for three configurations over the same events. It is
// skipped unless `ZW_HTTP_FIXTURE` is set, and is not part of the TypeScript
// workspace: `python/tests/fixtures/regen-ts-http.sh` copies it into the
// package, runs it and removes the copy. `python/tests/test_http_parity.py`
// replays the same events and requests through `Zaehlwerk.handle` and
// compares status, headers and body of every answer.
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createZaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const UA = 'Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0';
const HOST = 'zw.example';
const ROUTES = ['/processes/:id', '/monitors', '/settings/users', '/'];
const PROPS = { 'report.exported': ['format'] };

interface Spec {
  at: string;
  method: string;
  path: string;
  query?: string;
  headers?: [string, string][];
  body?: string;
  remote?: string;
  op?: 'jobs';
  /** An If-None-Match built from the etag of the last answer that had one. */
  inm?: 'strong' | 'weak' | 'star' | 'other';
}

interface Entry extends Spec {
  status?: number;
  response?: Record<string, string>;
  body_out?: string;
  body_sha256?: string;
}

const evs: { at: string; route?: string; name?: string; user: string; mobile?: boolean }[] =
  [];
for (const [d, day] of ['2026-12-01', '2026-12-02'].entries())
  for (let u = 1; u <= 8; u++) {
    evs.push({ at: `${day}T09:${String(10 + u)}:00Z`, route: '/processes/:id', user: `u${String(u)}` });
    evs.push({ at: `${day}T10:${String(10 + u)}:00Z`, route: '/monitors', user: `u${String(u)}`, mobile: u % 3 === 0 });
    if (u <= 6 + d) evs.push({ at: `${day}T11:${String(10 + u)}:00Z`, route: '/', user: `u${String(u)}` });
    if (u <= 2) evs.push({ at: `${day}T12:${String(10 + u)}:00Z`, route: '/settings/users', user: `u${String(u)}` });
    if (u <= 7) evs.push({ at: `${day}T13:${String(10 + u)}:00Z`, name: 'report.exported', user: `u${String(u)}` });
  }
evs.sort((a, b) => T(a.at) - T(b.at));

const RIGHTS = (name: string): [string, string] => ['x-rights', name];
const H = (...extra: [string, string][]): [string, string][] => [['host', HOST], ...extra];
const API = '/zw/api/v1';
const POST = (extra: [string, string][] = []): [string, string][] =>
  H(['content-type', 'text/plain;charset=UTF-8'], ...extra);
const same: [string, string][] = [['sec-fetch-site', 'same-origin']];
const beacon = (route: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ route, ...extra });

const NOW = '2026-12-04T09:00:00Z';

function full(): Spec[] {
  const at = NOW;
  const stats = (query: string, rights = 'view', user = 'admin@invented.example'): Spec => ({
    at, method: 'GET', path: `${API}/stats`, query,
    headers: H(RIGHTS(rights), ['x-user', user]),
  });
  const log = (query: string, rights = 'audit', user = 'auditor@invented.example'): Spec => ({
    at, method: 'GET', path: `${API}/access-log`, query,
    headers: H(RIGHTS(rights), ['x-user', user]),
  });
  const out: Spec[] = [
    // Dashboard files.
    { at, method: 'GET', path: '/zw/', headers: H() },
    { at, method: 'GET', path: '/zw', headers: H() },
    { at, method: 'GET', path: '/zw', query: 'tab=2&x=%C3%BC', headers: H() },
    { at, method: 'GET', path: '/zw/dashboard.js', headers: H() },
    { at, method: 'GET', path: '/zw/dashboard.js', headers: H(), inm: 'strong' },
    { at, method: 'GET', path: '/zw/dashboard.js', headers: H(), inm: 'weak' },
    { at, method: 'GET', path: '/zw/dashboard.js', headers: H(), inm: 'star' },
    { at, method: 'GET', path: '/zw/dashboard.js', headers: H(), inm: 'other' },
    { at, method: 'GET', path: '/zw/theme.css', headers: H() },
    { at, method: 'GET', path: '/zw/theme.css', headers: H(), inm: 'strong' },
    { at, method: 'POST', path: '/zw/', headers: H(['content-type', 'text/plain']), body: '' },
    { at, method: 'DELETE', path: '/zw/dashboard.js', headers: H() },
    { at, method: 'GET', path: '/zw/nothing', headers: H() },
    { at, method: 'GET', path: '/other/api/v1/meta', headers: H() },
    // Routing, authorize.
    { at, method: 'GET', path: `${API}/meta`, headers: H() },
    { at, method: 'GET', path: `${API}/meta`, headers: H(RIGHTS('view')) },
    { at, method: 'GET', path: `${API}/meta`, headers: H(RIGHTS('view,admin,audit')) },
    { at, method: 'POST', path: `${API}/meta`, headers: H(RIGHTS('view')) },
    { at, method: 'PUT', path: `${API}/stats`, headers: H(RIGHTS('view')) },
    { at, method: 'GET', path: `${API}/unknown`, headers: H(RIGHTS('view')) },
    { at, method: 'GET', path: `${API}/stats`, query: 'metrics=events&period=7d', headers: H(RIGHTS('audit')) },
    { at, method: 'GET', path: `${API}/access-log`, headers: H(RIGHTS('view')) },
    { at, method: 'GET', path: `${API}/access-log`, headers: H(RIGHTS('admin')) },
    { at, method: 'GET', path: `${API}/access-log`, headers: H(RIGHTS('audit')) },
    // Access log.
    log(''),
    log('limit=2'),
    log('limit=2&before=1'),
    log('limit=0'),
    log('limit=1001'),
    log('limit=abc'),
    log('limit=2&limit=3'),
    log('before=0'),
    log('format=xml'),
    log('format='),
    log('actor='),
    log('actor=auditor@invented.example&limit=3'),
    log('outcome=invalid_question&limit=3'),
    log('outcome=nope'),
    log('unknown=1'),
    log('format=csv&limit=2'),
    log('format=csv&limit=1000'),
    log('format=csv&limit=3', 'admin', 'x=y,"q"'),
    log('format=csv&limit=3', 'admin', '=SUM(A1)'),
    log('format=csv&limit=3', 'admin', '@evil'),
    log('format=csv&limit=3', 'admin', '+1'),
    log('format=csv&limit=3', 'admin', 'tab\t'),
    log('format=csv&actor=%3DSUM(A1)'),
    { at, method: 'GET', path: `${API}/access-log`, query: 'limit=1', headers: H(RIGHTS('audit')) },
    // Stats.
    stats('metrics=events,visitors&dimension=route&from=2026-12-01&to=2026-12-01'),
    stats('metrics=events&metrics=visitors&dimension=route&dimension=device&period=2026-12-01..2026-12-02'),
    stats('metrics=events&period=3d&granularity=day'),
    stats('metrics=events&dimension=route&period=3d&granularity=hour'),
    stats('metrics=events,%20visitors&dimension=module&period=3d'),
    stats('metrics=events&dimension=name&period=3d&filter.name=report.exported'),
    stats('metrics=events&dimension=prop.format&period=3d'),
    stats('metrics=events&dimension=route&period=3d&actor=x'),
    stats('metrics=events&metrics=&period=3d'),
    stats('metrics=&period=3d'),
    stats('period=3d'),
    stats('metrics=events'),
    stats('metrics=events&period=3d&from=2026-12-01&to=2026-12-02'),
    stats('metrics=events&from=2026-12-01'),
    stats('metrics=events&period=0d'),
    stats('metrics=events&period=30d'),
    stats('metrics=events&period=31d'),
    stats('metrics=events&period=999999d'),
    stats('metrics=events&period=100000d'),
    stats('metrics=events&period=2026-12-01..2026-02-30'),
    stats('metrics=events&from=2026-13-01&to=2026-13-02'),
    stats('metrics=events&from=2026-12-02&to=2026-12-01'),
    stats('metrics=events&from=2026-12-01&to=2027-02-01'),
    stats('metrics=events&from=2026-2-1&to=2026-12-01'),
    stats('metrics=events&from=2024-02-29&to=2024-02-29'),
    stats('metrics=events&period=3d&period=7d'),
    stats('metrics=events&period=3d&granularity=day&granularity=hour'),
    stats('metrics=clicks&period=3d'),
    stats('metrics=events&dimension=prop.secret&period=3d'),
    stats('metrics=events&dimension=route&filter.=x&period=3d'),
    stats('metrics=events&dimension=route&period=3d&filter.device=mobile'),
    stats('metrics=events&dimension=route&filter.device=&period=3d'),
    stats('metrics=events&dimension=route&filter.device=a&filter.device=b&period=3d'),
    stats('metrics=events&granularity=week&period=3d'),
    stats('metrics=events&period=%E2%82%AC3d'),
    // The collector: methods, origins, media type, size, body.
    { at, method: 'OPTIONS', path: '/zw/collect', headers: H(['origin', 'https://app.example']) },
    { at, method: 'OPTIONS', path: '/zw/collect', headers: H(['origin', 'https://evil.example']) },
    { at, method: 'OPTIONS', path: '/zw/collect', headers: H(['origin', 'https://zw.example']) },
    { at, method: 'OPTIONS', path: '/zw/collect', headers: H(...same) },
    { at, method: 'OPTIONS', path: '/zw/collect', headers: H() },
    { at, method: 'GET', path: '/zw/collect', headers: H() },
    { at, method: 'DELETE', path: '/zw/collect', headers: H(['origin', 'https://app.example']) },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://evil.example']]), body: beacon('/monitors') },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://zw.example']]), body: beacon('/monitors'), remote: '198.51.100.1' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://ZW.example:443']]), body: beacon('/monitors'), remote: '198.51.100.2' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'http://zw.example:80']]), body: beacon('/monitors'), remote: '198.51.100.2' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://zw.example:8443']]), body: beacon('/monitors'), remote: '198.51.100.2' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'null']]), body: beacon('/monitors'), remote: '198.51.100.2' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'not a url']]), body: beacon('/monitors'), remote: '198.51.100.2' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://app.example']]), body: beacon('/monitors'), remote: '198.51.100.3' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['sec-fetch-site', 'cross-site']]), body: beacon('/monitors') },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['sec-fetch-site', 'same-site']]), body: beacon('/monitors') },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['sec-fetch-site', 'none']]), body: beacon('/monitors'), remote: '198.51.100.4' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://other.example'], ['sec-fetch-site', 'cross-site']]), body: beacon('/monitors') },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://front.example']]), body: beacon('/monitors'), remote: '198.51.100.5' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://behind.example']]), body: beacon('/monitors'), remote: '198.51.100.5' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([['origin', 'https://behind.example'], ['x-forwarded-host', 'other.example, behind.example']]), body: beacon('/monitors'), remote: '198.51.100.5' },
    { at, method: 'POST', path: '/zw/collect', headers: [['host', HOST], ['content-type', 'application/json'], ...same], body: beacon('/monitors'), remote: '198.51.100.6' },
    { at, method: 'POST', path: '/zw/collect', headers: [['host', HOST], ['content-type', 'Application/JSON ; charset=utf-8'], ...same], body: beacon('/monitors'), remote: '198.51.100.7' },
    { at, method: 'POST', path: '/zw/collect', headers: [['host', HOST], ['content-type', 'text/plainx'], ...same], body: beacon('/monitors') },
    { at, method: 'POST', path: '/zw/collect', headers: [['host', HOST], ['content-type', 'application/xml'], ...same], body: beacon('/monitors') },
    { at, method: 'POST', path: '/zw/collect', headers: [['host', HOST], ['content-type', 'application/json'], ...same, ['content-length', '5000']], body: beacon('/monitors') },
    { at, method: 'POST', path: '/zw/collect', headers: [['host', HOST], ['content-type', 'application/json'], ...same, ['content-length', 'abc']], body: beacon('/monitors'), remote: '198.51.100.8' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: beacon('/monitors', { referrer: 'x'.repeat(600) }) },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: 'not json' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '[]' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: 'null' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '"x"' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '{"route":NaN}' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '{"route":"/monitors","at":"2026-11-01T09:00:00Z"}' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '{"route":5}' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '{"route":"/monitors","referrer":5}' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '{}' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: '﻿' + beacon('/monitors'), remote: '198.51.100.9' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: beacon('/monitors', { referrer: null }), remote: '198.51.100.10' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: beacon('/monitors', { referrer: 'https://news.example/x' }), remote: '198.51.100.11' },
    // Route templates.
    ...[
      '/processes/4711', '/processes/:id', '/processes/:1', '/processes/:', '/processes/*', '/*', '/a/*/b',
      '/processes/550e8400-e29b-41d4-a716-446655440000', '/processes/550e8400e29b41d4a716446655440000',
      '/processes/abcdef0123456789', '/processes/abcdef012345678', '/processes?x=1', '/processes#x',
      '/people/z@example.com', '/50%25', '/a b', 'processes', '', '/' + 'a'.repeat(200), '/' + 'a'.repeat(199),
      '/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p', '/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q', '/monitors/', '//', '/a//b',
      '/übersicht', '/a b', '/a b', '/a﻿b', '/a\u0085b', '/١٢', '/x/1a', '/x/12',
      '/', '/settings/users',
    ].map((route, i): Spec => ({ at, method: 'POST', path: '/zw/collect', headers: POST(same), body: beacon(route), remote: `10.1.0.${String(i + 1)}` })),
    // Fixed windows per address: 3 per minute, then Retry-After; a new minute.
    ...[0, 0, 0, 0, 0].map((): Spec => ({ at: '2026-12-04T09:10:00Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '203.0.113.50']]), body: beacon('/monitors'), remote: '10.0.0.1' })),
    { at: '2026-12-04T09:10:20.500Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '203.0.113.50']]), body: beacon('/monitors'), remote: '10.0.0.1' },
    { at: '2026-12-04T09:10:59.999Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '203.0.113.50']]), body: beacon('/monitors'), remote: '10.0.0.1' },
    { at: '2026-12-04T09:11:00Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '203.0.113.50']]), body: beacon('/monitors'), remote: '10.0.0.1' },
    // Repeated X-Forwarded-For lines are one list; trustProxy 1 takes the last.
    ...[0, 0, 0].map((): Spec => ({ at: '2026-12-04T09:20:00Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '198.51.100.99'], ['X-Forwarded-For', '203.0.113.60']]), body: beacon('/monitors'), remote: '10.0.0.1' })),
    { at: '2026-12-04T09:20:01Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '198.51.100.98, 203.0.113.60']]), body: beacon('/monitors'), remote: '10.0.0.1' },
    { at: '2026-12-04T09:20:02Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '198.51.100.98, 203.0.113.61']]), body: beacon('/monitors'), remote: '10.0.0.1' },
    { at: '2026-12-04T09:20:03Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['X-FORWARDED-FOR', 'not-an-ip']]), body: beacon('/monitors'), remote: '10.0.0.1' },
    { at: '2026-12-04T09:20:03Z', method: 'POST', path: '/zw/collect', headers: POST(same), body: beacon('/monitors') },
    // A host key (x-session) with its own bucket and the address ceiling.
    ...[0, 0, 0, 0].map((): Spec => ({ at: '2026-12-04T09:30:00Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-session', 's-1']]), body: beacon('/monitors'), remote: '10.0.0.2' })),
    ...[2, 3, 4, 5, 6].map((n): Spec => ({ at: '2026-12-04T09:30:01Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-session', `s-${String(n)}`]]), body: beacon('/monitors'), remote: '10.0.0.2' })),
    { at: '2026-12-04T09:30:03Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-session', 'boom']]), body: beacon('/monitors'), remote: '10.0.0.3' },
    { at: '2026-12-04T09:30:03Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-session', 'k'.repeat(257)]]), body: beacon('/monitors'), remote: '10.0.0.4' },
    { at: '2026-12-04T09:30:03Z', method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-session', 'k'.repeat(256)]]), body: beacon('/monitors'), remote: '10.0.0.4' },
    // The beacons count as views; nothing of them is shown but counts.
    { at: '2026-12-05T03:00:00Z', method: 'GET', path: `${API}/meta`, headers: H(RIGHTS('view')) },
    { at: '2026-12-05T03:00:00Z', op: 'jobs', method: 'GET', path: '' },
    { at: '2026-12-05T03:01:00Z', method: 'GET', path: `${API}/meta`, headers: H(RIGHTS('view')) },
    { at: '2026-12-05T03:01:00Z', method: 'GET', path: `${API}/stats`, query: 'metrics=events,visitors&dimension=route&from=2026-12-04&to=2026-12-04', headers: H(RIGHTS('view'), ['x-user', 'admin@invented.example']) },
    { at: '2026-12-05T03:02:00Z', method: 'GET', path: `${API}/access-log`, query: 'limit=3', headers: H(RIGHTS('audit'), ['x-user', 'auditor@invented.example']) },
  ];
  return out;
}

/** The shorter list for the other profiles. */
function short(): Spec[] {
  const at = NOW;
  const r = (path: string, query: string | undefined, rights: string): Spec => ({
    at, method: 'GET', path, ...(query === undefined ? {} : { query }),
    headers: H(RIGHTS(rights), ['x-user', 'admin@invented.example']),
  });
  return [
    r(`${API}/meta`, undefined, 'view,audit'),
    r(`${API}/stats`, 'metrics=events,visitors&dimension=route&period=3d', 'view'),
    r(`${API}/stats`, 'metrics=events&dimension=route&period=3d&granularity=hour', 'view'),
    r(`${API}/stats`, 'metrics=events&dimension=route&period=3d&granularity=day', 'view'),
    r(`${API}/stats`, 'metrics=events&dimension=name&period=3d', 'view'),
    r(`${API}/stats`, 'metrics=events&dimension=country&period=3d', 'view'),
    r(`${API}/access-log`, undefined, 'audit'),
    r(`${API}/access-log`, 'format=csv', 'audit'),
    r(`${API}/access-log`, 'format=csv&limit=1', 'admin'),
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: beacon('/monitors'), remote: '198.51.100.1' },
    { at, method: 'POST', path: '/zw/collect', headers: POST(same), body: beacon('/secret'), remote: '198.51.100.1' },
    { at, method: 'POST', path: '/zw/collect', headers: POST([...same, ['x-forwarded-for', '203.0.113.9']]), body: beacon('/processes/:id'), remote: '198.51.100.1' },
    { at, method: 'GET', path: '/zw/', headers: H() },
    r(`${API}/meta`, undefined, 'view'),
  ];
}

const CASES = [
  {
    label: 'product',
    profile: 'product',
    extra: {
      trustProxy: 1,
      maxPeriodDays: 30,
      dashboard: { title: 'Zähl <"werk"> & \'Co\'', locale: 'de', theme: { '--zw-accent': '#336699' } },
      collector: {
        routes: ROUTES,
        origins: ['https://app.example', 'https://front.example'],
        bodyLimit: 512,
        rateLimit: 3,
        rateLimitPerAddress: 6,
        rateLimitKey: 'header',
      },
    },
    specs: full,
  },
  {
    label: 'workforce',
    profile: 'workforce',
    extra: { collector: { routes: ROUTES }, modules: { depth: 2 } },
    specs: short,
  },
  {
    label: 'public-site',
    profile: 'public-site',
    extra: { collector: true, basePath: '/zw/', trustProxy: ['203.0.113.9'] },
    specs: short,
  },
];

it.skipIf(!process.env.ZW_HTTP_FIXTURE)('writes the fixture', async () => {
  const cases: unknown[] = [];
  for (const c of CASES) {
    const db = new DatabaseSync(':memory:');
    let clock = T(evs[0]?.at ?? '');
    const { rateLimitKey: keyed, ...collector } = (c.extra.collector ?? {}) as Record<string, unknown>;
    const zw = createZaehlwerk({
      profile: c.profile,
      database: db,
      app: 'steward',
      jobs: 'manual',
      props: PROPS,
      eventsWithoutPerson: [],
      ...(c.profile === 'public-site'
        ? {}
        : {
            identify: (r: unknown) =>
              r instanceof Request
                ? (r.headers.get('x-user') ?? undefined)
                : (r as { user?: string }).user,
          }),
      authorize: (r: unknown, action: string) =>
        ((r as Request).headers.get('x-rights') ?? '').split(',').includes(action),
      now: () => clock,
      onWarning: () => undefined,
      ...c.extra,
      collector:
        c.extra.collector === undefined
          ? false
          : keyed === undefined
            ? c.extra.collector
            : {
                ...collector,
                rateLimitKey: (r: unknown) => {
                  const v = (r as Request).headers.get('x-session');
                  if (v === 'boom') throw new Error('invented');
                  return v;
                },
              },
    } as never);
    for (const e of evs) {
      clock = T(e.at);
      const headers = { 'user-agent': e.mobile ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148' : UA };
      const request = { user: e.user };
      if (e.route !== undefined)
        await zw.record({ method: 'GET', route: e.route, status: 200, contentType: 'text/html', headers, remoteAddress: '198.51.100.7', request, at: clock });
      else
        await zw.track(e.name ?? '', { format: 'pdf' } as never, { request: { headers, remoteAddress: '198.51.100.7', request } });
    }
    clock = T('2026-12-03T00:10:00Z');
    await zw.runJobs(clock);
    const log: Entry[] = [];
    let lastEtag: string | undefined;
    let last = 0;
    for (const spec of c.specs()) {
      clock = T(spec.at);
      if (clock !== last) {
        // A request starts the overdue day close in the background; a
        // POST is no view, so this only lets that run finish first.
        await zw.record({ method: 'POST', route: '/prime', status: 200, headers: {} });
        await new Promise((r) => setTimeout(r, 30));
        last = clock;
      }
      if (spec.inm !== undefined) {
        const tag = lastEtag ?? '';
        spec.headers = [
          ...(spec.headers ?? []),
          ['if-none-match', { strong: tag, weak: `W/${tag}`, star: '*', other: '"nope"' }[spec.inm]],
        ];
      }
      if (spec.op === 'jobs') {
        await zw.runJobs(clock);
        log.push({ ...spec });
        continue;
      }
      const url = `https://${HOST}${spec.path}${spec.query === undefined ? '' : `?${spec.query}`}`;
      const init: RequestInit = { method: spec.method, headers: new Headers(spec.headers) };
      if (spec.body !== undefined && spec.method === 'POST') init.body = spec.body;
      const res = await zw.handler(new Request(url, init), spec.remote === undefined ? {} : { remoteAddress: spec.remote });
      const bytes = Buffer.from(await res.arrayBuffer());
      const headers: Record<string, string> = {};
      for (const [k, v] of res.headers) headers[k] = v;
      if (headers.etag !== undefined && res.status === 200) lastEtag = headers.etag;
      const e: Entry = { ...spec, status: res.status, response: headers };
      if ((headers['content-type'] ?? '').startsWith('text/javascript'))
        e.body_sha256 = createHash('sha256').update(bytes).digest('hex');
      else e.body_out = bytes.toString('utf8');
      log.push(e);
    }
    await zw.close();
    cases.push({ label: c.label, profile: c.profile, config: c.extra, requests: log });
  }
  // The fixture must exercise what it names.
  const all = (cases as { requests: Entry[] }[]).flatMap((c) => c.requests);
  const statuses = new Set(all.map((e) => e.status));
  for (const s of [200, 204, 304, 308, 400, 403, 404, 405, 413, 415, 429])
    expect(statuses.has(s)).toBe(true);
  // Header lists repeat: each distinct one is stored once, by index.
  const reqHeaders: unknown[] = [];
  const resHeaders: unknown[] = [];
  const intern = (table: unknown[], value: unknown) => {
    const key = JSON.stringify(value);
    const at = table.findIndex((v) => JSON.stringify(v) === key);
    if (at >= 0) return at;
    table.push(value);
    return table.length - 1;
  };
  const bodies: string[] = [];
  const packed = (cases as { label: string; profile: string; config: unknown; requests: Entry[] }[]).map((c) => ({
    ...c,
    requests: c.requests.map((e) => ({
      ...(e.at === NOW ? {} : { at: e.at }),
      ...(e.op === undefined ? {} : { op: e.op }),
      m: e.method,
      p: e.path,
      ...(e.query === undefined ? {} : { q: e.query }),
      ...(e.headers === undefined ? {} : { h: intern(reqHeaders, e.headers) }),
      ...(e.body === undefined ? {} : { b: e.body }),
      ...(e.remote === undefined ? {} : { r: e.remote }),
      ...(e.status === undefined ? {} : { s: e.status }),
      ...(e.response === undefined ? {} : { rh: intern(resHeaders, e.response) }),
      ...(e.body_out === undefined || e.body_out === '' ? {} : { o: intern(bodies, e.body_out) }),
      ...(e.body_sha256 === undefined ? {} : { sha256: e.body_sha256 }),
    })),
  }));
  const text = JSON.stringify({ now: NOW, events: evs, request_headers: reqHeaders, response_headers: resHeaders, bodies, cases: packed }) + '\n';
  expect(text.length).toBeLessThan(60_000);
  writeFileSync(process.env.ZW_HTTP_FIXTURE ?? '', text);
});

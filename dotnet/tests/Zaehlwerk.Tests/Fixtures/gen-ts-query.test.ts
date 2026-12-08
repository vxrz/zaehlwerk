// Writes `ts_query.json`: the answers the TypeScript SDK gives to the
// questions below, over events generated here. It is skipped unless
// `ZW_QUERY_FIXTURE` is set, and is not part of the TypeScript workspace:
// `regen-ts-query.sh` (in this directory) copies it into the package, runs it
// and removes the copy. `QueryParityTests.cs` replays the same events through
// the C# SDK and compares every answer. This file and `ts_query.json` must stay
// identical to their copies in python/tests/fixtures (#191 unifies them).
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createZaehlwerk } from '../core/zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const UA_DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0';
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148';

interface Ev {
  at: string;
  route?: string;
  name?: string;
  props?: Record<string, unknown>;
  referrer?: string;
  user?: string;
  ip?: string;
  mobile?: boolean;
}

// A fixed pseudo-random sequence, so the events are the same on every run.
let seed = 42;
const next = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor((seed / 2147483648) * n);
};

// Route, how many users visit it (the first n of u1..u24), and its weight.
const ROUTES: [string, number, number][] = [
  ['/processes/:id', 24, 30],
  ['/processes/:id/runs', 12, 12],
  ['/monitors', 16, 14],
  ['/settings/users', 7, 6],
  ['/settings/roles', 3, 4],
  ['/audit/logs/:id', 6, 6],
  ['/', 20, 10],
];
const WEIGHT = ROUTES.reduce((s, r) => s + r[2], 0);

function events(): Ev[] {
  const out: Ev[] = [];
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    for (let i = 0; i < 70; i++) {
      const hour = 6 + next(14);
      const minute = next(60);
      const at = `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;
      const kind = next(10);
      const ev: Ev = { at };
      if (kind === 0) {
        ev.name = 'webhook.received';
      } else if (kind === 1) {
        ev.name = 'report.exported';
        ev.user = `u${String(1 + next(10))}`;
        ev.props = {
          format: ['pdf', 'csv', 'übersicht'][next(3)],
          n: [1, 2.5, 3][next(3)],
        };
      } else {
        let w = next(WEIGHT);
        const r = ROUTES.find((x) => (w -= x[2]) < 0) ?? ROUTES[0];
        ev.route = r?.[0];
        ev.user = `u${String(1 + next(r?.[1] ?? 1))}`;
        const ref = next(10);
        if (ref < 2) ev.referrer = 'https://news.example/x';
        else if (ref < 3) ev.referrer = 'https://bücher.example/?q=1';
      }
      if (ev.user !== undefined && next(10) < 3) ev.mobile = true;
      if (ev.user !== undefined && next(10) < 2) ev.ip = '203.0.113.9';
      out.push(ev);
    }
  }
  // An exact tie: two routes of one module with the same visitors and
  // events, and a third below k. The module line hides one of the two, by
  // UTF-8 byte order: '/ties/～' (U+FF5E, EF BD 9E) before '/ties/😀'
  // (F0 9F 98 80), the other way round in UTF-16 order.
  for (let i = 1; i <= 6; i++)
    for (const route of ['/ties/～', '/ties/😀'])
      out.push({ at: '2026-12-02T10:00:00Z', route, user: `t${String(i)}` });
  for (const user of ['t1', 't2'])
    out.push({ at: '2026-12-02T10:30:00Z', route: '/ties/x', user });
  return out.sort((a, b) => T(a.at) - T(b.at));
}

const D1 = { from: '2026-12-01', to: '2026-12-01' };
const D2 = { from: '2026-12-02', to: '2026-12-02' };
const D3 = { from: '2026-12-03', to: '2026-12-03' };
const ALL = { from: '2026-12-01', to: '2026-12-03' };

const QUESTIONS: unknown[] = [
  { metrics: ['events', 'visitors'], dimensions: ['route'], period: D2 },
  { metrics: ['events', 'visitors'], dimensions: ['route'], period: D1 },
  {
    metrics: ['events', 'visitors'],
    dimensions: ['route'],
    period: ALL,
    granularity: 'day',
  },
  { metrics: ['events', 'visitor_days'], dimensions: ['route'], period: ALL },
  { metrics: ['events'], dimensions: ['route', 'device'], period: D1 },
  { metrics: ['events', 'visitor_days'], dimensions: ['module'], period: ALL },
  { metrics: ['events', 'visitors'], dimensions: ['name'], period: D2 },
  {
    metrics: ['events', 'visitors'],
    dimensions: ['kind'],
    period: ALL,
    granularity: 'day',
  },
  { metrics: ['events'], dimensions: ['route'], period: D1, granularity: 'hour' },
  {
    metrics: ['events'],
    dimensions: ['device'],
    period: { from: '2026-12-01', to: '2026-12-02' },
    granularity: 'hour',
  },
  {
    metrics: ['events'],
    dimensions: ['route'],
    filters: { device: ['mobile'] },
    period: D1,
  },
  {
    metrics: ['events', 'visitors'],
    dimensions: ['prop.format'],
    filters: { name: ['report.exported'] },
    period: D1,
  },
  { metrics: ['events', 'visitor_days'], dimensions: ['prop.n'], period: ALL },
  { metrics: ['events', 'visitors'], dimensions: ['referrer_host'], period: D3 },
  { metrics: ['events', 'visitors'], dimensions: ['country'], period: D1 },
  {
    metrics: ['events', 'visitors'],
    filters: { route: ['/settings/roles'] },
    period: ALL,
    granularity: 'day',
  },
  {
    metrics: ['events'],
    dimensions: ['module'],
    filters: { device: ['desktop'] },
    period: D3,
    granularity: 'hour',
  },
  { metrics: ['visitors', 'events'], period: D1 },
  {
    metrics: ['events', 'visitor_days'],
    dimensions: ['name', 'device'],
    period: { from: '2026-12-01', to: '2026-12-02' },
  },
  {
    metrics: ['events', 'visitors'],
    dimensions: ['module', 'device'],
    filters: { referrer_host: ['news.example'] },
    period: D2,
  },
  { metrics: ['events'], dimensions: ['route'], filters: { module: ['/settings'] }, period: D1 },
  { metrics: ['events'], dimensions: ['module'], filters: { module: ['/settings'] }, period: D1 },
  { metrics: ['clicks'], period: D1 },
  { metrics: ['events'], dimensions: ['name', 'device', 'kind'], period: D1 },
  { metrics: ['events'], period: { from: '2026-12-03', to: '2026-12-01' } },
  { metrics: ['visitors'], period: ALL },
  { metrics: ['visitors'], period: D1, granularity: 'hour' },
  { metrics: ['events'], dimensions: ['prop.secret'], period: D1 },
  { metrics: ['events'], period: D1, granularity: null },
  { metrics: ['events'], dimensions: ['route'], filters: { kind: ['view'] }, period: D1 },
  { metrics: ['events'], period: { from: '2026-02-29', to: '2026-03-01' } },
];

const CASES = [
  { label: 'product', profile: 'product', depth: 1, country: true },
  { label: 'product, k 2, modules 2', profile: 'product', depth: 2, k: 2, country: false },
  { label: 'public-site', profile: 'public-site', depth: 1, country: false },
  { label: 'workforce', profile: 'workforce', depth: 1, country: false },
];

const PROPS = { 'report.exported': ['format', 'n'] };
const RUN = '2026-12-04T00:10:00Z';
const ASKED = '2026-12-04T09:00:00Z';

it.skipIf(!process.env.ZW_QUERY_FIXTURE)('writes the fixture', async () => {
  const evs = events();
  const out: unknown[] = [];
  let accessQuestions: string[] | undefined;
  for (const c of CASES) {
    const db = new DatabaseSync(':memory:');
    let clock = T(evs[0]?.at ?? '');
    const zw = createZaehlwerk({
      profile: c.profile,
      database: db,
      app: 'steward',
      jobs: 'manual',
      props: PROPS,
      modules: { depth: c.depth },
      ...(c.k === undefined ? {} : { k: c.k }),
      eventsWithoutPerson: ['webhook.received'],
      identify:
        c.profile === 'public-site'
          ? undefined
          : (r) => (r as { user?: string }).user,
      country: c.country
        ? (ip: string) => (ip === '203.0.113.9' ? 'AT' : 'DE')
        : undefined,
      now: () => clock,
      onWarning: () => undefined,
    } as never);
    for (const e of evs) {
      clock = T(e.at);
      const request = { user: e.user };
      const headers: Record<string, string> = {
        'user-agent': e.mobile ? UA_MOBILE : UA_DESKTOP,
        ...(e.referrer === undefined ? {} : { referer: e.referrer }),
      };
      if (e.route !== undefined) {
        await zw.record({
          method: 'GET',
          route: e.route,
          status: 200,
          contentType: 'text/html',
          headers,
          remoteAddress: e.ip ?? '198.51.100.7',
          request,
          at: clock,
        });
      } else {
        await zw.track(e.name ?? '', e.props as never, {
          request: { headers, remoteAddress: e.ip ?? '198.51.100.7', request },
        });
      }
    }
    clock = T(RUN);
    await zw.runJobs(clock);
    clock = T(ASKED);
    const answers: unknown[] = [];
    for (const q of QUESTIONS)
      answers.push(await zw.ask('admin@invented.example', q as never));
    const log = db
      .prepare('SELECT at, actor, action, question, outcome FROM zw_access_log ORDER BY id')
      .all() as { question: string; outcome: string; at: number }[];
    // public-site keeps no access log.
    expect(log.every((r) => r.at === T(ASKED))).toBe(true);
    if (log.length > 0) {
      accessQuestions ??= log.map((r) => r.question);
      expect(log.map((r) => r.question)).toEqual(accessQuestions);
    }
    await zw.close();
    // The fixture must exercise the tie-break and hide (see events()).
    const ties = (answers[0] as { rows: { route: string }[] }).rows
      .map((r) => r.route)
      .filter((r) => r.startsWith('/ties/'));
    if (c.profile === 'workforce') expect(ties).toEqual(['/ties/😀']);
    if (c.label === 'product')
      expect(
        (answers[0] as { suppressed: { cell: { route: string } }[] }).suppressed
          .map((s) => s.cell.route)
          .filter((r) => r.startsWith('/ties/')),
      ).toEqual(['/ties/x', '/ties/～']);
    out.push({ ...c, answers, outcomes: log.map((r) => r.outcome) });
  }
  writeFileSync(
    process.env.ZW_QUERY_FIXTURE ?? '',
    JSON.stringify({
      props: PROPS,
      run: RUN,
      asked: ASKED,
      events: evs,
      questions: QUESTIONS,
      access_questions: accessQuestions,
      cases: out,
    }) + '\n',
  );
});

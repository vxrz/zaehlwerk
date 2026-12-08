// Writes `ts_jobs.json`: the rows the TypeScript SDK's jobs produce for the
// events below. It is skipped unless `ZW_JOBS_FIXTURE` is set, and is not part
// of the TypeScript workspace: `python/tests/fixtures/regen-ts-jobs.sh` copies
// it into the package, runs it and removes the copy. (`python/tests/test_jobs_parity.py` replays the same events through the
// Python SDK and compares the tables step by step).
import { createHash } from 'node:crypto';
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

const EVENTS: Ev[] = [
  { at: '2026-12-01T09:05:00Z', route: '/processes/:id', user: 'u1' },
  { at: '2026-12-01T09:10:00Z', route: '/processes/:id', user: 'u2' },
  { at: '2026-12-01T09:12:00Z', route: '/processes/:id', user: 'u1' },
  {
    at: '2026-12-01T09:40:00Z',
    route: '/audit/logs/:id',
    user: 'u3',
    referrer: 'https://news.example/path?x=1',
    ip: '203.0.113.9',
  },
  { at: '2026-12-01T10:20:00Z', route: '/', user: 'u2', mobile: true },
  {
    at: '2026-12-01T10:30:00Z',
    name: 'report.exported',
    props: { format: 'pdf', n: 3, ok: true, big: 'x', ignored: 1 },
    user: 'u1',
  },
  {
    at: '2026-12-01T10:31:00Z',
    name: 'report.exported',
    props: { format: 'csv', n: 3, ok: false, '7': 'seven' },
    user: 'u2',
  },
  { at: '2026-12-01T10:32:00Z', name: 'report.exported', user: 'u3' },
  { at: '2026-12-01T11:50:00Z', name: 'webhook.received' },
  { at: '2026-12-01T23:59:00Z', route: '/settings/users', user: 'u3' },
  { at: '2026-12-02T00:10:00Z', route: '/processes/:id', user: 'u1' },
  { at: '2026-12-02T08:00:00Z', route: '/audit/logs/:id', user: 'u1' },
  {
    at: '2026-12-02T08:01:00Z',
    name: 'report.exported',
    props: { format: 'pdf', n: 1.5 },
    user: 'u2',
    mobile: true,
  },
  { at: '2026-12-02T08:02:00Z', name: 'webhook.received' },
  { at: '2026-12-04T12:00:00Z', route: '/processes/:id', user: 'u5' },
];

// The time of each run, and what the tables hold after it.
const RUNS = [
  '2026-12-01T11:04:00Z',
  '2026-12-01T12:06:00Z',
  '2026-12-02T00:04:00Z',
  '2026-12-02T00:05:00Z',
  '2026-12-04T09:00:00Z',
  '2026-12-05T00:06:00Z',
  '2028-01-10T00:00:00Z',
  '2029-01-20T00:00:00Z',
];

const CASES = [
  { label: 'product', profile: 'product', depth: 1, country: true },
  { label: 'product, modules 2', profile: 'product', depth: 2, country: false },
  { label: 'public-site', profile: 'public-site', depth: 1, country: false },
  { label: 'workforce', profile: 'workforce', depth: 1, country: false },
];

const PROPS = { 'report.exported': ['format', 'n', '7'] };

// `rollup_day` has hundreds of rows per day (every grouping of up to four
// dimensions), so the fixture would be large. Only the `workforce` case keeps
// rows in full; every other case keeps, per table and run, the row count and
// the SHA-256 of the rows as compact JSON (arrays in the column order below).
// `rollup_day` of the `workforce` case is full only after the first day close.
const FULL_CASE = 'workforce';
const FULL_DAY_ROWS = [3];

/** The rows as arrays, in the order of `cols`. */
function rows(db: DatabaseSync, table: string, cols: string): unknown[][] {
  const order = cols.split(',').map((_, i) => String(i + 1));
  return (
    db
      .prepare(`SELECT ${cols} FROM zw_${table} ORDER BY ${order.join(', ')}`)
      .all() as Record<string, unknown>[]
  ).map((r) => Object.values(r));
}

function digest(rs: unknown[][]) {
  return {
    count: rs.length,
    sha256: createHash('sha256').update(JSON.stringify(rs)).digest('hex'),
  };
}

it.skipIf(!process.env.ZW_JOBS_FIXTURE)('writes the fixture', async () => {
  const out: unknown[] = [];
  for (const c of CASES) {
    const db = new DatabaseSync(':memory:');
    let clock = T(EVENTS[0]?.at ?? '');
    const zw = createZaehlwerk({
      profile: c.profile,
      database: db,
      app: 'steward',
      jobs: 'manual',
      props: PROPS,
      modules: { depth: c.depth },
      eventsWithoutPerson: ['webhook.received'],
      identify:
        c.profile === 'public-site'
          ? undefined
          : (r) => (r as { user?: string }).user,
      country: c.country ? () => 'DE' : undefined,
      now: () => clock,
      onWarning: () => undefined,
    } as never);
    const steps: unknown[] = [];
    // Each run happens before the events after it, in time order.
    const timeline = [
      ...EVENTS.map((e) => ({ t: T(e.at), e })),
      ...RUNS.map((r) => ({ t: T(r), run: r })),
    ].sort((a, b) => a.t - b.t || ('run' in a ? 1 : 0) - ('run' in b ? 1 : 0));
    for (const item of timeline) {
      clock = item.t;
      if ('run' in item) {
        await zw.runJobs(item.t);
        const full = c.label === FULL_CASE;
        const keep = (rs: unknown[][], all = full) => (all ? rs : digest(rs));
        steps.push({
          run: item.run,
          rollup_hour: keep(
            rows(
              db,
              'rollup_hour',
              'bucket, app, kind, name, props, referrer_host, country, device, events',
            ),
          ),
          rollup_day: keep(
            rows(
              db,
              'rollup_day',
              'day, app, grouping, kind, name, props, referrer_host, country, device, events, visitors',
            ),
            full && FULL_DAY_ROWS.includes(steps.length),
          ),
          events: keep(
            rows(db, 'events', 'ts, kind, name, visitor IS NOT NULL AS hashed'),
          ),
          salt: keep(rows(db, 'salt', 'day')),
        });
        continue;
      }
      const e = item.e;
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
          at: item.t,
        });
      } else {
        await zw.track(e.name ?? '', e.props as never, {
          request: {
            headers,
            remoteAddress: e.ip ?? '198.51.100.7',
            request,
          },
        });
      }
    }
    await zw.close();
    out.push({ label: c.label, ...c, props: PROPS, steps });
  }
  expect(out.length).toBe(CASES.length);
  const path = process.env.ZW_JOBS_FIXTURE ?? '';
  writeFileSync(
    path,
    JSON.stringify({
      columns: {
        rollup_hour:
          'bucket, app, kind, name, props, referrer_host, country, device, events',
        rollup_day:
          'day, app, grouping, kind, name, props, referrer_host, country, device, events, visitors',
        events: 'ts, kind, name, hashed',
      },
      events: EVENTS,
      runs: RUNS,
      cases: out,
    }) + '\n',
  );
});

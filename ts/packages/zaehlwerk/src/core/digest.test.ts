import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDigest } from '../digest/index.js';
import type { Digest } from '../digest/index.js';
import type { Answer, Question, Refusal } from '../query/types.js';
import type { ZwWarning } from '../jobs/index.js';
import type { RecordInput, ZaehlwerkConfig } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0';

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

/** Week 2026-W49: Monday 2026-11-30 to Sunday 2026-12-06. */
function make(extra: Partial<ZaehlwerkConfig> = {}) {
  const clock = { t: T('2026-12-01T09:00:00Z') };
  const db = new DatabaseSync(':memory:');
  const delivered: Digest[] = [];
  const warnings: ZwWarning[] = [];
  const zw = createZaehlwerk({
    profile: 'product',
    database: db,
    jobs: 'manual',
    k: 2,
    now: () => clock.t,
    onWarning: (w) => warnings.push(w),
    digest: {
      weekly: (d) => {
        delivered.push(d);
      },
    },
    ...extra,
  });
  open.push(zw);
  const rows = (sql: string) =>
    db.prepare(sql).all() as Record<string, unknown>[];
  return { zw, clock, delivered, warnings, rows, db };
}

const from = (u: number) => ({
  headers: { 'user-agent': UA },
  remoteAddress: `198.51.100.${String(u)}`,
});

const view = (u: number, route = '/processes/:id'): RecordInput => ({
  method: 'GET',
  route,
  status: 200,
  contentType: 'text/html',
  headers: { 'user-agent': UA },
  remoteAddress: `198.51.100.${String(u)}`,
});

/** Three people look at pages and use `common.thing`, one uses `rare.thing`. */
async function activity(
  zw: Zaehlwerk,
  clock: { t: number },
  day = '2026-12-02',
) {
  clock.t = T(`${day}T10:00:00Z`);
  for (let u = 1; u <= 3; u++) {
    await zw.record(view(u));
    await zw.track('common.thing', undefined, { request: from(u) });
  }
  await zw.record(view(4, '/rare/page'));
  await zw.track('rare.thing', undefined, { request: from(4) });
}

describe('weekly digest', () => {
  it('delivers a week once, after the day close of its Sunday', async () => {
    const { zw, clock, delivered } = make();
    await activity(zw, clock);
    // Sunday 2026-12-06 is not closed yet: day close has run through
    // Saturday. The first run after the setting hands out the latest closed
    // week, 2026-W48, and not 2026-W49.
    clock.t = T('2026-12-06T12:00:00Z');
    await zw.runJobs();
    expect(delivered.map((d) => d.week)).toEqual(['2026-W48']);
    // Two hours after midnight Sunday's day is closed; the digest follows.
    clock.t = T('2026-12-07T03:00:00Z');
    const report = await zw.runJobs();
    expect(delivered.map((d) => d.week)).toEqual(['2026-W48', '2026-W49']);
    expect(delivered[1]).toMatchObject({
      week: '2026-W49',
      from: '2026-11-30',
      to: '2026-12-06',
      locale: 'en',
    });
    expect(report.digest).toEqual({
      ran: true,
      report: { sunday: '2026-12-06', outcome: 'delivered' },
    });
    // Later runs the same week deliver nothing more.
    clock.t = T('2026-12-07T04:00:00Z');
    await zw.runJobs();
    clock.t = T('2026-12-09T04:00:00Z');
    const again = await zw.runJobs();
    expect(delivered).toHaveLength(2);
    expect(again.digest).toEqual({
      ran: true,
      report: { sunday: '2026-12-06', outcome: 'already_delivered' },
    });
    // The next week is delivered under its own number.
    clock.t = T('2026-12-14T03:00:00Z');
    await zw.runJobs();
    expect(delivered.map((d) => d.week)).toEqual([
      '2026-W48',
      '2026-W49',
      '2026-W50',
    ]);
  });

  it('is off without the setting', async () => {
    const b = make({ digest: undefined });
    await activity(b.zw, b.clock);
    b.clock.t = T('2026-12-07T03:00:00Z');
    expect(await b.zw.runJobs()).not.toHaveProperty('digest');
  });

  it('does not run the week before the day close of its Sunday, whatever the clock', async () => {
    const { zw, clock, delivered, rows } = make();
    await activity(zw, clock);
    // One minute before Monday: Sunday's day has not ended, so day close
    // stands at Saturday, and the week of 2026-12-06 must wait.
    clock.t = T('2026-12-06T23:59:00Z');
    await zw.runJobs();
    expect(delivered.map((d) => d.week)).toEqual(['2026-W48']);
    expect(
      rows("SELECT value FROM zw_meta WHERE name = 'job/day_close/last'"),
    ).toEqual([{ value: '2026-12-05' }]);
    expect(
      rows("SELECT value FROM zw_meta WHERE name = 'job/digest/last'"),
    ).toEqual([{ value: '2026-11-29' }]);
  });

  it('answers through ask: suppression is the same, never zero', async () => {
    const { zw, clock, delivered } = make();
    await activity(zw, clock);
    clock.t = T('2026-12-07T03:00:00Z');
    await zw.runJobs();
    const d = delivered.find((x) => x.week === '2026-W49') as Digest;
    const period = { from: '2026-11-30', to: '2026-12-06' };
    const asked = await zw.ask('test', {
      metrics: ['events'],
      dimensions: ['name'],
      filters: { kind: ['event'] },
      period,
    });
    if ('error' in asked) throw new Error(asked.detail);
    // The question hides one name below k, and a second one with it.
    expect(asked.suppressed.length).toBeGreaterThan(0);
    const names = d.figures.event_names;
    if (names === 'refused') throw new Error('refused');
    for (const s of asked.suppressed) {
      const row = names.find((r) => r.name === s.cell.name);
      expect(row?.figure).toEqual({ state: 'suppressed', reason: s.reason });
    }
    for (const r of asked.rows) {
      const row = names.find((n) => n.name === r.name);
      expect(row?.figure).toEqual(
        typeof r.events === 'number'
          ? { state: 'value', value: r.events }
          : expect.objectContaining({ state: 'suppressed' }),
      );
    }
    expect(d.text).toContain('< 2');
    expect(d.html).toContain('&lt; 2');
    // No suppressed cell is rendered as a zero.
    for (const row of names)
      if (row.figure.state === 'suppressed')
        expect(d.text).not.toMatch(new RegExp(`${row.name}: 0\\b`));
    const total = await zw.ask('test', {
      metrics: ['events'],
      filters: { kind: ['view'] },
      period,
    });
    if ('error' in total) throw new Error(total.detail);
    expect(d.figures.views).toEqual({
      state: 'value',
      value: total.rows[0]?.events as number,
    });
  });

  it('leaves hidden rows out under internal-betrvg and says so, not 0', async () => {
    const { zw, clock, delivered } = make({
      profile: 'internal-betrvg',
      k: 5,
    });
    await activity(zw, clock);
    clock.t = T('2026-12-07T03:00:00Z');
    await zw.runJobs();
    const d = delivered.find((x) => x.week === '2026-W49') as Digest;
    // Fewer than five people: every total is hidden, no row is shown as 0.
    expect(d.figures.views).toEqual({ state: 'hidden' });
    expect(d.figures.events).toEqual({ state: 'hidden' });
    expect(d.figures.visitor_days).toEqual({ state: 'hidden' });
    expect(d.figures.pages).toEqual([]);
    expect(d.text).toContain('Views: hidden');
    expect(d.text).not.toMatch(/: 0$/m);
  });

  it('writes plain text and escaped HTML, in German too', async () => {
    const { zw, clock, delivered } = make({
      digest: {
        locale: 'de',
        weekly: (d) => {
          delivered.push(d);
        },
      },
    });
    clock.t = T('2026-12-02T10:00:00Z');
    const evil = '/<script>alert("x")</script>&\'';
    for (let u = 1; u <= 3; u++) await zw.record(view(u, evil));
    clock.t = T('2026-12-07T03:00:00Z');
    await zw.runJobs();
    const d = delivered.find((x) => x.week === '2026-W49') as Digest;
    expect(d.locale).toBe('de');
    expect(d.subject).toBe('Statistik, Woche 2026-W49');
    expect(d.text).toContain('Aufrufe: 3');
    expect(d.text).toContain('Besuchstage: 3');
    expect(d.text).toContain(`  ${evil}: 3`);
    expect(d.html).not.toContain('<script>');
    expect(d.html).toContain(
      '/&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;',
    );
    expect(d.html).toContain('<h1>Statistik für die Woche 2026-W49</h1>');
  });

  it('records every question of the digest in the access log as the actor digest', async () => {
    const { zw, clock, rows } = make({ accessLog: true });
    await activity(zw, clock);
    expect(rows('SELECT actor FROM zw_access_log')).toEqual([]);
    clock.t = T('2026-12-07T03:00:00Z');
    await zw.runJobs();
    const log = rows(
      'SELECT actor, action, outcome, question FROM zw_access_log ORDER BY id',
    );
    expect(log).toHaveLength(5);
    expect(new Set(log.map((r) => r.actor))).toEqual(new Set(['digest']));
    expect(log.every((r) => r.action === 'stats')).toBe(true);
    expect(log.every((r) => r.outcome === 'answered')).toBe(true);
    expect(
      log.map((r) => JSON.parse(r.question as string) as { period: unknown }),
    ).toSatisfy((qs: { period: unknown }[]) =>
      qs.every(
        (q) =>
          JSON.stringify(q.period) ===
          JSON.stringify({ from: '2026-11-30', to: '2026-12-06' }),
      ),
    );
    // Delivered once: a second run adds nothing.
    await zw.runJobs();
    expect(rows('SELECT actor FROM zw_access_log')).toHaveLength(5);
  });

  it('warns once when weekly throws and does not retry the week', async () => {
    let calls = 0;
    const { zw, clock, warnings, rows } = make({
      digest: {
        weekly: () => {
          calls++;
          throw new Error('mail is down');
        },
      },
    });
    await activity(zw, clock);
    clock.t = T('2026-12-07T03:00:00Z');
    const report = await zw.runJobs();
    expect(report.digest).toEqual({
      ran: true,
      report: { sunday: '2026-12-06', outcome: 'failed' },
    });
    expect(warnings).toEqual([
      expect.objectContaining({
        code: 'digest_failed',
        message: expect.stringContaining('2026-W49') as unknown,
        error: expect.any(Error) as unknown,
      }),
    ]);
    expect(
      rows("SELECT value FROM zw_meta WHERE name = 'job/digest/last'"),
    ).toEqual([{ value: '2026-12-06' }]);
    clock.t = T('2026-12-07T04:00:00Z');
    await zw.runJobs();
    expect(calls).toBe(1);
    expect(warnings).toHaveLength(1);
  });

  it('handles an asynchronous weekly that rejects the same way', async () => {
    const { zw, clock, warnings } = make({
      digest: { weekly: () => Promise.reject(new Error('rejected')) },
    });
    await activity(zw, clock);
    clock.t = T('2026-12-07T03:00:00Z');
    await zw.runJobs();
    expect(warnings.map((w) => w.code)).toEqual(['digest_failed']);
  });

  it('delivers only the latest week after a long stop', async () => {
    const { zw, clock, delivered } = make();
    await activity(zw, clock);
    clock.t = T('2026-12-23T03:00:00Z');
    await zw.runJobs();
    expect(delivered.map((d) => d.week)).toEqual(['2026-W51']);
  });

  it('retries the week at the next run when a question fails while building', async () => {
    let failures = 1;
    const { zw, clock, delivered, warnings, rows } = make({
      onAccess: () => {
        if (failures-- > 0) throw new Error('audit chain is down');
      },
    });
    await activity(zw, clock);
    clock.t = T('2026-12-07T03:00:00Z');
    const first = await zw.runJobs();
    expect(first.digest).toEqual({
      ran: true,
      report: { sunday: '2026-12-06', outcome: 'build_failed' },
    });
    expect(delivered).toEqual([]);
    expect(warnings.map((w) => w.code)).toEqual(['digest_failed']);
    expect(
      rows("SELECT value FROM zw_meta WHERE name = 'job/digest/last'"),
    ).toEqual([]);
    clock.t = T('2026-12-07T04:00:00Z');
    await zw.runJobs();
    expect(delivered.map((d) => d.week)).toEqual(['2026-W49']);
    await zw.runJobs();
    expect(delivered).toHaveLength(1);
  });

  it('shows values for a workforce tool once five people stand behind them', async () => {
    const { zw, clock, delivered } = make({
      profile: 'internal-betrvg',
      k: 5,
    });
    clock.t = T('2026-12-02T10:00:00Z');
    for (let u = 1; u <= 5; u++) {
      await zw.record(view(u));
      await zw.record(view(u, '/other'));
    }
    // Two routes below k: one alone would hide a second one with it.
    await zw.record(view(6, '/rare/page'));
    await zw.record(view(7, '/rare/other'));
    clock.t = T('2026-12-07T03:00:00Z');
    await zw.runJobs();
    const d = delivered.find((x) => x.week === '2026-W49') as Digest;
    expect(d.k).toBe(5);
    expect(d.figures.pages).toEqual([
      { name: '/other', figure: { state: 'value', value: 5 } },
      { name: '/processes/:id', figure: { state: 'value', value: 5 } },
    ]);
    // The route with one person is left out, not shown as 0.
    expect(d.text).not.toContain('/rare/page');
    expect(d.text).toContain('fewer than 5 people');
  });

  it('renders a refused list as not available', async () => {
    const answer: Answer = {
      profile: 'product',
      suppressed_rows: 'show',
      k: 5,
      rows: [{ events: 7 }],
      suppressed: [],
      partial: [],
    };
    const ask = (_actor: string, q: Question): Promise<Answer | Refusal> =>
      Promise.resolve(
        q.dimensions?.includes('route')
          ? { error: 'not_allowed_by_profile', detail: 'no routes' }
          : answer,
      );
    const d = await buildDigest(
      ask,
      { week: '2026-W49', from: '2026-11-30', to: '2026-12-06' },
      'en',
    );
    expect(d.figures.pages).toBe('refused');
    expect(d.figures.views).toEqual({ state: 'value', value: 7 });
    expect(d.text).toContain('Top pages:\n  not available');
    expect(d.html).toContain('<h2>Top pages</h2>\n<p>not available</p>');
  });
});

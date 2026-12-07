import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import type { RequestContext } from './config.js';
import { hasGpc } from './request.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const ORIGIN = 'https://app.example';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0';
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

const gpc = (value: string, name = 'Sec-GPC'): RequestContext => ({
  headers: { 'user-agent': UA, [name]: value },
  remoteAddress: '198.51.100.7',
  request: {},
});
const plain: RequestContext = {
  headers: { 'user-agent': UA },
  remoteAddress: '198.51.100.8',
  request: {},
};

function make(extra: Record<string, unknown> = {}) {
  const db = new DatabaseSync(':memory:');
  const zw = createZaehlwerk({
    profile: 'product',
    database: db,
    jobs: 'manual',
    events: ['report.exported'],
    eventsWithoutPerson: ['monitor.check_ran'],
    collector: true,
    authorize: () => true,
    ...extra,
  });
  open.push(zw);
  const events = () =>
    db.prepare('SELECT kind, name, visitor FROM zw_events').all() as {
      kind: string;
      name: string;
      visitor: string | null;
    }[];
  return { zw, db, events };
}

const view = (ctx: RequestContext) => ({
  method: 'GET',
  route: '/processes/:id',
  status: 200,
  contentType: 'text/html',
  ...ctx,
});

function beacon(headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/zw/collect`, {
    method: 'POST',
    body: JSON.stringify({ route: '/processes/:id' }),
    headers: {
      'content-type': 'text/plain;charset=UTF-8',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'user-agent': UA,
      ...headers,
    },
  });
}

describe('hasGpc', () => {
  it.each([
    [{ 'Sec-GPC': '1' }, true],
    [{ 'sec-gpc': '1' }, true],
    [{ 'SEC-GPC': ' 1 ' }, true],
    [{ 'sec-gpc': '0' }, false],
    [{ 'sec-gpc': '' }, false],
    [{ 'sec-gpc': 'true' }, false],
    [{ 'sec-gpc': '1, 1' }, false],
    [{ dnt: '1' }, false],
    [{}, false],
  ])('%j -> %s', (headers, expected) => {
    expect(hasGpc(headers)).toBe(expected);
  });

  it('reads a Headers object', () => {
    expect(hasGpc(new Headers({ 'Sec-GPC': '1' }))).toBe(true);
    expect(hasGpc(new Headers())).toBe(false);
    expect(hasGpc(undefined)).toBe(false);
  });
});

describe('gpc: skip', () => {
  it('records no server view for Sec-GPC: 1, and one without it', async () => {
    const { zw, events } = make({ gpc: 'skip' });
    expect(await zw.record(view(gpc('1')))).toEqual({
      recorded: false,
      reason: 'gpc',
    });
    expect(await zw.record(view(gpc(' 1 ', 'sec-gpc')))).toEqual({
      recorded: false,
      reason: 'gpc',
    });
    expect(events()).toEqual([]);
    expect(await zw.record(view(gpc('0')))).toEqual({ recorded: true });
    expect(await zw.record(view(plain))).toEqual({ recorded: true });
    expect(events().map((e) => e.name)).toEqual([
      '/processes/:id',
      '/processes/:id',
    ]);
  });

  it('does not call identify for a request it skips', async () => {
    const identify = vi.fn(() => 'u-1');
    const { zw, events } = make({ gpc: 'skip', identify });
    await zw.record(view(gpc('1')));
    await zw.track('report.exported', {}, { request: gpc('1') });
    expect(identify).not.toHaveBeenCalled();
    expect(events()).toEqual([]);
  });

  it('records no track() event inside withRequest or with { request }', async () => {
    const { zw, events } = make({ gpc: 'skip' });
    await zw.withRequest(gpc('1'), () => zw.track('report.exported'));
    await zw.track('report.exported', {}, { request: gpc('1') });
    expect(events()).toEqual([]);
    await zw.withRequest(plain, () => zw.track('report.exported'));
    await zw.track('report.exported', {}, { request: plain });
    expect(events()).toHaveLength(2);
  });

  it('is not affected: track() without a request, and events without a person', async () => {
    const { zw, events } = make({ gpc: 'skip' });
    await zw.track('report.exported');
    await zw.track('monitor.check_ran', {}, { request: gpc('1') });
    await zw.withRequest(gpc('1'), () => zw.track('monitor.check_ran'));
    expect(events().map((e) => [e.name, e.visitor])).toEqual([
      ['report.exported', null],
      ['monitor.check_ran', null],
      ['monitor.check_ran', null],
    ]);
  });

  it('answers a beacon with Sec-GPC: 1 with 204 and stores and counts nothing', async () => {
    const { zw, events } = make({ gpc: 'skip' });
    const res = await zw.handler(beacon({ 'sec-gpc': '1' }), {
      remoteAddress: '198.51.100.7',
    });
    expect(res.status).toBe(204);
    expect(events()).toEqual([]);
    // Not even a malformed body is read or counted for such a beacon.
    const bad = new Request(`${ORIGIN}/zw/collect`, {
      method: 'POST',
      body: 'not json',
      headers: {
        'content-type': 'text/plain',
        origin: ORIGIN,
        'sec-gpc': '1',
      },
    });
    expect((await zw.handler(bad)).status).toBe(204);
    expect(events()).toEqual([]);
    const meta = (await (
      await zw.handler(new Request(`${ORIGIN}/zw/api/v1/meta`), {
        actor: 'a',
      })
    ).json()) as { collector_rejected: number };
    expect(meta.collector_rejected).toBe(0);
  });

  it('does not call rateLimitKey for a beacon it skips', async () => {
    const rateLimitKey = vi.fn(() => 'k');
    const { zw } = make({ gpc: 'skip', collector: { rateLimitKey } });
    await zw.handler(beacon({ 'sec-gpc': '1' }), {
      remoteAddress: '198.51.100.7',
    });
    expect(rateLimitKey).not.toHaveBeenCalled();
  });

  it('records a beacon without the header or with another value', async () => {
    const { zw, events } = make({ gpc: 'skip' });
    for (const h of [{}, { 'sec-gpc': '0' }] as Record<string, string>[])
      expect(
        (await zw.handler(beacon(h), { remoteAddress: '198.51.100.8' })).status,
      ).toBe(204);
    expect(events()).toHaveLength(2);
  });
});

describe('gpc: ignore (default)', () => {
  it.each([{}, { gpc: 'ignore' }])(
    'records every path whatever the header (%j)',
    async (extra) => {
      const { zw, events } = make(extra);
      expect(await zw.record(view(gpc('1')))).toEqual({ recorded: true });
      await zw.track('report.exported', {}, { request: gpc('1') });
      await zw.handler(beacon({ 'sec-gpc': '1' }), {
        remoteAddress: '198.51.100.7',
      });
      expect(events()).toHaveLength(3);
    },
  );
});

describe('gpc in the compliance description', () => {
  const base = { profile: 'product' } as const;

  it('names skip, and nothing for ignore or no setting', () => {
    expect(
      describeConfiguration({ ...base, gpc: 'skip' }).page_views,
    ).toHaveProperty('gpc', 'skip');
    for (const c of [base, { ...base, gpc: 'ignore' as const }])
      expect(describeConfiguration(c).page_views).not.toHaveProperty('gpc');
  });

  it('changes the fingerprint only for skip', () => {
    expect(describeConfiguration(base).fingerprint).toBe(
      describeConfiguration({ ...base, gpc: 'ignore' }).fingerprint,
    );
    expect(describeConfiguration(base).fingerprint).not.toBe(
      describeConfiguration({ ...base, gpc: 'skip' }).fingerprint,
    );
  });
});

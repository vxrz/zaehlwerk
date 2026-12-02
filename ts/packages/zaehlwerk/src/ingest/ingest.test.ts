import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadProfiles, PROFILE_IDS, type ProfileId } from '../profiles.js';
import { classifyDevice } from './device.js';
import { ingest, memorySaltSource } from './index.js';
import type {
  IngestContext,
  SaltSource,
  TrackInput,
  ViewInput,
} from './index.js';

const profiles = loadProfiles();
const DAY = 86_400_000;
const HOUR = 3_600_000;
// 2026-12-01T09:15:42.123Z
const AT = Date.UTC(2026, 11, 1, 9, 15, 42, 123);
const UA = 'Mozilla/5.0 (X11; Linux x86_64) ZwTest/1.0';

function fixedSalt(byte: number): SaltSource {
  return { saltFor: () => new Uint8Array(32).fill(byte) };
}

function ctx(id: ProfileId, extra: Partial<IngestContext> = {}): IngestContext {
  return {
    profile: profiles[id],
    app: 'steward',
    props: { 'process.run_started': ['trigger', 'count', 'dry'] },
    salts: fixedSalt(1),
    ...extra,
  };
}

function view(extra: Partial<ViewInput> = {}): ViewInput {
  return { kind: 'view', route: '/processes/:id', at: AT, ...extra };
}

function track(extra: Partial<TrackInput> = {}): TrackInput {
  return { kind: 'event', name: 'process.run_started', at: AT, ...extra };
}

function expectedHash(salt: Uint8Array, app: string, identity: string): string {
  const bytes = Buffer.concat([
    Buffer.from(salt),
    Buffer.from(app, 'utf8'),
    Buffer.from([0]),
    Buffer.from(identity, 'utf8'),
  ]);
  return createHash('sha256')
    .update(bytes)
    .digest()
    .subarray(0, 16)
    .toString('hex');
}

describe.each(PROFILE_IDS)('ingest under %s', (id) => {
  const p = profiles[id];

  it('truncates ts to the profile resolution', async () => {
    const row = await ingest(view(), ctx(id));
    const unit = p.time_resolution === 'hour' ? HOUR : DAY;
    expect(row?.ts).toBe(Math.floor(AT / unit) * unit);
    expect(row?.ts).toBe(
      p.time_resolution === 'hour'
        ? Date.UTC(2026, 11, 1, 9)
        : Date.UTC(2026, 11, 1),
    );
  });

  it('chooses identity per profile', async () => {
    const salt = new Uint8Array(32).fill(1);
    const withBoth = await ingest(
      view({ userId: 'u-1', ip: '198.51.100.9', userAgent: UA }),
      ctx(id),
    );
    const uaHash = expectedHash(salt, 'steward', `a:198.51.100.9\u0000${UA}`);
    const userHash = expectedHash(salt, 'steward', 'u:u-1');
    expect(withBoth?.visitor).toBe(
      p.visitor.identity[0] === 'user_id' ? userHash : uaHash,
    );

    const ipOnly = await ingest(
      view({ ip: '198.51.100.9', userAgent: UA }),
      ctx(id),
    );
    expect(ipOnly?.visitor).toBe(uaHash);

    const none = await ingest(view({ userAgent: UA }), ctx(id));
    expect(none?.visitor).toBeNull();

    const userOnly = await ingest(view({ userId: 'u-1' }), ctx(id));
    expect(userOnly?.visitor).toBe(
      p.visitor.identity.includes('user_id') ? userHash : null,
    );
  });

  it('keeps or drops the referrer host', async () => {
    const row = await ingest(
      view({ referrer: 'https://Wiki.Example.ORG:8443/a/b?q=1' }),
      ctx(id),
    );
    expect(row?.referrer_host).toBe(
      p.referrer_host ? 'wiki.example.org' : null,
    );
    expect(
      (await ingest(view({ referrer: 'not a url' }), ctx(id)))?.referrer_host,
    ).toBeNull();
  });

  it('calls the country lookup only when allowed and enabled', async () => {
    const lookup = vi.fn(() => 'de');
    const enabled = await ingest(
      view({ ip: '198.51.100.9' }),
      ctx(id, { country: { enabled: true, lookup } }),
    );
    expect(enabled?.country).toBe(p.country.allowed ? 'DE' : null);
    expect(lookup).toHaveBeenCalledTimes(p.country.allowed ? 1 : 0);

    lookup.mockClear();
    await ingest(
      view({ ip: '198.51.100.9' }),
      ctx(id, { country: { enabled: false, lookup } }),
    );
    await ingest(view(), ctx(id, { country: { enabled: true, lookup } }));
    await ingest(view({ ip: '198.51.100.9' }), ctx(id));
    expect(lookup).not.toHaveBeenCalled();
  });

  it('filters props by allow-list and value type', async () => {
    const row = await ingest(
      track({
        props: {
          trigger: 'manual',
          count: 3,
          dry: false,
          started_by: 'berta@example.com',
        },
      }),
      ctx(id),
    );
    expect(row).toMatchObject({
      kind: 'event',
      name: 'process.run_started',
      props: { trigger: 'manual', count: 3, dry: false },
    });

    const bad = await ingest(
      track({
        props: { trigger: 'x'.repeat(65), count: Infinity, dry: { a: 1 } },
      }),
      ctx(id),
    );
    expect(bad?.props).toBeNull();

    const edge = await ingest(
      track({ props: { trigger: 'x'.repeat(64) } }),
      ctx(id),
    );
    expect(edge?.props).toEqual({ trigger: 'x'.repeat(64) });

    const unknownName = await ingest(
      track({ name: 'other', props: { trigger: 'a' } }),
      ctx(id),
    );
    expect(unknownName?.props).toBeNull();
  });

  it('does not record unmatched routes, and views have no props', async () => {
    expect(
      await ingest(view({ route: null, status: 404 }), ctx(id)),
    ).toBeNull();
    expect((await ingest(view(), ctx(id)))?.props).toBeNull();
  });

  it('never leaks ip, user agent, user id, raw path or referrer', async () => {
    const secrets = [
      '203.0.113.77',
      'ZwPrivacyAgent/9.9-q7',
      'u-secret-user-42',
      '/processes/4711',
      'tab=runs-z9',
      '/wiki/private-page',
      'berta.priv@example.com',
    ];
    const rows = [
      await ingest(
        view({
          route: '/processes/:id',
          referrer: 'https://ref.z03-host.example/wiki/private-page?x=1',
          ip: '203.0.113.77',
          userAgent: 'ZwPrivacyAgent/9.9-q7',
          userId: 'u-secret-user-42',
        }),
        ctx(id, { country: { enabled: true, lookup: () => 'DE' } }),
      ),
      await ingest(
        track({
          props: { trigger: 'manual', started_by: 'berta.priv@example.com' },
          ip: '203.0.113.77',
          userAgent: 'ZwPrivacyAgent/9.9-q7',
          userId: 'u-secret-user-42',
        }),
        ctx(id),
      ),
    ];
    for (const row of rows) {
      const json = JSON.stringify(row);
      for (const s of secrets) expect(json).not.toContain(s);
      if (id === 'internal-betrvg') {
        expect(json).not.toContain('z03-host');
        expect(row?.referrer_host).toBeNull();
        expect(row?.country).toBeNull();
      }
    }
  });
});

describe('visitor hash', () => {
  it('matches the byte layout (user id)', async () => {
    const salt = new Uint8Array(32).fill(1);
    const row = await ingest(view({ userId: 'u-anna-3c1f' }), ctx('product'));
    const expected = expectedHash(salt, 'steward', 'u:u-anna-3c1f');
    expect(row?.visitor).toBe(expected);
    expect(row?.visitor).toMatch(/^[0-9a-f]{32}$/);
  });

  it('matches the byte layout (ip and user agent, empty UA allowed)', async () => {
    const salt = new Uint8Array(32).fill(1);
    const row = await ingest(
      view({ ip: '203.0.113.7', userAgent: UA }),
      ctx('public-site'),
    );
    expect(row?.visitor).toBe(
      expectedHash(salt, 'steward', `a:203.0.113.7\u0000${UA}`),
    );
    const noUa = await ingest(view({ ip: '203.0.113.7' }), ctx('public-site'));
    expect(noUa?.visitor).toBe(
      expectedHash(salt, 'steward', 'a:203.0.113.7\u0000'),
    );
  });

  it('is stable within a UTC day and differs across days', async () => {
    const salts = memorySaltSource();
    const c = ctx('product', { salts });
    const a = await ingest(view({ userId: 'u-1', at: AT }), c);
    const b = await ingest(view({ userId: 'u-1', at: AT + 3 * HOUR }), c);
    const next = await ingest(view({ userId: 'u-1', at: AT + DAY }), c);
    expect(a?.visitor).toBe(b?.visitor);
    expect(a?.visitor).not.toBe(next?.visitor);
  });

  it('uses the salt of the UTC day of the event', async () => {
    const days: string[] = [];
    const salts: SaltSource = {
      saltFor: (day) => {
        days.push(day);
        return new Uint8Array(32);
      },
    };
    await ingest(
      view({ userId: 'u', at: Date.UTC(2026, 11, 1, 23, 59, 59) }),
      ctx('product', { salts }),
    );
    await ingest(
      view({ userId: 'u', at: Date.UTC(2026, 11, 2, 0, 0, 0) }),
      ctx('product', { salts }),
    );
    expect(days).toEqual(['2026-12-01', '2026-12-02']);
  });

  it('memorySaltSource gives 32 random bytes per day, stable per day', async () => {
    const s = memorySaltSource();
    const a = await s.saltFor('2026-12-01');
    expect(a).toHaveLength(32);
    expect(await s.saltFor('2026-12-01')).toEqual(a);
    expect(await s.saltFor('2026-12-02')).not.toEqual(a);
  });
});

describe('classifyDevice', () => {
  it.each([
    [undefined, 'desktop'],
    ['', 'desktop'],
    ['Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0', 'desktop'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120', 'desktop'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605', 'desktop'],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148',
      'mobile',
    ],
    ['Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0)', 'mobile'],
    [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537',
      'mobile',
    ],
    ['Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1) Edge/15', 'mobile'],
    ['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Mobile/15E148', 'tablet'],
    [
      'Mozilla/5.0 (Linux; Android 13; SM-X700) Chrome/120 Safari/537',
      'tablet',
    ],
    ['Mozilla/5.0 (Linux; Android 9; KFMAWI) Silk/100 like Chrome', 'tablet'],
    ['Mozilla/5.0 (X11; U; Linux armv7l) Kindle/3.0', 'tablet'],
    ['Mozilla/5.0 (Tablet; rv:40.0) Gecko/40.0 Firefox/40.0', 'tablet'],
  ])('%s -> %s', (ua, expected) => {
    expect(classifyDevice(ua)).toBe(expected);
  });
});

describe('hardening', () => {
  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])(
    'event name %s has no inherited allow-list',
    async (name) => {
      const row = await ingest(
        track({ name, props: { trigger: 'a' } }),
        ctx('product'),
      );
      expect(row).toMatchObject({ name, props: null });
    },
  );

  it.each([NaN, Infinity, -Infinity, 1.5])('rejects at = %s', async (at) => {
    await expect(ingest(view({ at }), ctx('product'))).rejects.toThrow(
      TypeError,
    );
  });

  it('truncates exactly at hour and day boundaries', async () => {
    const h1 = await ingest(
      view({ at: Date.UTC(2026, 11, 1, 9, 59, 59, 999) }),
      ctx('product'),
    );
    const h2 = await ingest(
      view({ at: Date.UTC(2026, 11, 1, 10, 0, 0, 0) }),
      ctx('product'),
    );
    expect(h1?.ts).toBe(Date.UTC(2026, 11, 1, 9));
    expect(h2?.ts).toBe(Date.UTC(2026, 11, 1, 10));
    const d1 = await ingest(
      view({ at: Date.UTC(2026, 11, 1, 23, 59, 59, 999) }),
      ctx('internal-betrvg'),
    );
    const d2 = await ingest(
      view({ at: Date.UTC(2026, 11, 2, 0, 0, 0, 0) }),
      ctx('internal-betrvg'),
    );
    expect(d1?.ts).toBe(Date.UTC(2026, 11, 1));
    expect(d2?.ts).toBe(Date.UTC(2026, 11, 2));
  });

  it('uses the salt day at the exact boundary', async () => {
    const days: string[] = [];
    const salts: SaltSource = {
      saltFor: (day) => {
        days.push(day);
        return new Uint8Array(32);
      },
    };
    const c = ctx('product', { salts });
    await ingest(
      view({ userId: 'u', at: Date.UTC(2026, 11, 1, 23, 59, 59, 999) }),
      c,
    );
    await ingest(
      view({ userId: 'u', at: Date.UTC(2026, 11, 2, 0, 0, 0, 0) }),
      c,
    );
    expect(days).toEqual(['2026-12-01', '2026-12-02']);
  });

  it.each([new Uint8Array(0), new Uint8Array(16), new Uint8Array(33)])(
    'rejects a salt of %s bytes',
    async (salt) => {
      const c = ctx('product', { salts: { saltFor: () => salt } });
      await expect(ingest(view({ userId: 'u' }), c)).rejects.toThrow(
        /32 bytes/,
      );
    },
  );

  it('rejects bad route and name types from JavaScript callers', async () => {
    const badView = { kind: 'view', route: 5, at: AT } as unknown as ViewInput;
    await expect(ingest(badView, ctx('product'))).rejects.toThrow(TypeError);
    const badName = { kind: 'event', name: 7, at: AT } as unknown as TrackInput;
    await expect(ingest(badName, ctx('product'))).rejects.toThrow(TypeError);
    await expect(ingest(track({ name: '' }), ctx('product'))).rejects.toThrow(
      TypeError,
    );
  });

  it('treats an empty userId as absent', async () => {
    const salt = new Uint8Array(32).fill(1);
    const row = await ingest(
      view({ userId: '', ip: '198.51.100.9', userAgent: UA }),
      ctx('product'),
    );
    expect(row?.visitor).toBe(
      expectedHash(salt, 'steward', `a:198.51.100.9\u0000${UA}`),
    );
    const a = await ingest(
      view({ userId: '', ip: '198.51.100.1' }),
      ctx('product'),
    );
    const b = await ingest(
      view({ userId: '', ip: '198.51.100.2' }),
      ctx('product'),
    );
    expect(a?.visitor).not.toBe(b?.visitor);
    const none = await ingest(view({ userId: '', ip: '' }), ctx('product'));
    expect(none?.visitor).toBeNull();
  });

  it('treats a non-string userAgent as empty', async () => {
    const salt = new Uint8Array(32).fill(1);
    const input = view({
      ip: '198.51.100.9',
      userAgent: 5 as unknown as string,
    });
    const row = await ingest(input, ctx('public-site'));
    expect(row?.visitor).toBe(
      expectedHash(salt, 'steward', 'a:198.51.100.9\u0000'),
    );
  });

  it.each([
    ['de', 'DE'],
    ['DE', 'DE'],
    ['', null],
    ['DEU', null],
    ['1a', null],
    ['<script>', null],
    [null, null],
  ])('country lookup result %j -> %j', async (result, expected) => {
    const c = ctx('product', {
      country: { enabled: true, lookup: () => result },
    });
    expect((await ingest(view({ ip: '198.51.100.9' }), c))?.country).toBe(
      expected,
    );
  });

  it('keeps the visitor hash on the row under internal-betrvg', async () => {
    const row = await ingest(view({ userId: 'u-1' }), ctx('internal-betrvg'));
    expect(row?.visitor).toMatch(/^[0-9a-f]{32}$/);
  });
});

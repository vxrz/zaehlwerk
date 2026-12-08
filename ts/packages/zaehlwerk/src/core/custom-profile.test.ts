import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import { renderCompliance } from '../compliance/render.js';
import type { CustomProfile } from '../profiles.js';
import type { ZaehlwerkConfig } from './config.js';
import { ZaehlwerkConfigError } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

// internal-betrvg for a small team: k 3 instead of 5, rows below k shown.
const SMALL_TEAM: CustomProfile = {
  id: 'small-team',
  for: 'Tools used by a team of eight',
  extends: 'internal-betrvg',
  k: { default: 3, min: 3 },
  query: { suppressed_rows: 'show' },
};

function refused(config: Partial<ZaehlwerkConfig>): string | undefined {
  try {
    createZaehlwerk({
      profile: SMALL_TEAM,
      database: new DatabaseSync(':memory:'),
      ...config,
    });
  } catch (e) {
    if (e instanceof ZaehlwerkConfigError) return e.setting;
    throw e;
  }
  return undefined;
}

describe('a custom profile', () => {
  it('names the field that is wrong', () => {
    expect(
      refused({ profile: { ...SMALL_TEAM, k: { default: 2, min: 3 } } }),
    ).toBe('profile.k.default');
    expect(refused({ profile: { ...SMALL_TEAM, id: 'product' } })).toBe(
      'profile.id',
    );
    expect(refused({ profile: 'intranet' as never })).toBe('profile');
  });

  it('keeps the technical guarantees, naming the field', () => {
    expect(
      refused({
        profile: { ...SMALL_TEAM, per_person_views: true } as never,
      }),
    ).toBe('profile.per_person_views');
    expect(
      refused({ profile: { ...SMALL_TEAM, device_storage: 'local' } as never }),
    ).toBe('profile.device_storage');
  });

  it('applies its collector rule', () => {
    expect(refused({ collector: true })).toBe('collector');
    expect(
      refused({
        profile: { ...SMALL_TEAM, collector: { routes_required: false } },
        collector: true,
      }),
    ).toBeUndefined();
    expect(
      refused({ collector: { routes: ['/processes'], vitals: true } }),
    ).toBe('collector.vitals');
    expect(
      refused({
        profile: {
          ...SMALL_TEAM,
          collector: {
            routes_required: true,
            web_vitals: { allowed: true, min_k: 5 },
          },
        },
        collector: { routes: ['/processes'], vitals: true },
      }),
    ).toBeUndefined();
  });

  it('may raise the Web Vitals floor min_k, not lower it', () => {
    const vitals = (min_k: number) =>
      refused({
        profile: {
          ...SMALL_TEAM,
          collector: {
            routes_required: true,
            web_vitals: { allowed: true, min_k },
          },
        },
        collector: { routes: ['/processes'], vitals: true },
      });
    expect(vitals(8)).toBeUndefined();
    expect(vitals(3)).toBe('profile.collector.web_vitals.min_k');
  });

  it('is a floor that settings cannot go below', () => {
    expect(refused({ k: 2 })).toBe('k');
    expect(refused({ k: 4 })).toBeUndefined();
    expect(refused({ country: () => 'DE' })).toBe('country');
    expect(
      refused({
        profile: { ...SMALL_TEAM, visitor: { identity: ['ip_ua'] } },
        identify: () => 'u-1',
      }),
    ).toBe('identify');
    expect(
      refused({
        profile: { ...SMALL_TEAM, events_without_person: { allowed: false } },
        eventsWithoutPerson: ['monitor.check_ran'],
      }),
    ).toBe('eventsWithoutPerson');
  });

  it('answers with its own k and rules, and reports its id', async () => {
    const zw = createZaehlwerk({
      profile: SMALL_TEAM,
      database: new DatabaseSync(':memory:'),
      jobs: 'manual',
      authorize: () => true,
      now: () => T('2026-12-01T09:00:00Z'),
    });
    open.push(zw);
    const visits: [string, number][] = [
      ['/processes', 6],
      ['/monitors', 3],
      ['/audit', 2],
    ];
    for (const [route, users] of visits)
      for (let u = 1; u <= users; u++)
        await zw.record({
          method: 'GET',
          route,
          status: 200,
          contentType: 'text/html',
          headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0' },
          remoteAddress: `198.51.100.${String(u)}`,
        });
    await zw.runJobs(T('2026-12-02T00:10:00Z'));
    const a = await zw.ask('admin', {
      metrics: ['visitors'],
      dimensions: ['route'],
      period: { from: '2026-12-01', to: '2026-12-01' },
    });
    if ('error' in a) throw new Error(a.detail);
    expect(a.profile).toBe('small-team');
    expect(a.k).toBe(3);
    expect(a.suppressed_rows).toBe('show');
    // /audit is below 3; /monitors is hidden with it.
    expect(a.rows).toEqual([
      { route: '/audit', visitors: null },
      { route: '/monitors', visitors: null },
      { route: '/processes', visitors: 6 },
    ]);
    const res = await zw.handler(
      new Request('http://app.example/zw/api/v1/meta'),
    );
    const meta = (await res.json()) as { profile: string; k: number };
    expect(meta).toMatchObject({ profile: 'small-team', k: 3 });
  });

  it('is described as custom, with what it extends', () => {
    const d = describeConfiguration({ profile: SMALL_TEAM });
    expect(d.profile).toEqual({
      id: 'small-team',
      for: 'Tools used by a team of eight',
      custom: true,
      extends: 'internal-betrvg',
      weakening_refused: true,
    });
    expect(d.answers.k).toEqual({ value: 3, default: 3, min: 3 });
    expect(d.answers.rows_below_k).toBe('shown_without_numbers');
    expect(d.fingerprint).not.toBe(
      describeConfiguration({ profile: 'internal-betrvg' }).fingerprint,
    );
    const en = renderCompliance(d, { locale: 'en' });
    expect(en).toContain(
      'Profile `small-team` (Tools used by a team of eight). The operator defined this profile, based on `internal-betrvg`',
    );
    const de = renderCompliance(d, { locale: 'de' });
    expect(de).toContain(
      'Profil `small-team` (Tools used by a team of eight). Der Betreiber hat dieses Profil festgelegt, auf Grundlage von `internal-betrvg`',
    );
  });
});

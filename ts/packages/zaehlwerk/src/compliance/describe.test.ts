import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ZaehlwerkConfigError } from '../core/config.js';
import { VERSION } from '../version.js';
import { canonicalJson, describeConfiguration } from './describe.js';
import type { DescribableConfig } from './describe.js';

const dir = new URL('../../../../../spec/compliance/', import.meta.url);

interface Case {
  title: string;
  config: Record<string, unknown>;
  description: Record<string, unknown>;
}

/** A host function the description must never call. */
const neverCalled = () => {
  throw new Error('a host function was called');
};

/** Replaces the fixtures' "<function>" with a function. */
function live(v: unknown): unknown {
  if (v === '<function>') return neverCalled;
  if (Array.isArray(v)) return v.map(live);
  if (typeof v === 'object' && v !== null)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, live(x)]));
  return v;
}

const cases = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => ({
    file: f,
    ...(JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as Case),
  }));

/** The description without `software`, as the cases hold it. */
function withoutSoftware(config: unknown): string {
  return JSON.stringify({
    ...describeConfiguration(config as DescribableConfig),
    software: undefined,
  });
}

describe('describeConfiguration: the cases in spec/compliance', () => {
  it('has a case for every built-in profile, and one for a custom profile', () => {
    const built = cases
      .map((c) => c.config.profile)
      .filter((p): p is string => typeof p === 'string');
    expect([...new Set(built)].sort()).toEqual([
      'internal-betrvg',
      'product',
      'public-site',
    ]);
    expect(cases.some((c) => typeof c.config.profile === 'object')).toBe(true);
  });

  it.each(cases)('$file: $title', (c) => {
    expect(withoutSoftware(live(c.config))).toBe(JSON.stringify(c.description));
  });
});

describe('describeConfiguration', () => {
  const steward = cases.find((c) => c.file.startsWith('steward.'));
  if (steward === undefined) throw new Error('the Steward case is missing');

  it('gives the same bytes whatever the key order of the input', () => {
    const reversed = (v: unknown): unknown =>
      typeof v === 'object' && v !== null && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v)
              .reverse()
              .map(([k, x]) => [k, reversed(x)]),
          )
        : v;
    expect(withoutSoftware(reversed(live(steward.config)))).toBe(
      withoutSoftware(live(steward.config)),
    );
  });

  it('sorts lists that have no order, so the order of the input does not matter', () => {
    const config = live(steward.config) as DescribableConfig;
    const shuffled = {
      ...config,
      events: [...(config.events ?? [])].reverse(),
      props: { 'process.run_started': ['via', 'trigger'] },
    };
    expect(withoutSoftware(shuffled)).toBe(withoutSoftware(config));
  });

  it('refuses what createZaehlwerk refuses', () => {
    expect(() =>
      describeConfiguration({ profile: 'internal-betrvg', k: 3 }),
    ).toThrow(ZaehlwerkConfigError);
    expect(() =>
      describeConfiguration({ profile: 'internal-betrvg', collector: true }),
    ).toThrow(/collector\.routes/);
    expect(() =>
      describeConfiguration({ profile: 'public-site', identify: () => 'u' }),
    ).toThrow(ZaehlwerkConfigError);
  });

  it('shows an override the profile allows, and changes the fingerprint with it', () => {
    const base = describeConfiguration({ profile: 'internal-betrvg' });
    const raised = describeConfiguration({ profile: 'internal-betrvg', k: 10 });
    expect(base.answers.k).toEqual({ value: 5, default: 5, min: 5 });
    expect(raised.answers.k).toEqual({ value: 10, default: 5, min: 5 });
    expect(raised.fingerprint).not.toBe(base.fingerprint);
  });

  it('names the version but keeps it out of the fingerprint', () => {
    const d = describeConfiguration({ profile: 'product' });
    expect(d.software).toEqual({ name: 'zaehlwerk', version: VERSION });
    const body = canonicalJson({
      ...d,
      software: undefined,
      fingerprint: undefined,
    });
    const digest = createHash('sha256').update(body).digest('hex');
    expect(d.fingerprint).toBe(`sha256:${digest}`);
  });

  it('opens nothing and calls no host function', () => {
    const throwing = () => {
      throw new Error('the database was used');
    };
    const config = {
      ...(live(steward.config) as DescribableConfig),
      identify: neverCalled,
      database: {
        sync: { run: throwing, get: throwing, all: throwing, tx: throwing },
      },
    };
    expect(() => describeConfiguration(config)).not.toThrow();
  });

  it('tells a collector without a route list from one that is off', () => {
    const off = describeConfiguration({ profile: 'product' });
    const any = describeConfiguration({ profile: 'product', collector: true });
    expect(off.page_views.collector.routes).toBeNull();
    expect(any.page_views.collector.routes).toBe('any');
  });

  it('declares the events named in props, and records other names without props', () => {
    const d = describeConfiguration({
      profile: 'product',
      events: ['b.done'],
      props: { 'a.started': ['via'] },
    });
    expect(d.events.declared).toEqual(['a.started', 'b.done']);
    expect(d.events.other_names).toBe('recorded_without_props');
  });

  it('shows the UTM source as recorded only when the host turns it on (Z19)', () => {
    const off = describeConfiguration({ profile: 'product' });
    const no = describeConfiguration({ profile: 'product', utmSource: false });
    const on = describeConfiguration({ profile: 'product', utmSource: true });
    const listed = describeConfiguration({
      profile: 'product',
      utmSource: { allow: ['newsletter'] },
    });
    expect(off.fields.utm_source).toBe(false);
    expect(off.never_recorded).toContain('utm_source');
    // Off is the configuration it was before decision 0014: same bytes.
    expect(no.fingerprint).toBe(off.fingerprint);
    expect(on.fields.utm_source).toBe(true);
    expect(on.never_recorded).not.toContain('utm_source');
    expect(on.fingerprint).not.toBe(off.fingerprint);
    expect(listed.fields.utm_source).toBe(true);
    expect(() =>
      describeConfiguration({ profile: 'internal-betrvg', utmSource: true }),
    ).toThrow(ZaehlwerkConfigError);
  });

  it('uses user ids only when the host identifies users', () => {
    expect(
      describeConfiguration({ profile: 'product' }).visitor.identity,
    ).toEqual(['ip_ua']);
    expect(
      describeConfiguration({ profile: 'product', identify: neverCalled })
        .visitor.identity,
    ).toEqual(['user_id', 'ip_ua']);
  });
});

describe('describeConfiguration: a host clock (#91)', () => {
  it('names a host clock, and changes the fingerprint with it', () => {
    const base = describeConfiguration({ profile: 'internal-betrvg' });
    const demo = describeConfiguration({
      profile: 'internal-betrvg',
      now: () => 0,
    });
    expect(base).not.toHaveProperty('clock');
    expect(demo.clock).toBe('host');
    expect(demo.fingerprint).not.toBe(base.fingerprint);
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every level and leaves arrays in order', () => {
    expect(canonicalJson({ b: [2, 1], a: { d: 1, c: null } })).toBe(
      '{"a":{"c":null,"d":1},"b":[2,1]}',
    );
  });
});

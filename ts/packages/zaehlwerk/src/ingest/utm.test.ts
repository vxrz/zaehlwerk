import { describe, expect, it } from 'vitest';
import { loadProfiles, type ProfileId } from '../profiles.js';
import { ingest } from './index.js';
import type { IngestContext, TrackInput, ViewInput } from './index.js';
import { keptUtmSource, normalizeUtmSource, utmSourceOfUrl } from './utm.js';

describe('normalizeUtmSource', () => {
  it('trims, lower-cases and joins white space with -', () => {
    expect(normalizeUtmSource('  Newsletter ')).toBe('newsletter');
    expect(normalizeUtmSource('Invented  Ads')).toBe('invented-ads');
    expect(normalizeUtmSource('social.example')).toBe('social.example');
    expect(normalizeUtmSource('q4_2026-promo')).toBe('q4_2026-promo');
    expect(normalizeUtmSource('x'.repeat(64))).toBe('x'.repeat(64));
  });

  it('drops anything that is not a short code', () => {
    for (const bad of [
      '',
      '   ',
      'jane.doe@mail.example',
      'https://news.example/a',
      'news/letter',
      '100%',
      'a:b',
      'a+b',
      'ümlaut',
      'x'.repeat(65),
      'x'.repeat(10_000),
      42,
      null,
      undefined,
    ])
      expect(normalizeUtmSource(bad), String(bad)).toBeNull();
  });
});

describe('utmSourceOfUrl', () => {
  it('reads the first utm_source of the query, decoded', () => {
    expect(utmSourceOfUrl('/a?utm_source=News%20Letter&utm_source=b')).toBe(
      'News Letter',
    );
    expect(utmSourceOfUrl('https://app.example/a?x=1&utm_source=n+l')).toBe(
      'n l',
    );
    expect(utmSourceOfUrl('/a?utm_source=x#y')).toBe('x');
  });

  it('ignores the fragment and URLs without the parameter', () => {
    expect(utmSourceOfUrl('/a#utm_source=x')).toBeUndefined();
    expect(utmSourceOfUrl('/a?utm_medium=x')).toBeUndefined();
    expect(utmSourceOfUrl('/a')).toBeUndefined();
    expect(utmSourceOfUrl(undefined)).toBeUndefined();
  });
});

describe('keptUtmSource', () => {
  it('keeps only allow-listed values when there is a list', () => {
    const allow = new Set(['newsletter']);
    expect(keptUtmSource('NewsLetter', allow)).toBe('newsletter');
    expect(keptUtmSource('other', allow)).toBeNull();
    expect(keptUtmSource('other', undefined)).toBe('other');
  });
});

describe('ingest of the UTM source', () => {
  const profiles = loadProfiles();
  const AT = Date.UTC(2026, 11, 1, 9, 0);
  const ctx = (
    id: ProfileId,
    utmSource?: IngestContext['utmSource'],
  ): IngestContext => ({
    profile: profiles[id],
    app: 'a',
    props: {},
    salts: { saltFor: () => new Uint8Array(32) },
    ...(utmSource === undefined ? {} : { utmSource }),
  });
  const view: ViewInput = {
    kind: 'view',
    route: '/a',
    at: AT,
    utmSource: 'Newsletter',
  };

  it('keeps it on views when the host turned it on', async () => {
    const row = await ingest(view, ctx('product', {}));
    expect(row?.utm_source).toBe('newsletter');
  });

  it('applies the allow-list', async () => {
    const allow = new Set(['partner']);
    const row = await ingest(view, ctx('public-site', { allow }));
    expect(row?.utm_source).toBeNull();
  });

  it('writes nothing when the host did not turn it on', async () => {
    const row = await ingest(view, ctx('product'));
    expect(row).not.toHaveProperty('utm_source');
  });

  it('never keeps it where the profile does not allow it', async () => {
    const row = await ingest(view, ctx('internal-betrvg', {}));
    expect(row).not.toHaveProperty('utm_source');
  });

  it('never keeps it on events', async () => {
    const input = {
      kind: 'event',
      name: 'x',
      at: AT,
      utmSource: 'newsletter',
    } as TrackInput;
    const row = await ingest(input, ctx('product', {}));
    expect(row).not.toHaveProperty('utm_source');
  });

  it('drops a value that is not a short code', async () => {
    const row = await ingest(
      { ...view, utmSource: 'jane@mail.example' },
      ctx('public-site', {}),
    );
    expect(row?.utm_source).toBeNull();
  });
});

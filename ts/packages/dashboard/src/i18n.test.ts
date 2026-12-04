import { describe, expect, it } from 'vitest';
import {
  formatDateTime,
  formatNumber,
  formatRange,
  pickLocale,
  t,
} from './i18n.js';
import { allowedSections } from './sections.js';
import { META } from './test/fakes.js';

describe('i18n', () => {
  it('picks the locale from the attribute, then the page, else en', () => {
    expect(pickLocale('de', 'en')).toBe('de');
    expect(pickLocale('', 'de-AT')).toBe('de');
    expect(pickLocale('', '')).toBe('en');
    expect(pickLocale('fr', 'de')).toBe('en');
  });

  it('chooses plural forms with Intl.PluralRules', () => {
    expect(t('en', 'compare', { n: 1 })).toBe('Compare with the previous day');
    expect(t('en', 'compare', { n: 30 })).toBe(
      'Compare with the previous 30 days',
    );
    expect(t('de', 'compare', { n: 1 })).toBe('Mit dem Vortag vergleichen');
    expect(t('de', 'compare', { n: 7 })).toBe(
      'Mit den 7 Tagen davor vergleichen',
    );
  });

  it('fills placeholders', () => {
    expect(t('en', 'partial', { h: 2, n: 30 })).toBe(
      '2 of 30 days hidden in this number',
    );
    expect(t('de', 'below_k', { k: 5 })).toBe('< 5');
  });

  it('formats numbers and dates for the locale, days in UTC', () => {
    expect(formatNumber('en', 4210)).toBe('4,210');
    expect(formatNumber('de', 4210)).toBe('4.210');
    expect(formatDateTime('en', '2026-12-01T00:14:00Z')).toBe(
      'Dec 1, 12:14 AM UTC',
    );
    expect(formatRange('de', '2026-11-03', '2026-12-02')).toContain('2026');
  });
});

describe('allowedSections', () => {
  it('leaves out sections the profile or the rights do not allow', () => {
    expect(allowedSections(META, [])).toEqual([
      'overview',
      'pages',
      'events',
      'devices',
    ]);
  });

  it('shows the access log to audit or admin, and only when it is on', () => {
    const audit = { ...META, rights: { ...META.rights, audit: true } };
    expect(allowedSections(audit, [])).toContain('access-log');
    expect(allowedSections({ ...audit, access_log: false }, [])).not.toContain(
      'access-log',
    );
    const admin = { ...META, rights: { ...META.rights, admin: true } };
    expect(allowedSections(admin, [])).toContain('access-log');
  });

  it('shows unused only once meta lists known names', () => {
    expect(allowedSections({ ...META, routes: ['/a'] }, [])).toContain(
      'unused',
    );
  });

  it('keeps the host order and drops listed sections that are not allowed', () => {
    expect(
      allowedSections(META, ['events', 'sources', 'overview', 'access-log']),
    ).toEqual(['events', 'overview']);
  });
});

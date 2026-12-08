import { describe, expect, it } from 'vitest';
import {
  catalogs,
  formatDateTime,
  formatNumber,
  formatPercent,
  formatRange,
  formatShortDate,
  LOCALES,
  pickLocale,
  t,
} from './i18n.js';
import { allowedSections } from './sections.js';
import { META } from './test/fakes.js';

/** The `{name}` placeholders of a message, sorted, as one string. */
const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(',');

describe('i18n', () => {
  it('picks the locale from the attribute, then the page, else en', () => {
    expect(pickLocale('de', 'en')).toBe('de');
    expect(pickLocale('', 'de-AT')).toBe('de');
    expect(pickLocale('', '')).toBe('en');
    expect(pickLocale('fr', 'de')).toBe('fr');
    expect(pickLocale('nl-BE', 'en')).toBe('nl');
    expect(pickLocale('', 'es-MX')).toBe('es');
    expect(pickLocale('it', 'de')).toBe('it');
    expect(pickLocale('pt', 'de')).toBe('en');
    expect(pickLocale('xx', 'fr')).toBe('en');
  });

  it('has a catalog for every locale in LOCALES', () => {
    expect(Object.keys(catalogs).sort()).toEqual([...LOCALES].sort());
  });

  it.each(LOCALES.filter((l) => l !== 'en'))(
    '%s has exactly the keys of en, in the same order',
    (locale) => {
      expect(Object.keys(catalogs[locale])).toEqual(Object.keys(catalogs.en));
    },
  );

  it.each(LOCALES.filter((l) => l !== 'en'))(
    '%s has the same message shape and placeholders as en',
    (locale) => {
      for (const key of Object.keys(catalogs.en)) {
        const en = catalogs.en[key as keyof typeof catalogs.en];
        const msg = catalogs[locale][key as keyof typeof catalogs.en];
        expect(typeof msg, `${locale}.${key}`).toBe(typeof en);
        if (typeof en === 'string') {
          expect(msg, `${locale}.${key}`).toEqual(expect.any(String));
          expect(placeholders(msg as string), `${locale}.${key}`).toBe(
            placeholders(en),
          );
        } else {
          expect(Object.keys(msg), `${locale}.${key}`).toEqual(Object.keys(en));
          for (const form of ['one', 'other'] as const) {
            expect(
              placeholders((msg as { one: string; other: string })[form]),
              `${locale}.${key}.${form}`,
            ).toBe(placeholders(en[form]));
          }
        }
        if (typeof msg === 'string') expect(msg.trim(), key).not.toBe('');
      }
    },
  );

  it('uses the formal register in the four new languages', () => {
    expect(t('fr', 'no_access')).toBe(
      'Vous n’avez pas accès aux statistiques.',
    );
    expect(t('es', 'no_access')).toBe('No tiene acceso a la analítica.');
    expect(t('it', 'no_access')).toBe('Lei non ha accesso alle analisi.');
    expect(t('nl', 'no_access')).toBe('U hebt geen toegang tot de analyse.');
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

  it('formats a share as a percentage for the locale', () => {
    expect(formatPercent('en', 0.4286)).toBe('42.9%');
    expect(formatPercent('de', 0.1)).toBe('10\u00a0%');
    expect(formatPercent('fr', 1)).toMatch(/^100\s%$/u);
  });

  it('formats numbers and dates with Intl for the new languages too', () => {
    for (const locale of ['fr', 'es', 'it', 'nl'] as const) {
      expect(formatNumber(locale, 4210)).toBe(
        new Intl.NumberFormat(locale).format(4210),
      );
      expect(formatNumber(locale, 4210)).toMatch(/\d/);
    }
    expect(formatShortDate('nl', '2026-12-03')).toBe('3 dec');
    expect(formatShortDate('es', '2026-12-03')).toBe('3 dic');
    expect(formatShortDate('it', '2026-12-03')).toBe('3 dic');
    expect(formatShortDate('fr', '2026-12-03')).toBe('3 déc.');
  });

  it('chooses plural forms in the new languages', () => {
    expect(t('fr', 'compare', { n: 1 })).toBe('Comparer avec la veille');
    expect(t('es', 'compare', { n: 7 })).toBe(
      'Comparar con los 7 días anteriores',
    );
    expect(t('it', 'compare', { n: 1 })).toBe(
      'Confronta con il giorno precedente',
    );
    expect(t('nl', 'compare', { n: 7 })).toBe(
      'Vergelijken met de 7 dagen ervoor',
    );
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

  it('offers goals only once meta lists the goal dimension', () => {
    expect(allowedSections(META, [])).not.toContain('goals');
    expect(
      allowedSections(
        { ...META, dimensions: [...META.dimensions, 'goal'] },
        [],
      ),
    ).toContain('goals');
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

import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeConfiguration } from './describe.js';
import type { ComplianceDescription, DescribableConfig } from './describe.js';
import { COMPLIANCE_PACKS, renderCompliance } from './packs.js';
import type { ComplianceDocument, CompliancePack } from './packs.js';
import type { ComplianceLocale } from './render.js';

const fn = () => undefined;
const LOCALES: ComplianceLocale[] = ['en', 'de'];
const CASES = new URL('../../../../../spec/compliance/', import.meta.url);

/** A configuration from spec/compliance, with its functions. */
function caseConfig(name: string): DescribableConfig {
  const { config } = JSON.parse(
    readFileSync(new URL(`${name}.json`, CASES), 'utf8'),
  ) as { config: Record<string, unknown> };
  return JSON.parse(JSON.stringify(config), (_k, v: unknown) =>
    v === '<function>' ? fn : v,
  ) as DescribableConfig;
}

/** The description with a fixed version, so a release leaves the snapshots alone. */
function pinned(config: DescribableConfig): ComplianceDescription {
  const d = describeConfiguration(config);
  return { ...d, software: { ...d.software, version: '0.0.0-test' } };
}

const steward = () => pinned(caseConfig('steward.internal-betrvg'));
const publicSite = () => pinned({ profile: 'public-site', collector: true });

const DOCS = Object.entries(COMPLIANCE_PACKS).flatMap(([pack, docs]) =>
  docs.flatMap((doc) =>
    doc.locales.map((locale) => ({
      pack: pack as CompliancePack,
      document: doc.id,
      locale,
    })),
  ),
);

describe('legal packs', () => {
  it('lists the packs, their documents and locales', () => {
    expect(COMPLIANCE_PACKS).toEqual({
      eu: [
        { id: 'record-of-processing', locales: ['en', 'de'] },
        { id: 'privacy-policy', locales: ['en', 'de'] },
      ],
      de: [
        { id: 'record-of-processing', locales: ['en', 'de'] },
        { id: 'privacy-policy', locales: ['en', 'de'] },
        { id: 'works-agreement-annex', locales: ['en', 'de'] },
      ],
      at: [
        { id: 'record-of-processing', locales: ['en', 'de'] },
        { id: 'privacy-policy', locales: ['en', 'de'] },
        { id: 'works-agreement-annex', locales: ['en', 'de'] },
      ],
      fr: [{ id: 'audience-measurement-check', locales: ['fr', 'en'] }],
      uk: [
        { id: 'record-of-processing', locales: ['en'] },
        { id: 'privacy-policy', locales: ['en'] },
      ],
      ch: [
        { id: 'record-of-processing', locales: ['en', 'de'] },
        { id: 'privacy-policy', locales: ['en', 'de'] },
      ],
      'us-ca': [{ id: 'privacy-policy', locales: ['en'] }],
    });
    expect(Object.isFrozen(COMPLIANCE_PACKS)).toBe(true);
    expect(Object.isFrozen(COMPLIANCE_PACKS.de[0])).toBe(true);
  });

  const cases = readdirSync(CASES)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));

  it.each(cases.flatMap((c) => LOCALES.map((l) => [c, l] as const)))(
    'renders the 0.2 annex as the works-agreement-annex of the de pack (%s, %s)',
    (name, locale) => {
      const d = pinned(caseConfig(name));
      expect(
        renderCompliance(d, {
          locale,
          pack: 'de',
          document: 'works-agreement-annex',
        }),
      ).toBe(renderCompliance(d, { locale }));
    },
  );

  it.each(LOCALES)(
    'renders the annex byte for byte as before the packs (%s)',
    (locale) => {
      const before = readFileSync(
        new URL(
          `./__snapshots__/steward.internal-betrvg.${locale}.md`,
          import.meta.url,
        ),
        'utf8',
      );
      const d = steward();
      expect(
        renderCompliance(d, {
          locale,
          pack: 'de',
          document: 'works-agreement-annex',
        }),
      ).toBe(before);
    },
  );

  it.each(LOCALES)(
    'renders Steward as a record-of-processing entry (%s)',
    async (locale) => {
      const md = renderCompliance(steward(), {
        locale,
        pack: 'eu',
        document: 'record-of-processing',
      });
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/record-of-processing.steward.${locale}.md`,
      );
    },
  );

  it.each(LOCALES)(
    'renders Steward as a privacy-policy section (%s)',
    async (locale) => {
      const md = renderCompliance(steward(), {
        locale,
        pack: 'eu',
        document: 'privacy-policy',
      });
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/privacy-policy.steward.${locale}.md`,
      );
    },
  );

  it('renders public-site, with hourly figures and referrers (en)', async () => {
    for (const document of [
      'record-of-processing',
      'privacy-policy',
    ] as const) {
      const md = renderCompliance(publicSite(), {
        locale: 'en',
        pack: 'eu',
        document,
      });
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/${document}.public-site.en.md`,
      );
    }
  });

  it.each(['record-of-processing', 'privacy-policy'] as const)(
    'gives the de pack the same %s as the eu pack',
    (document) => {
      for (const locale of LOCALES) {
        expect(
          renderCompliance(steward(), { locale, pack: 'de', document }),
        ).toBe(renderCompliance(steward(), { locale, pack: 'eu', document }));
      }
    },
  );

  it.each(DOCS)(
    'leaves the legal assessment to the parties and the gaps to the operator ($pack $document $locale)',
    ({ pack, document, locale }) => {
      const md = renderCompliance(steward(), { locale, pack, document });
      expect(md).toMatch(
        locale === 'en'
          ? /the legal assessment stays with the (parties|operator)/
          : locale === 'fr'
            ? /l'appréciation juridique reste à l'exploitant/
            : /Die rechtliche Bewertung bleibt bei(m Betreiber| den Parteien)/,
      );
      expect(md).toMatch(
        locale === 'en'
          ? /to be filled in by the operator/
          : locale === 'fr'
            ? /à compléter par l'exploitant/
            : /vom Betreiber zu ergänzen/,
      );
      expect(md).not.toMatch(
        /Art\. 6|legitimate interest is|berechtigte Interesse ist/,
      );
    },
  );

  it('leaves the legal basis and the rights as placeholders', () => {
    const md = renderCompliance(steward(), {
      locale: 'en',
      pack: 'eu',
      document: 'privacy-policy',
    });
    expect(md).toContain(
      '_Legal basis, and for a legitimate interest the interest pursued: to be filled in by the operator._',
    );
    expect(md).toContain(
      '_Your rights, or where this privacy policy describes them: to be filled in by the operator._',
    );
    expect(md).toContain(steward().fingerprint);
  });

  it('says when the hash goes at day close although the events stay', () => {
    const d = pinned({
      profile: {
        id: 'hash-daily',
        for: 'Tools that keep events but not hashes',
        extends: 'product',
        visitor: { hash_kept: 'until_day_close' },
      },
    });
    const record = renderCompliance(d, {
      locale: 'en',
      pack: 'eu',
      document: 'record-of-processing',
    });
    expect(record).toContain(
      '- Single events: 30 days. Their visitor hash is deleted at day close.',
    );
    const policy = renderCompliance(d, {
      locale: 'de',
      pack: 'eu',
      document: 'privacy-policy',
    });
    expect(policy).toContain(
      'Einzelne Datensätze: 30 Tage; der Code wird gelöscht, wenn der Tag vorbei ist.',
    );
    expect(policy).toContain('und wird gelöscht, wenn der Tag vorbei ist');
  });

  it('mentions no pages when none are recorded', () => {
    const d = pinned({ profile: 'product', views: 'none' });
    const md = renderCompliance(d, {
      locale: 'en',
      pack: 'eu',
      document: 'privacy-policy',
    });
    expect(md).toContain('When you use a function we count as an event');
    expect(md).not.toContain('open a page');
  });

  it('names events with no person behind them and their exact counts', () => {
    const d = pinned({
      ...caseConfig('steward.internal-betrvg'),
      eventsWithoutPerson: ['monitor.check_ran'],
    });
    const record = renderCompliance(d, {
      locale: 'en',
      pack: 'eu',
      document: 'record-of-processing',
    });
    expect(record).toContain(
      'Events with no person behind them (`monitor.check_ran`) are recorded without reading the request',
    );
    expect(record).toContain(
      'Events with no person behind them are counted exactly.',
    );
    const policy = renderCompliance(d, {
      locale: 'en',
      pack: 'eu',
      document: 'privacy-policy',
    });
    expect(policy).toContain(', except for events no person causes.');
  });

  it.each<[string, object, RegExp]>([
    [
      'an unknown pack',
      { pack: 'xx', document: 'privacy-policy' },
      /pack must be one of eu, de/,
    ],
    [
      'a pack without a document',
      { pack: 'eu' },
      /pack eu has the documents record-of-processing, privacy-policy/,
    ],
    [
      'a document without a pack',
      { document: 'privacy-policy' },
      /pack must be one of eu, de, at, fr, uk, ch, us-ca when document is given/,
    ],
    [
      'a document the pack does not have',
      { pack: 'eu', document: 'works-agreement-annex' },
      /pack eu has the documents/,
    ],
    [
      'an inherited key as a pack',
      { pack: 'toString', document: 'privacy-policy' },
      /pack must be one of/,
    ],
    [
      'a locale no document is written in',
      { locale: 'fr', pack: 'eu', document: 'privacy-policy' },
      /privacy-policy of pack eu is written in en, de/,
    ],
    [
      'a locale the annex is not written in',
      { locale: 'fr' },
      /locale must be one of en, de/,
    ],
  ])('refuses %s', (_name, options, message) => {
    expect(() =>
      renderCompliance(steward(), {
        locale: 'en',
        ...(options as {
          pack?: CompliancePack;
          document?: ComplianceDocument;
        }),
      }),
    ).toThrow(message);
  });

  it('throws a TypeError for an unknown locale without a pack, as 0.2 did', () => {
    expect(() => renderCompliance(steward(), { locale: 'fr' })).toThrow(
      TypeError,
    );
    expect(() =>
      renderCompliance(steward(), {
        locale: 'fr',
        pack: 'eu',
        document: 'privacy-policy',
      }),
    ).toThrow(RangeError);
  });

  it('says the code is pseudonymous, stable within a day, and from the user id where passed', () => {
    const md = renderCompliance(pinned({ profile: 'product', identify: fn }), {
      locale: 'en',
      pack: 'eu',
      document: 'privacy-policy',
    });
    expect(md).toContain(
      'a pseudonymous code, a hash of your user id, where our application passes one, or else of your IP address and browser details',
    );
    expect(md).toContain(
      'Within one day the same code stands for the same visitor; it cannot link your visits across days.',
    );
    expect(md).toContain('Your IP address is not stored.');
    expect(md).not.toContain('without recognising you');
  });
});

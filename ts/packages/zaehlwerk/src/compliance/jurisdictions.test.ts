import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeConfiguration } from './describe.js';
import type { ComplianceDescription, DescribableConfig } from './describe.js';
import { COMPLIANCE_PACKS, renderCompliance } from './packs.js';
import type { ComplianceDocument, CompliancePack } from './packs.js';
import type { ComplianceLocale } from './render.js';

const CASES = new URL('../../../../../spec/compliance/', import.meta.url);

function caseConfig(name: string): DescribableConfig {
  const { config } = JSON.parse(
    readFileSync(new URL(`${name}.json`, CASES), 'utf8'),
  ) as { config: Record<string, unknown> };
  return JSON.parse(JSON.stringify(config), (_k, v: unknown) =>
    v === '<function>' ? () => undefined : v,
  ) as DescribableConfig;
}

function pinned(config: DescribableConfig): ComplianceDescription {
  const d = describeConfiguration(config);
  return { ...d, software: { ...d.software, version: '0.0.0-test' } };
}

const steward = () => pinned(caseConfig('steward.internal-betrvg'));
const publicSite = () => pinned({ profile: 'public-site', collector: true });

const render = (
  d: ComplianceDescription,
  pack: CompliancePack,
  document: ComplianceDocument,
  locale: ComplianceLocale,
) => renderCompliance(d, { locale, pack, document });

const SNAPSHOTS: [CompliancePack, ComplianceDocument, ComplianceLocale][] = [
  ['at', 'works-agreement-annex', 'de'],
  ['at', 'works-agreement-annex', 'en'],
  ['fr', 'audience-measurement-check', 'fr'],
  ['fr', 'audience-measurement-check', 'en'],
  ['uk', 'record-of-processing', 'en'],
  ['uk', 'privacy-policy', 'en'],
  ['ch', 'record-of-processing', 'de'],
  ['ch', 'record-of-processing', 'en'],
  ['ch', 'privacy-policy', 'de'],
  ['ch', 'privacy-policy', 'en'],
  ['us-ca', 'privacy-policy', 'en'],
];

describe('legal packs of J3', () => {
  it.each(SNAPSHOTS)('renders Steward: %s %s (%s)', async (pack, doc, loc) => {
    await expect(render(steward(), pack, doc, loc)).toMatchFileSnapshot(
      `./__snapshots__/${pack}.${doc}.steward.${loc}.md`,
    );
  });

  it.each(['fr', 'en'] as const)(
    'renders the public-site configuration against the CNIL criteria (%s)',
    async (loc) => {
      await expect(
        render(publicSite(), 'fr', 'audience-measurement-check', loc),
      ).toMatchFileSnapshot(
        `./__snapshots__/fr.audience-measurement-check.public-site.${loc}.md`,
      );
    },
  );

  it.each(['de', 'en'] as const)(
    'keeps the annex of the at pack the annex of the de pack, plus one note (%s)',
    (loc) => {
      const d = steward();
      const annex = render(d, 'de', 'works-agreement-annex', loc);
      const at = render(d, 'at', 'works-agreement-annex', loc);
      expect(at).not.toBe(annex);
      expect(
        at.replace(/\n\n(Hinweis zum Rahmen|Note on the frame):[^\n]*/, ''),
      ).toBe(annex);
      expect(at).toMatch(/§ 96(\(1\) No\. 3| Abs\. 1 Z 3)/);
    },
  );

  it.each(['record-of-processing', 'privacy-policy'] as const)(
    'gives the at pack the %s of the eu pack',
    (doc) => {
      for (const loc of ['en', 'de'] as const) {
        expect(render(steward(), 'at', doc, loc)).toBe(
          render(steward(), 'eu', doc, loc),
        );
      }
    },
  );

  it('reports the CNIL criteria one by one, from the description', () => {
    const md = render(steward(), 'fr', 'audience-measurement-check', 'fr');
    expect(md).toContain(
      "- 1. Finalité limitée à la mesure d'audience : à confirmer par l'exploitant.",
    );
    expect(md).toContain(
      '- 2. Statistiques agrégées, sans donnée sur une personne seule : remplie par la configuration.',
    );
    expect(md).toContain(
      "- 3. Pas de recoupement ni de transmission : à confirmer par l'exploitant.",
    );
    expect(md).toContain(
      "- 4. Information et opposition des utilisateurs : à confirmer par l'exploitant.",
    );
    expect(md).toContain(steward().fingerprint);
  });

  it('does not meet the criterion on aggregates when a view shows one person or k is 1', () => {
    const d = steward();
    const person = {
      ...d,
      answers: { ...d.answers, per_person_views: true },
    };
    expect(render(person, 'fr', 'audience-measurement-check', 'en')).toContain(
      '- 2. Aggregate statistics, no data on a single person: not met by the configuration.',
    );
    const one = {
      ...d,
      answers: { ...d.answers, k: { ...d.answers.k, value: 1 } },
    };
    const md = render(one, 'fr', 'audience-measurement-check', 'fr');
    expect(md).toContain('(k = 1)');
    expect(md).toContain(
      '- 2. Statistiques agrégées, sans donnée sur une personne seule : non remplie par la configuration.',
    );
  });

  it.each(['fr', 'en'] as const)(
    'never calls the daily code or the statistics anonymous (%s)',
    (loc) => {
      const md = render(steward(), 'fr', 'audience-measurement-check', loc);
      expect(md).toMatch(loc === 'fr' ? /pseudonyme/ : /pseudonymous/);
      expect(md).not.toMatch(/sont anonymes|are anonymous|is anonymous/);
    },
  );

  it('mentions no pages in the check when none are recorded', () => {
    const d = pinned({ profile: 'product', views: 'none' });
    const md = render(d, 'fr', 'audience-measurement-check', 'en');
    expect(md).not.toContain('route of a page');
  });

  it('words the uk record under the UK GDPR and the ch documents under the revFADP', () => {
    const uk = render(steward(), 'uk', 'record-of-processing', 'en');
    expect(uk).toContain('Art. 30 UK GDPR');
    const ch = render(steward(), 'ch', 'record-of-processing', 'de');
    expect(ch).toContain('Art. 12 des Datenschutzgesetzes (DSG)');
    expect(ch).not.toContain('ß');
    expect(ch).not.toMatch(/[Vv]erarbeit|personenbezogen/);
    expect(ch).toContain('Bearbeitungstätigkeiten');
    expect(ch).toContain('Auftragsbearbeiter');
    const pol = render(steward(), 'ch', 'privacy-policy', 'en');
    expect(pol).toContain('Art. 19 revFADP');
    expect(pol).toContain(
      '_Identity and contact details of the controller: to be filled in by the operator._',
    );
  });

  it('keeps what the operator supplies as it is in the ch documents', () => {
    const d = {
      ...steward(),
      app: 'straße',
      profile: {
        ...steward().profile,
        custom: true as const,
        for: 'Maßgeschneiderte Verarbeitung',
      },
    };
    for (const document of [
      'record-of-processing',
      'privacy-policy',
    ] as const) {
      const md = render(d, 'ch', document, 'de');
      expect(md).toContain('`straße`');
    }
    expect(render(d, 'ch', 'record-of-processing', 'de')).toContain(
      '(Maßgeschneiderte Verarbeitung)',
    );
  });

  it('says that events with no person are counted exactly, below k too', () => {
    const d = {
      ...steward(),
      events: { ...steward().events, without_person: ['monitor.check_ran'] },
    };
    const md = render(d, 'fr', 'audience-measurement-check', 'en');
    expect(md).toContain(
      '- 2. Aggregate statistics, no data on a single person: met by the configuration. Events with no person behind them are counted exactly, also below k.',
    );
    expect(md).toContain(
      '**Result:** met by the configuration. Events with no person behind them are counted exactly, also below k.',
    );
  });

  it('leaves the California legal points to the operator and names no legal basis', () => {
    const md = render(steward(), 'us-ca', 'privacy-policy', 'en');
    expect(md).toContain(
      '**Last updated.** _Date: to be filled in by the operator._',
    );
    expect(md).toContain('Global Privacy Control');
    expect(md).toContain(
      '_Whether the application sells or shares personal information',
    );
    expect(md).not.toContain('Legal basis');
    expect(md).toContain('Your IP address is not stored.');
  });

  it('renders every document of every pack', () => {
    for (const [pack, docs] of Object.entries(COMPLIANCE_PACKS)) {
      for (const doc of docs) {
        for (const locale of doc.locales) {
          expect(
            render(steward(), pack as CompliancePack, doc.id, locale),
          ).toMatch(/^# /);
        }
      }
    }
  });
});

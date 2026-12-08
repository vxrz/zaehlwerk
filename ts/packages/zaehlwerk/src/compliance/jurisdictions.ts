import type { ComplianceDescription } from './describe.js';
import {
  euDefaults,
  renderPrivacyPolicy,
  renderRecordOfProcessing,
} from './eu.js';
import type { PolicyFrame, RecordFrame } from './eu.js';
import { renderAnnex } from './render.js';
import type { BaseLocale } from './render.js';

type D = ComplianceDescription;

/** Adds a sentence to the end of an italic intro, inside the italics. */
const append = (intro: string, sentence: string) =>
  intro.endsWith('_')
    ? `${intro.slice(0, -1)} ${sentence}_`
    : `${intro} ${sentence}`;

// ---- United Kingdom: the documents of `eu` under the UK GDPR ----

export function renderUkRecord(d: D): string {
  const base = euDefaults('en').record;
  return renderRecordOfProcessing(d, 'en', {
    ...base,
    intro: base.intro.replace('Art. 30(1) GDPR', 'Art. 30 UK GDPR'),
  });
}

export function renderUkPolicy(d: D): string {
  return renderPrivacyPolicy(d, 'en', {
    intro: (x) =>
      append(
        euDefaults('en').policyIntro(x),
        'It is meant for the information the operator gives under Art. 13 UK GDPR.',
      ),
  });
}

// ---- Switzerland: revFADP Art. 12 and 19 ----

const CH = {
  en: {
    headings: [
      '1. Controller',
      '2. Purposes of the processing',
      '3. Categories of data subjects and of personal data',
      '4. Categories of recipients',
      '5. Disclosure abroad',
      '6. Retention',
      '7. Data security measures',
      '8. Configuration',
    ],
    from: 'under the headings of Art. 30(1) GDPR',
    to: 'under the headings of Art. 12 of the Federal Act on Data Protection (revFADP)',
    note: 'Whether the operator has to keep a record at all is for the operator to assess.',
    transfers: [
      'Zählwerk itself discloses no data abroad.',
      '_States to which data are disclosed abroad, and the guarantees or the exception relied on: to be filled in by the operator._',
    ],
    policyNote:
      'It is meant for the information the operator gives under Art. 19 revFADP.',
    controller: [
      'Controller',
      '_Identity and contact details of the controller: to be filled in by the operator._',
    ],
    recipients: [
      'Recipients',
      'Zählwerk sends this data to no one, including the provider of the software. _Other recipients or their categories, and the states to which data are disclosed abroad with the guarantees: to be filled in by the operator._',
    ],
  },
  de: {
    headings: [
      '1. Verantwortlicher',
      '2. Bearbeitungszweck',
      '3. Kategorien betroffener Personen und bearbeiteter Personendaten',
      '4. Kategorien der Empfänger',
      '5. Bekanntgabe ins Ausland',
      '6. Aufbewahrungsdauer',
      '7. Massnahmen zur Datensicherheit',
      '8. Konfiguration',
    ],
    from: 'gegliedert nach Art. 30 Abs. 1 DSGVO',
    to: 'gegliedert nach Art. 12 des Datenschutzgesetzes (DSG)',
    note: 'Ob der Betreiber überhaupt ein Verzeichnis führen muss, beurteilt der Betreiber.',
    transfers: [
      'Zählwerk selbst gibt keine Daten ins Ausland bekannt.',
      '_Staaten, in die Daten ins Ausland bekannt gegeben werden, und die Garantien oder die Ausnahme, auf die sich der Betreiber stützt: vom Betreiber zu ergänzen._',
    ],
    policyNote:
      'Er ist für die Information gedacht, die der Betreiber nach Art. 19 DSG gibt.',
    controller: [
      'Verantwortlicher',
      '_Identität und Kontaktdaten des Verantwortlichen: vom Betreiber zu ergänzen._',
    ],
    recipients: [
      'Empfänger',
      'Zählwerk übermittelt diese Daten an niemanden, auch nicht an den Anbieter der Software. _Weitere Empfänger oder deren Kategorien, und die Staaten, in die Daten ins Ausland bekannt gegeben werden, mit den Garantien: vom Betreiber zu ergänzen._',
    ],
  },
} as const;

/**
 * Swiss German for the fixed wording: ss for ß, and the terms of the revFADP
 * (Bearbeitung, Personendaten). It leaves code spans and the operator's own
 * strings (what the profile is for; names sit in code spans) alone.
 */
function swiss(md: string, locale: BaseLocale, d: D): string {
  if (locale !== 'de') return md;
  const own = [d.profile.for].filter((s) => s !== '');
  let text = md;
  own.forEach((v, i) => {
    text = text.replaceAll(v, `\u0000${String(i)}\u0000`);
  });
  text = text
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith('`')
        ? part
        : part
            .replaceAll('ß', 'ss')
            .replaceAll(
              /([Vv])erarbeit/g,
              (_m, c: string) => `${c === 'V' ? 'B' : 'b'}earbeit`,
            )
            .replaceAll(/personenbezogenen? Daten/g, 'Personendaten'),
    )
    .join('');
  own.forEach((v, i) => {
    text = text.replaceAll(`\u0000${String(i)}\u0000`, v);
  });
  return text;
}

export function renderChRecord(d: D, locale: BaseLocale): string {
  const c = CH[locale];
  const base = euDefaults(locale).record;
  return swiss(
    renderRecordOfProcessing(d, locale, {
      title: base.title,
      intro: `${base.intro.replace(c.from, c.to)} ${c.note}`,
      headings: [...c.headings] as RecordFrame['headings'],
      transfers: [...c.transfers],
    }),
    locale,
    d,
  );
}

export function renderChPolicy(d: D, locale: BaseLocale): string {
  const c = CH[locale];
  const frame: PolicyFrame = {
    intro: (x) => append(euDefaults(locale).policyIntro(x), c.policyNote),
    paragraphs: (ps) => [
      [c.controller[0], c.controller[1]],
      ...ps.map(([label, text]): [string, string] =>
        label === 'Recipients' || label === 'Empfänger'
          ? [c.recipients[0], c.recipients[1]]
          : [label, text],
      ),
    ],
  };
  return swiss(renderPrivacyPolicy(d, locale, frame), locale, d);
}

// ---- Austria: the annex for a works agreement under ArbVG § 96 / § 96a ----

const AT_NOTE = {
  en: 'Note on the frame: this document can be attached to a works agreement, for example under § 96(1) No. 3 or § 96a of the Austrian Labour Constitution Act (ArbVG). Whether and which of these provisions applies to the introduction of the software is for the parties to assess.',
  de: 'Hinweis zum Rahmen: Dieses Dokument kann einer Betriebsvereinbarung als Anlage beigefügt werden, zum Beispiel nach § 96 Abs. 1 Z 3 oder § 96a des Arbeitsverfassungsgesetzes (ArbVG). Ob und welche dieser Vorschriften für die Einführung der Software gilt, beurteilen die Parteien.',
} as const;

export function renderAtAnnex(d: D, locale: BaseLocale): string {
  const parts = renderAnnex(d, locale).split('\n\n');
  parts.splice(2, 0, AT_NOTE[locale]);
  return parts.join('\n\n');
}

// ---- California: the section for a privacy policy ----

export function renderUsCaPolicy(d: D): string {
  return renderPrivacyPolicy(d, 'en', {
    title: 'Privacy policy: usage analytics (California)',
    intro: (x) =>
      `_This is a section for the privacy policy of the application \`${x.app}\`, for the information a business gives consumers under the California Consumer Privacy Act (CCPA, as amended by the CPRA) and 11 CCR § 7011. It is generated from the configuration with the fingerprint \`${x.fingerprint}\` and describes what the software Zählwerk does in it. The operator fills in the parts in italics and checks the whole policy: the legal assessment stays with the operator._`,
    paragraphs: (ps) => [
      ['Last updated', '_Date: to be filled in by the operator._'],
      ...ps.flatMap(([label, text]): [string, string][] => {
        switch (label) {
          case 'What we record':
            return [
              [label, text],
              [
                'Where it comes from',
                'We collect it from your visits to our application: the requests the software reads and the events our application reports to it.',
              ],
              [
                'Categories of personal information',
                '_Category names under the CCPA for the data listed above: to be filled in by the operator._',
              ],
            ];
          case 'Recipients':
            return [
              [
                'Disclosure, sale and sharing',
                'Zählwerk sends this data to no one, including the provider of the software. _Whether the application sells or shares personal information, and the categories of third parties to which it discloses it: to be filled in by the operator._',
              ],
              [
                'Opt-out preference signals',
                '_Whether the application treats an opt-out preference signal, such as Global Privacy Control, as a request to opt out of sale or sharing: to be filled in by the operator. The description of the configuration holds no setting for this._',
              ],
            ];
          case 'Legal basis':
            return [];
          case 'Your rights':
            return [
              [
                'Your California privacy rights',
                '_Your rights and how to exercise them: to be filled in by the operator._',
              ],
            ];
          default:
            return [[label, text]];
        }
      }),
    ],
  });
}

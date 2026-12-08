import type { ComplianceDescription } from './describe.js';
import { renderPrivacyPolicy, renderRecordOfProcessing } from './eu.js';
import { renderAudienceMeasurementCheck } from './fr.js';
import {
  renderAtAnnex,
  renderChPolicy,
  renderChRecord,
  renderUkPolicy,
  renderUkRecord,
  renderUsCaPolicy,
} from './jurisdictions.js';
import { renderAnnex } from './render.js';
import type { BaseLocale, ComplianceLocale } from './render.js';

/** A legal pack: the documents for one jurisdiction (decision 0012). */
export type CompliancePack = 'eu' | 'de' | 'at' | 'fr' | 'uk' | 'ch' | 'us-ca';

/** A document of a pack. */
export type ComplianceDocument =
  | 'record-of-processing'
  | 'privacy-policy'
  | 'works-agreement-annex'
  | 'audience-measurement-check';

export interface RenderComplianceOptions {
  locale: ComplianceLocale;
  /** Given together with `document`; without both, the works-agreement annex. */
  pack?: CompliancePack;
  document?: ComplianceDocument;
}

type Renderer = (d: ComplianceDescription, locale: ComplianceLocale) => string;

/** The wording of the base locales only; the locale is checked before the call. */
const base =
  (f: (d: ComplianceDescription, locale: BaseLocale) => string): Renderer =>
  (d, locale) =>
    f(d, locale as BaseLocale);

const EU_RENDERERS = {
  'record-of-processing': base((d, l) => renderRecordOfProcessing(d, l)),
  'privacy-policy': base((d, l) => renderPrivacyPolicy(d, l)),
  'works-agreement-annex': base(renderAnnex),
};

/** One renderer for each document of each pack. */
const RENDERERS: Record<
  CompliancePack,
  Partial<Record<ComplianceDocument, Renderer>>
> = {
  eu: EU_RENDERERS,
  de: EU_RENDERERS,
  at: { ...EU_RENDERERS, 'works-agreement-annex': base(renderAtAnnex) },
  fr: {
    'audience-measurement-check': (d, locale) =>
      renderAudienceMeasurementCheck(d, locale as 'fr' | 'en'),
  },
  uk: {
    'record-of-processing': (d) => renderUkRecord(d),
    'privacy-policy': (d) => renderUkPolicy(d),
  },
  ch: {
    'record-of-processing': base(renderChRecord),
    'privacy-policy': base(renderChPolicy),
  },
  'us-ca': { 'privacy-policy': (d) => renderUsCaPolicy(d) },
};

const BOTH: readonly ComplianceLocale[] = Object.freeze(['en', 'de']);
const EN: readonly ComplianceLocale[] = Object.freeze(['en']);
const FR_EN: readonly ComplianceLocale[] = Object.freeze(['fr', 'en']);

const doc = (id: ComplianceDocument, locales = BOTH) =>
  Object.freeze({ id, locales });

/** Each pack's documents and the locales each is written in. */
export const COMPLIANCE_PACKS: Readonly<
  Record<
    CompliancePack,
    readonly {
      readonly id: ComplianceDocument;
      readonly locales: readonly ComplianceLocale[];
    }[]
  >
> = Object.freeze({
  eu: Object.freeze([doc('record-of-processing'), doc('privacy-policy')]),
  de: Object.freeze([
    doc('record-of-processing'),
    doc('privacy-policy'),
    doc('works-agreement-annex'),
  ]),
  at: Object.freeze([
    doc('record-of-processing'),
    doc('privacy-policy'),
    doc('works-agreement-annex'),
  ]),
  fr: Object.freeze([doc('audience-measurement-check', FR_EN)]),
  uk: Object.freeze([
    doc('record-of-processing', EN),
    doc('privacy-policy', EN),
  ]),
  ch: Object.freeze([doc('record-of-processing'), doc('privacy-policy')]),
  'us-ca': Object.freeze([doc('privacy-policy', EN)]),
});

const has = (o: object, k: string) => Object.hasOwn(o, k);

/**
 * Renders one compliance document as Markdown, from the description only.
 * `renderCompliance(d, { locale })` renders the works-agreement annex, as in
 * 0.2; with `pack` and `document` it renders that document of the pack.
 */
export function renderCompliance(
  description: ComplianceDescription,
  options: RenderComplianceOptions,
): string {
  const { locale, pack, document } = options;
  if (pack === undefined && document === undefined) {
    if (!BOTH.includes(locale)) {
      // The 0.2 call threw a TypeError for an unknown locale; it still does.
      throw new TypeError(
        `renderCompliance: locale must be one of ${BOTH.join(', ')}`,
      );
    }
    return renderAnnex(description, locale as BaseLocale);
  }
  if (pack === undefined || !has(COMPLIANCE_PACKS, pack)) {
    throw new RangeError(
      `renderCompliance: pack must be one of ${Object.keys(COMPLIANCE_PACKS).join(', ')}${pack === undefined ? ' when document is given' : ''}`,
    );
  }
  const docs = COMPLIANCE_PACKS[pack];
  const found = docs.find((d) => d.id === document);
  if (found === undefined) {
    throw new RangeError(
      `renderCompliance: pack ${pack} has the documents ${docs.map((d) => d.id).join(', ')}`,
    );
  }
  if (!found.locales.includes(locale)) {
    throw new RangeError(
      `renderCompliance: ${found.id} of pack ${pack} is written in ${found.locales.join(', ')}`,
    );
  }
  return (RENDERERS[pack][found.id] as Renderer)(description, locale);
}

import type { ComplianceDescription } from './describe.js';
import { renderPrivacyPolicy, renderRecordOfProcessing } from './eu.js';
import { renderAnnex } from './render.js';
import type { ComplianceLocale } from './render.js';

/** A legal pack: the documents for one jurisdiction (decision 0012). */
export type CompliancePack = 'eu' | 'de';

/** A document of a pack. */
export type ComplianceDocument =
  'record-of-processing' | 'privacy-policy' | 'works-agreement-annex';

export interface RenderComplianceOptions {
  locale: ComplianceLocale;
  /** Given together with `document`; without both, the works-agreement annex. */
  pack?: CompliancePack;
  document?: ComplianceDocument;
}

type Renderer = (d: ComplianceDescription, locale: ComplianceLocale) => string;

const RENDERERS: Record<ComplianceDocument, Renderer> = {
  'record-of-processing': renderRecordOfProcessing,
  'privacy-policy': renderPrivacyPolicy,
  'works-agreement-annex': renderAnnex,
};

const BOTH: readonly ComplianceLocale[] = Object.freeze(['en', 'de']);

const doc = (id: ComplianceDocument) => Object.freeze({ id, locales: BOTH });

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
    return renderAnnex(description, locale);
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
  return RENDERERS[found.id](description, locale);
}

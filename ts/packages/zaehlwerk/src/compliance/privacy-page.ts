import { escapeHtml } from '../core/dashboard.js';
import type { ComplianceDescription } from './describe.js';
import { ANNEX_WORDS } from './render.js';

type D = ComplianceDescription;

/** The languages of the privacy page. */
export type PrivacyLocale = 'en' | 'de';

/** What the host states about itself; the software cannot know it. */
export interface PrivacyOperator {
  /** Who is responsible: one line, at most 200 characters. */
  controller?: string;
  /** Where to reach them: an `https:`, `http:` or `mailto:` URL. */
  contact?: string;
}

export interface PrivacyPageOptions extends PrivacyOperator {
  locale: PrivacyLocale;
}

export const PRIVACY_LOCALES: readonly PrivacyLocale[] = ['en', 'de'];

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CONTROLLER_MAX = 200;
const CONTACT_MAX = 300;

/**
 * Why an operator field is not acceptable, or undefined. One check for the
 * startup validation and for `renderPrivacyPage`.
 */
export function operatorProblem(
  op: PrivacyOperator,
): { field: 'controller' | 'contact'; detail: string } | undefined {
  const { controller, contact } = op;
  if (
    controller !== undefined &&
    (typeof controller !== 'string' ||
      controller.trim() === '' ||
      controller.length > CONTROLLER_MAX ||
      CONTROL.test(controller))
  )
    return {
      field: 'controller',
      detail: `must be one line of text without control characters, at most ${String(CONTROLLER_MAX)} characters`,
    };
  if (contact !== undefined) {
    const detail =
      'must be an https:, http: or mailto: URL of at most 300 characters, without spaces or control characters';
    if (
      typeof contact !== 'string' ||
      contact.length > CONTACT_MAX ||
      /[\s]/.test(contact) ||
      CONTROL.test(contact)
    )
      return { field: 'contact', detail };
    if (!/^(https?:\/\/(?!\/)|mailto:)/i.test(contact))
      return { field: 'contact', detail };
    let url: URL;
    try {
      url = new URL(contact);
    } catch {
      return { field: 'contact', detail };
    }
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    if (
      !(web && url.hostname !== '') &&
      !(url.protocol === 'mailto:' && url.pathname !== '')
    )
      return { field: 'contact', detail };
  }
  return undefined;
}

/** A piece of running text: plain, or a code span. Everything is escaped. */
type Part = string | { code: string } | { link: string; text: string };
const code = (s: string): Part => ({ code: s });
const inline = (parts: readonly Part[]) =>
  parts
    .map((p) =>
      typeof p === 'string'
        ? escapeHtml(p)
        : 'code' in p
          ? `<code>${escapeHtml(p.code)}</code>`
          : `<a href="${escapeHtml(p.link)}" rel="noopener noreferrer">${escapeHtml(p.text)}</a>`,
    )
    .join('');
const codes = (items: readonly string[]): Part[] =>
  items.flatMap((s, i) => (i === 0 ? [code(s)] : [', ', code(s)]));

interface Section {
  heading: string;
  /** Paragraphs, then a list. */
  paragraphs?: Part[][];
  items?: Part[][];
}

interface Words {
  lang: string;
  title: string;
  intro: string;
  recorded: string;
  code: string;
  never: string;
  kept: string;
  figures: string;
  operator: string;
  controllerLabel: string;
  contactLabel: string;
  configuration: string;
  time: (d: D) => string;
  page: string;
  event: string;
  props: (name: string, keys: string[]) => Part[];
  visitor: string;
  referrer: string;
  country: string;
  utm: string;
  device: string;
  codeText: (d: D) => string[];
  inMemory: (items: string[], purposes: string[]) => string;
  noCode: string;
  memoryItem: Record<string, string>;
  purposeCode: string;
  purposeCountry: string;
  noVisitor: string;
  rawDaysNoCode: (n: number) => string;
  rawDayCloseNoCode: string;
  rawDays: (n: number) => string;
  rawDayClose: string;
  rawHashSeparately: (n: number) => string[];
  salt: string;
  rollup: (what: 'hour' | 'day', months: number | false) => string;
  figuresText: (d: D) => string[];
  noPersonEvents: (names: string[]) => Part[];
  authorize: string;
  configurationText: (d: D) => Part[];
}

const days = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

const joined = (items: readonly string[], and: string) =>
  items.length < 2
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1] ?? ''}`;

const identity = (d: D, user: string, ip: string, or: string): string =>
  d.visitor.identity.map((s) => (s === 'user_id' ? user : ip)).join(or);

const EN: Words = {
  lang: 'en',
  title: 'Usage analytics: what is measured',
  intro:
    'This page describes what the usage analytics software Zählwerk does in this application. It is generated from the application’s configuration. It describes the software only: it makes no statement about the legal basis or about any other processing by the operator.',
  recorded: 'What is recorded',
  code: 'The visitor code',
  never: 'What is never recorded',
  kept: 'How long it is kept',
  figures: 'Who sees the figures',
  operator: 'Operator',
  controllerLabel: 'Responsible:',
  contactLabel: 'Contact:',
  configuration: 'Configuration',
  time: (d) =>
    `The time, rounded down to the ${d.fields.time === 'day' ? 'day' : 'hour'} (UTC).`,
  page: 'The page you open, as a template without its details (for example /items/:id), never the address itself.',
  event: 'The name of an event the application reports.',
  props: (name, keys) => [
    'Event ',
    code(name),
    ': only these details, ',
    ...codes(keys),
    '.',
  ],
  visitor: 'A visitor code, to count visitors (see “The visitor code” below).',
  referrer: 'The website you came from: its host name only, never the path.',
  country: 'Your country, looked up from your IP address, which is not stored.',
  utm: 'The campaign source of the link you followed.',
  device: 'The class of your device: desktop, mobile or tablet.',
  codeText: (d) => [
    `To count how many different visitors there were, the software computes a code from ${identity(d, 'the user id the application passes', 'your IP address and browser details', ', or else from ')}, combined with a random value that is replaced every day.`,
    'The code is a pseudonym: it contains no name and no address, but within one day the same code stands for the same visitor.',
    'Because the random value changes every day, the code cannot link visits across days. No one is tracked from one day to the next; someone who returns on another day counts as a new visitor.',
  ],
  inMemory: (items, purposes) =>
    `While a request is handled, the software reads ${joined(items, 'and')} only in memory, to ${joined(purposes, 'and')}. It stores none of this.`,
  memoryItem: {
    IP: 'your IP address',
    UA: 'your browser details',
    UID: 'the user id',
  },
  purposeCode: 'compute the code',
  purposeCountry: 'look up the country',
  noCode:
    'In this configuration no visitor code is computed and none is stored, so visitors are not counted.',
  noVisitor: 'No visitor code: visitors are not counted.',
  rawDaysNoCode: (n) => `Single records: ${days(n, 'day', 'days')}.`,
  rawDayCloseNoCode:
    'Single records: until the day ends and day close runs. After that only totals remain.',
  rawDays: (n) => `Single records with the code: ${days(n, 'day', 'days')}.`,
  rawDayClose:
    'Single records with the code: until the day ends and day close runs. After that only totals remain.',
  rawHashSeparately: (n) => [
    `Single records: ${days(n, 'day', 'days')}.`,
    'The code in each record is deleted when the day ends, shortly after midnight UTC.',
  ],
  salt: 'The random value behind the code: deleted when the day ends, shortly after midnight UTC.',
  rollup: (what, months) =>
    months === false
      ? `${what === 'hour' ? 'Hourly' : 'Daily'} totals: not kept.`
      : `${what === 'hour' ? 'Hourly' : 'Daily'} totals: ${days(months, 'month', 'months')}.`,
  figuresText: (d) => [
    d.answers.k.value > 1
      ? `Figures are shown only for groups of at least ${String(d.answers.k.value)} visitors.`
      : 'Figures are shown as totals, whatever the number of visitors behind them.',
    d.answers.per_person_views
      ? 'Some views show data for one person.'
      : 'No view shows data for one person.',
    'Visitors over several days are counted as visitor-days, because a person cannot be linked from one day to the next.',
    'The software stores this data only in this application’s own database and sends it to no one.',
  ],
  noPersonEvents: (names) => [
    'Events that no person causes (',
    ...codes(names),
    ') are recorded without a visitor code and counted exactly.',
  ],
  authorize:
    'Figures are available only to people whom the application authorises.',
  configurationText: (d) => [
    `Zählwerk ${d.software.version}, configuration `,
    code(d.fingerprint),
    '.',
  ],
};

const DE: Words = {
  lang: 'de',
  title: 'Nutzungsanalyse: was gemessen wird',
  intro:
    'Diese Seite beschreibt, was die Software Zählwerk zur Nutzungsanalyse in dieser Anwendung tut. Sie wird aus der Konfiguration der Anwendung erzeugt. Sie beschreibt nur die Software: Zur Rechtsgrundlage oder zu anderen Verarbeitungen des Betreibers sagt sie nichts.',
  recorded: 'Was erfasst wird',
  code: 'Der Besuchercode',
  never: 'Was nie erfasst wird',
  kept: 'Wie lange es gespeichert wird',
  figures: 'Wer die Zahlen sieht',
  operator: 'Betreiber',
  controllerLabel: 'Verantwortlich:',
  contactLabel: 'Kontakt:',
  configuration: 'Konfiguration',
  time: (d) =>
    `Der Zeitpunkt, abgerundet auf ${d.fields.time === 'day' ? 'den Tag' : 'die Stunde'} (UTC).`,
  page: 'Die Seite, die Sie öffnen, als Vorlage ohne Einzelheiten (zum Beispiel /items/:id), nie die Adresse selbst.',
  event: 'Der Name eines Ereignisses, das die Anwendung meldet.',
  props: (name, keys) => [
    'Ereignis ',
    code(name),
    ': nur diese Angaben, ',
    ...codes(keys),
    '.',
  ],
  visitor:
    'Ein Besuchercode, um Besucher zu zählen (siehe „Der Besuchercode“ unten).',
  referrer: 'Die Website, von der Sie kommen: nur der Hostname, nie der Pfad.',
  country:
    'Ihr Land, aus Ihrer IP-Adresse ermittelt, die nicht gespeichert wird.',
  utm: 'Die Kampagnenquelle des Links, dem Sie gefolgt sind.',
  device: 'Die Geräteklasse: Desktop, Mobilgerät oder Tablet.',
  codeText: (d) => [
    `Um zu zählen, wie viele verschiedene Besucher es gab, berechnet die Software einen Code aus ${identity(d, 'der Benutzerkennung, die die Anwendung übergibt', 'Ihrer IP-Adresse und den Angaben Ihres Browsers', ', sonst aus ')}, zusammen mit einem Zufallswert, der jeden Tag ersetzt wird.`,
    'Der Code ist ein Pseudonym: Er enthält keinen Namen und keine Adresse, aber innerhalb eines Tages steht derselbe Code für denselben Besucher.',
    'Weil sich der Zufallswert jeden Tag ändert, kann der Code Besuche nicht über Tage hinweg verknüpfen. Niemand wird von einem Tag zum nächsten verfolgt; wer an einem anderen Tag wiederkommt, zählt als neuer Besucher.',
  ],
  inMemory: (items, purposes) =>
    `Während eine Anfrage bearbeitet wird, liest die Software ${joined(items, 'und')} nur im Arbeitsspeicher, um ${joined(purposes, 'und')}. Nichts davon wird gespeichert.`,
  memoryItem: {
    IP: 'Ihre IP-Adresse',
    UA: 'die Angaben Ihres Browsers',
    UID: 'die Benutzerkennung',
  },
  purposeCode: 'den Code zu berechnen',
  purposeCountry: 'das Land zu ermitteln',
  noCode:
    'In dieser Konfiguration wird kein Besuchercode berechnet und keiner gespeichert; Besucher werden daher nicht gezählt.',
  noVisitor: 'Kein Besuchercode: Besucher werden nicht gezählt.',
  rawDaysNoCode: (n) => `Einzelne Datensätze: ${days(n, 'Tag', 'Tage')}.`,
  rawDayCloseNoCode:
    'Einzelne Datensätze: bis der Tag endet und der Tagesabschluss läuft. Danach bleiben nur Summen.',
  rawDays: (n) =>
    `Einzelne Datensätze mit dem Code: ${days(n, 'Tag', 'Tage')}.`,
  rawDayClose:
    'Einzelne Datensätze mit dem Code: bis der Tag endet und der Tagesabschluss läuft. Danach bleiben nur Summen.',
  rawHashSeparately: (n) => [
    `Einzelne Datensätze: ${days(n, 'Tag', 'Tage')}.`,
    'Der Code in jedem Datensatz wird gelöscht, wenn der Tag vorbei ist, kurz nach Mitternacht UTC.',
  ],
  salt: 'Der Zufallswert hinter dem Code: wird gelöscht, wenn der Tag vorbei ist, kurz nach Mitternacht UTC.',
  rollup: (what, months) =>
    months === false
      ? `${what === 'hour' ? 'Stundensummen' : 'Tagessummen'}: werden nicht gespeichert.`
      : `${what === 'hour' ? 'Stundensummen' : 'Tagessummen'}: ${days(months, 'Monat', 'Monate')}.`,
  figuresText: (d) => [
    d.answers.k.value > 1
      ? `Zahlen werden nur für Gruppen von mindestens ${String(d.answers.k.value)} Besuchern angezeigt.`
      : 'Zahlen werden als Summen angezeigt, unabhängig von der Zahl der Besucher dahinter.',
    d.answers.per_person_views
      ? 'Einige Ansichten zeigen Daten zu einer einzelnen Person.'
      : 'Keine Ansicht zeigt Daten zu einer einzelnen Person.',
    'Besucher über mehrere Tage werden als Besuchertage gezählt, weil eine Person nicht von einem Tag zum nächsten verknüpft werden kann.',
    'Die Software speichert diese Daten nur in der eigenen Datenbank dieser Anwendung und gibt sie an niemanden weiter.',
  ],
  noPersonEvents: (names) => [
    'Ereignisse, die keine Person auslöst (',
    ...codes(names),
    '), werden ohne Besuchercode erfasst und genau gezählt.',
  ],
  authorize:
    'Zahlen sind nur für Personen abrufbar, die die Anwendung dazu berechtigt.',
  configurationText: (d) => [
    `Zählwerk ${d.software.version}, Konfiguration `,
    code(d.fingerprint),
    '.',
  ],
};

const WORDS: Record<PrivacyLocale, Words> = { en: EN, de: DE };

const list = (items: readonly Part[][]) =>
  items.length === 0
    ? ''
    : `<ul>\n${items.map((i) => `<li>${inline(i)}</li>`).join('\n')}\n</ul>`;

function section(s: Section): string {
  return [
    `<h2>${escapeHtml(s.heading)}</h2>`,
    ...(s.paragraphs ?? []).map((p) => `<p>${inline(p)}</p>`),
    list(s.items ?? []),
  ]
    .filter((x) => x !== '')
    .join('\n');
}

const pages = (d: D) =>
  d.page_views.server !== 'none' || d.page_views.collector.enabled;

/**
 * Renders the privacy page as one HTML document, from the description only
 * (spec "Privacy page"). No script, no inline style, no external file; every
 * value is escaped. The operator's `controller` and `contact` are shown when
 * given; the software states nothing about the legal position.
 */
export function renderPrivacyPage(
  description: ComplianceDescription,
  options: PrivacyPageOptions,
): string {
  const { locale, controller, contact } = options;
  if (!PRIVACY_LOCALES.includes(locale))
    throw new TypeError(
      `renderPrivacyPage: locale must be one of ${PRIVACY_LOCALES.join(', ')}`,
    );
  const problem = operatorProblem({ controller, contact });
  if (problem !== undefined)
    throw new TypeError(
      `renderPrivacyPage: ${problem.field} ${problem.detail}`,
    );
  const d = description;
  const w = WORDS[locale];
  const plain = (s: string): Part[] => [s];
  // No allowed identity source (for example `user_id` without `identify`):
  // no hash can be computed, so events carry no visitor.
  const noCode = d.visitor.identity.length === 0;
  const has = (src: string) =>
    (d.visitor.identity as readonly string[]).includes(src);
  const inMemory = [
    ...(has('ip_ua') || d.fields.country ? ['IP'] : []),
    ...(has('ip_ua') ? ['UA'] : []),
    ...(has('user_id') ? ['UID'] : []),
  ];
  const stored = ((): string[] => {
    const r = d.retention;
    if (noCode)
      return [
        r.raw_events === 'day_close'
          ? w.rawDayCloseNoCode
          : w.rawDaysNoCode(r.raw_events.days),
      ];
    if (r.raw_events === 'day_close') return [w.rawDayClose];
    return d.visitor.hash_kept === 'until_day_close'
      ? w.rawHashSeparately(r.raw_events.days)
      : [w.rawDays(r.raw_events.days)];
  })();
  const propLines = Object.entries(d.events.props)
    .filter(([, keys]) => keys.length > 0)
    .map(([name, keys]) => w.props(name, keys));

  const sections: Section[] = [
    {
      heading: w.recorded,
      items: [
        plain(w.time(d)),
        ...(pages(d) ? [plain(w.page)] : []),
        plain(w.event),
        ...propLines,
        plain(noCode ? w.noVisitor : w.visitor),
        ...(d.fields.referrer_host ? [plain(w.referrer)] : []),
        ...(d.fields.country ? [plain(w.country)] : []),
        ...(d.fields.utm_source ? [plain(w.utm)] : []),
        plain(w.device),
      ],
    },
    {
      heading: w.code,
      paragraphs: [
        ...(noCode ? [w.noCode] : w.codeText(d)),
        ...(inMemory.length === 0
          ? []
          : [
              w.inMemory(
                inMemory.map((i) => w.memoryItem[i] ?? i),
                [
                  ...(noCode ? [] : [w.purposeCode]),
                  ...(d.fields.country ? [w.purposeCountry] : []),
                ],
              ),
            ]),
      ].map(plain),
    },
    {
      heading: w.never,
      items: d.never_recorded.map((n) =>
        plain(ANNEX_WORDS[locale].never[n] ?? n),
      ),
    },
    {
      heading: w.kept,
      items: [
        ...stored.map(plain),
        ...(noCode ? [] : [plain(w.salt)]),
        plain(w.rollup('hour', d.retention.rollup_hour_months)),
        plain(w.rollup('day', d.retention.rollup_day_months)),
      ],
    },
    {
      heading: w.figures,
      items: [
        plain(w.authorize),
        ...w.figuresText(d).map(plain),
        ...(d.events.without_person === undefined
          ? []
          : [w.noPersonEvents(d.events.without_person)]),
      ],
    },
  ];

  const operator: Part[][] = [
    ...(controller === undefined
      ? []
      : [[`${w.controllerLabel} ${controller}`]]),
    ...(contact === undefined
      ? []
      : [
          [
            `${w.contactLabel} `,
            { link: contact, text: contact.replace(/^mailto:/, '') },
          ],
        ]),
  ];
  if (operator.length > 0)
    sections.push({ heading: w.operator, items: operator });
  return page(w, d, sections);
}

function page(w: Words, d: D, sections: Section[]): string {
  return (
    [
      '<!doctype html>',
      `<html lang="${w.lang}">`,
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<meta name="color-scheme" content="light dark">',
      `<title>${escapeHtml(w.title)}</title>`,
      '</head>',
      '<body>',
      '<main>',
      `<h1>${escapeHtml(w.title)}</h1>`,
      `<p>${escapeHtml(w.intro)}</p>`,
      ...sections.map(section),
      `<h2>${escapeHtml(w.configuration)}</h2>`,
      `<p>${inline(w.configurationText(d))}</p>`,
      '</main>',
      '</body>',
      '</html>',
    ].join('\n') + '\n'
  );
}

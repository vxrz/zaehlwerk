import type { ComplianceDescription } from './describe.js';
import { ANNEX_WORDS, bullets, code, list, noPerson } from './render.js';
import type { BaseLocale } from './render.js';

type D = ComplianceDescription;

/** What the documents of the `eu` pack say in one locale (decision 0012). */
interface EuWords {
  months: (n: number) => string;
  days: (n: number) => string;
  identity: (d: D) => string;
  /** The first line of retention: single events and their hash. */
  rawEvents: (d: D) => string;
  /** A never-recorded item as it reads inside a sentence. */
  inSentence: (s: string) => string;
  record: {
    title: string;
    intro: string;
    headings: [string, string, string, string, string, string, string, string];
    controller: string;
    purpose: (d: D) => string[];
    subjects: (d: D) => string[];
    recipients: string[];
    transfers: string[];
    measures: (d: D) => string[];
  };
  policy: {
    title: string;
    intro: (d: D) => string;
    heading: string;
    paragraphs: (d: D) => [string, string][];
  };
}

const pages = (d: D) =>
  d.page_views.server !== 'none' || d.page_views.collector.enabled;
const anyProps = (d: D) =>
  Object.values(d.events.props).some((keys) => keys.length > 0);
const has = (d: D, s: 'user_id' | 'ip_ua') => d.visitor.identity.includes(s);
const never = (d: D, w: EuWords, locale: BaseLocale) =>
  d.never_recorded
    .map((n) => w.inSentence(ANNEX_WORDS[locale].never[n] ?? n))
    .join('; ');

/** Single events in the privacy policy, where the visitor hash is "the code". */
const policyRawEn = (d: D) =>
  d.retention.raw_events === 'day_close'
    ? 'Single records with the code: until shortly after midnight UTC. After that only totals remain.'
    : d.visitor.hash_kept === 'with_raw_events'
      ? `Single records with the code: ${EN.days(d.retention.raw_events.days)}.`
      : `Single records: ${EN.days(d.retention.raw_events.days)}; the code is deleted after the day ends.`;

const policyRawDe = (d: D) =>
  d.retention.raw_events === 'day_close'
    ? 'Einzelne Datensätze mit dem Code: bis kurz nach Mitternacht UTC. Danach bleiben nur Summen.'
    : d.visitor.hash_kept === 'with_raw_events'
      ? `Einzelne Datensätze mit dem Code: ${DE.days(d.retention.raw_events.days)}.`
      : `Einzelne Datensätze: ${DE.days(d.retention.raw_events.days)}; der Code wird gelöscht, wenn der Tag vorbei ist.`;

const EN: EuWords = {
  months: (n) => `${String(n)} ${n === 1 ? 'month' : 'months'}`,
  days: (n) => `${String(n)} ${n === 1 ? 'day' : 'days'}`,
  identity: (d) =>
    d.visitor.identity
      .map((s) =>
        s === 'user_id'
          ? 'the user id the application passes'
          : 'the IP address and user agent',
      )
      .join(', or else from '),
  rawEvents: (d) =>
    d.retention.raw_events !== 'day_close' &&
    d.visitor.hash_kept === 'until_day_close'
      ? `Single events: ${EN.days(d.retention.raw_events.days)}. Their visitor hash is deleted at day close.`
      : (ANNEX_WORDS.en.retention(d)[0] ?? ''),
  inSentence: (s) =>
    /^[A-Z][a-z]/.test(s) ? `${s.charAt(0).toLowerCase()}${s.slice(1)}` : s,
  record: {
    title: 'Record of processing activities: usage analytics',
    intro:
      'This entry describes the processing by the usage analytics software Zählwerk in the configuration named under 8, under the headings of Art. 30(1) GDPR. It is generated from that configuration. Parts in italics depend on the operator, who fills them in. It describes the software, not the legal position: the legal assessment stays with the parties.',
    headings: [
      '1. Controller',
      '2. Purposes of the processing',
      '3. Categories of data subjects and of personal data',
      '4. Recipients',
      '5. Transfers to third countries',
      '6. Time limits for erasure',
      '7. Technical and organisational measures',
      '8. Configuration',
    ],
    controller:
      '_Name and contact details of the controller, of any joint controller or representative, and of the data protection officer: to be filled in by the operator._',
    purpose: (d) => [
      '_Purpose: to be filled in by the operator._',
      `Usage statistics of the application ${code(d.app)}: ${pages(d) ? 'page views by route template and ' : ''}events by name, as figures. Section 7 describes their limits.`,
      ANNEX_WORDS.en.limits(d)[0] ?? '',
      '_Legal basis, and for a legitimate interest the interest pursued: to be filled in by the operator._',
    ],
    subjects: (d) => [
      'Data subjects: visitors, the people whose page views and events the application records.',
      ...(d.access.access_log.enabled
        ? [
            'Data subjects: the people who ask for figures, as far as the access log records them.',
          ]
        : []),
      `Stored for each page view or event: the time, truncated to the ${d.fields.time} (UTC); the route template of a page (for example \`/items/:id\`) or the name of an event; the allowed event properties; the visitor hash${d.fields.referrer_host ? '; the host name of the referring site' : ''}${d.fields.country ? '; the country' : ''}; the device class (desktop, mobile or tablet).`,
      ...ANNEX_WORDS.en.events(d),
      `Read only in memory when a request is recorded, never stored: the IP address${has(d, 'user_id') ? ', the user agent and the user id the application passes' : ' and the user agent'}. They serve to compute the visitor hash${d.fields.country ? ', the device class and the country' : ' and the device class'}, and to recognise bots.`,
      ...(noPerson(d).length > 0
        ? [
            `Events with no person behind them (${list(noPerson(d))}) are recorded without reading the request: no IP address, user agent or user id.`,
          ]
        : []),
      'Property values are passed by the application; the operator makes sure they contain no personal data.',
      ...(d.access.access_log.enabled
        ? [
            'Of the people who ask for figures, the access log holds the id the application passes (or `anonymous`), the time and the question as asked, never the answer.',
          ]
        : []),
    ],
    recipients: [
      "Zählwerk stores the data only in the application's own database and sends it to no one.",
      "Figures are shown to the people the application's authorisation check lets through.",
      '_Other recipients, for example a hosting provider or other processors: to be filled in by the operator._',
    ],
    transfers: [
      'Zählwerk transfers no data itself.',
      '_Transfers that follow from where the application and its database are hosted: to be filled in by the operator._',
    ],
    measures: (d) => [
      `Pseudonymisation: the visitor hash is computed from ${EN.identity(d)}, salted with a random value that is replaced every day. The salt is deleted at day close, so a person cannot be linked across days.`,
      `Data minimisation: never recorded are ${never(d, EN, 'en')}.`,
      "Nothing is stored on the visitor's device: no cookies and no local storage.",
      `Smallest time unit in any answer: one ${d.answers.time_resolution}. No view shows data for one person.`,
      d.answers.k.value > 1
        ? `Rows for fewer than ${String(d.answers.k.value)} distinct visitors are ${d.answers.rows_below_k === 'left_out' ? 'left out' : 'shown without numbers'}, and so is a further row where a hidden one could be worked out from the others in the same evaluation.${noPerson(d).length > 0 ? ' Events with no person behind them are counted exactly.' : ''}`
        : 'Figures are shown whatever the size of the group (k = 1).',
      "Every request for data passes the application's authorisation check before it is answered.",
      d.access.access_log.enabled
        ? `Every question that passes the check is logged, whether it is answered or refused${d.access.access_log.required ? '; the profile does not allow turning this off' : ''}.`
        : 'No access log is kept.',
      '_Further measures of the operator, for example for the database, backups and access to the servers: to be filled in by the operator._',
    ],
  },
  policy: {
    title: 'Privacy policy: usage analytics',
    intro: (d) =>
      `_This is a section for the privacy policy of the application ${code(d.app)}. It is generated from the configuration with the fingerprint ${code(d.fingerprint)} and describes what the software Zählwerk does in it. The operator fills in the parts in italics and checks the whole policy: the legal assessment stays with the operator._`,
    heading: 'Usage analytics',
    paragraphs: (d) => [
      [
        'Purpose',
        'We count how our application is used, in order to _purpose: to be filled in by the operator_. For this we use the software Zählwerk, which runs inside our application and stores its data only in our own database.',
      ],
      [
        'What we record',
        `When you ${pages(d) ? 'open a page or ' : ''}use a function we count as an event, we record the time, truncated to the ${d.fields.time}; ${pages(d) ? 'the page as a template without its details (for example `/items/:id`) or ' : ''}the name of the event${anyProps(d) ? ' with a few fixed details' : ''}${d.fields.referrer_host ? '; the website you came from (its host name only)' : ''}${d.fields.country ? '; your country' : ''}; and the class of your device (desktop, mobile or tablet).`,
      ],
      [
        'How visitors are counted',
        `To count distinct visitors, we compute a pseudonymous code, a hash of ${d.visitor.identity.map((s) => (s === 'user_id' ? 'your user id, where our application passes one' : 'your IP address and browser details')).join(', or else of ')}, combined with a random value that is replaced every day. Within one day the same code stands for the same visitor; it cannot link your visits across days${d.visitor.hash_kept === 'until_day_close' ? ' and is deleted after the day ends' : ''}. Your IP address is not stored.`,
      ],
      [
        'What we never record',
        `We never store ${never(d, EN, 'en')}. Your IP address and browser details are used only in memory, for the steps above.`,
      ],
      [
        'Your device',
        'We store nothing on your device for this: no cookies and no local storage.',
      ],
      [
        'Evaluation',
        d.answers.k.value > 1
          ? `Figures are shown only for groups of at least ${String(d.answers.k.value)} visitors${noPerson(d).length > 0 ? ', except for events no person causes' : ''}. No evaluation shows data for one person.`
          : 'Evaluations show totals; none shows data for one person. Totals are shown whatever the number of visitors behind them.',
      ],
      [
        'How long we keep it',
        [
          policyRawEn(d),
          d.retention.rollup_hour_months === false
            ? ''
            : `Hourly totals: ${EN.months(d.retention.rollup_hour_months)}.`,
          d.retention.rollup_day_months === false
            ? ''
            : `Daily totals: ${EN.months(d.retention.rollup_day_months)}.`,
        ]
          .filter((s) => s !== '')
          .join(' '),
      ],
      [
        'Recipients',
        'Zählwerk sends this data to no one, including the provider of the software. _Other recipients, for example our hosting provider, and transfers to third countries: to be filled in by the operator._',
      ],
      [
        'Legal basis',
        '_Legal basis, and for a legitimate interest the interest pursued: to be filled in by the operator._',
      ],
      [
        'Your rights',
        '_Your rights, or where this privacy policy describes them: to be filled in by the operator._',
      ],
    ],
  },
};

const DE: EuWords = {
  months: (n) => `${String(n)} ${n === 1 ? 'Monat' : 'Monate'}`,
  days: (n) => `${String(n)} ${n === 1 ? 'Tag' : 'Tage'}`,
  identity: (d) =>
    d.visitor.identity
      .map((s) =>
        s === 'user_id'
          ? 'der Benutzerkennung, die die Anwendung übergibt'
          : 'IP-Adresse und User-Agent',
      )
      .join(', sonst aus '),
  rawEvents: (d) =>
    d.retention.raw_events !== 'day_close' &&
    d.visitor.hash_kept === 'until_day_close'
      ? `Einzelne Ereignisse: ${DE.days(d.retention.raw_events.days)}. Ihr Besucher-Hashwert wird beim Tagesabschluss gelöscht.`
      : (ANNEX_WORDS.de.retention(d)[0] ?? ''),
  inSentence: (s) => s.replace(/^(Vollständige|Die) /, (m) => m.toLowerCase()),
  record: {
    title: 'Verzeichnis von Verarbeitungstätigkeiten: Nutzungsanalyse',
    intro:
      'Dieser Eintrag beschreibt die Verarbeitung durch die Software Zählwerk zur Nutzungsanalyse in der unter 8. genannten Konfiguration, gegliedert nach Art. 30 Abs. 1 DSGVO. Er wird aus dieser Konfiguration erzeugt. Kursiv gesetzte Teile hängen vom Betreiber ab, der sie ausfüllt. Er beschreibt die Software, nicht die Rechtslage: Die rechtliche Bewertung bleibt bei den Parteien.',
    headings: [
      '1. Verantwortlicher',
      '2. Zwecke der Verarbeitung',
      '3. Kategorien betroffener Personen und personenbezogener Daten',
      '4. Empfänger',
      '5. Übermittlungen in Drittländer',
      '6. Fristen für die Löschung',
      '7. Technische und organisatorische Maßnahmen',
      '8. Konfiguration',
    ],
    controller:
      '_Name und Kontaktdaten des Verantwortlichen, gegebenenfalls des gemeinsam Verantwortlichen oder Vertreters, und des Datenschutzbeauftragten: vom Betreiber zu ergänzen._',
    purpose: (d) => [
      '_Zweck: vom Betreiber zu ergänzen._',
      `Nutzungsstatistik der Anwendung ${code(d.app)}: ${pages(d) ? 'Seitenaufrufe nach Routenvorlage und ' : ''}Ereignisse nach Name, als Zahlen. Abschnitt 7 beschreibt ihre Grenzen.`,
      ANNEX_WORDS.de.limits(d)[0] ?? '',
      '_Rechtsgrundlage, bei einem berechtigten Interesse auch dieses Interesse: vom Betreiber zu ergänzen._',
    ],
    subjects: (d) => [
      'Betroffene Personen: Besucher, also die Personen, deren Seitenaufrufe und Ereignisse die Anwendung erfasst.',
      ...(d.access.access_log.enabled
        ? [
            'Betroffene Personen: die Personen, die Zahlen abfragen, soweit das Zugriffsprotokoll sie erfasst.',
          ]
        : []),
      `Gespeichert für jeden Seitenaufruf und jedes Ereignis: der Zeitpunkt, gekürzt auf ${d.fields.time === 'day' ? 'den Tag' : 'die Stunde'} (UTC); die Routenvorlage einer Seite (zum Beispiel \`/items/:id\`) oder der Name eines Ereignisses; die erlaubten Eigenschaften des Ereignisses; der Besucher-Hashwert${d.fields.referrer_host ? '; der Hostname der verweisenden Website' : ''}${d.fields.country ? '; das Land' : ''}; die Geräteklasse (Desktop, Mobilgerät oder Tablet).`,
      ...ANNEX_WORDS.de.events(d),
      `Nur im Arbeitsspeicher gelesen, wenn eine Anfrage erfasst wird, nie gespeichert: die IP-Adresse${has(d, 'user_id') ? ', der User-Agent und die Benutzerkennung, die die Anwendung übergibt' : ' und der User-Agent'}. Sie dienen dazu, den Besucher-Hashwert${d.fields.country ? ', die Geräteklasse und das Land' : ' und die Geräteklasse'} zu bestimmen und Bots zu erkennen.`,
      ...(noPerson(d).length > 0
        ? [
            `Ereignisse ohne Person dahinter (${list(noPerson(d))}) werden erfasst, ohne die Anfrage zu lesen: keine IP-Adresse, kein User-Agent, keine Benutzerkennung.`,
          ]
        : []),
      'Werte von Eigenschaften übergibt die Anwendung; der Betreiber stellt sicher, dass sie keine personenbezogenen Daten enthalten.',
      ...(d.access.access_log.enabled
        ? [
            'Von den Personen, die Zahlen abfragen, enthält das Zugriffsprotokoll die Kennung, die die Anwendung übergibt (oder `anonymous`), den Zeitpunkt und die Abfrage wie gestellt, nie die Antwort.',
          ]
        : []),
    ],
    recipients: [
      'Zählwerk speichert die Daten nur in der eigenen Datenbank der Anwendung und übermittelt sie an niemanden.',
      'Zahlen sehen die Personen, die die Berechtigungsprüfung der Anwendung zulässt.',
      '_Weitere Empfänger, zum Beispiel ein Hosting-Anbieter oder andere Auftragsverarbeiter: vom Betreiber zu ergänzen._',
    ],
    transfers: [
      'Zählwerk selbst übermittelt keine Daten.',
      '_Übermittlungen, die sich aus dem Ort ergeben, an dem Anwendung und Datenbank betrieben werden: vom Betreiber zu ergänzen._',
    ],
    measures: (d) => [
      `Pseudonymisierung: Der Besucher-Hashwert wird aus ${DE.identity(d)} berechnet, mit einem Zufallswert, der jeden Tag ersetzt wird. Der Zufallswert wird beim Tagesabschluss gelöscht, sodass eine Person nicht über Tage hinweg verknüpft werden kann.`,
      `Datenminimierung: nie erfasst werden ${never(d, DE, 'de')}.`,
      'Auf dem Gerät der Besucher wird nichts gespeichert: keine Cookies und kein lokaler Speicher.',
      `Kleinste Zeiteinheit einer Antwort: ${d.answers.time_resolution === 'day' ? 'ein Tag' : 'eine Stunde'}. Keine Ansicht zeigt Daten zu einer einzelnen Person.`,
      d.answers.k.value > 1
        ? `Zeilen mit weniger als ${String(d.answers.k.value)} verschiedenen Besuchern werden ${d.answers.rows_below_k === 'left_out' ? 'weggelassen' : 'ohne Zahlen angezeigt'}, ebenso eine weitere Zeile, wenn sich eine verborgene aus den übrigen derselben Auswertung errechnen ließe.${noPerson(d).length > 0 ? ' Ereignisse ohne Person dahinter werden genau gezählt.' : ''}`
        : 'Zahlen werden unabhängig von der Größe der Gruppe angezeigt (k = 1).',
      'Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie beantwortet wird.',
      d.access.access_log.enabled
        ? `Jede Abfrage, die die Prüfung passiert, wird protokolliert, ob sie beantwortet oder abgelehnt wird${d.access.access_log.required ? '; das Profil erlaubt nicht, dies abzuschalten' : ''}.`
        : 'Es wird kein Zugriffsprotokoll geführt.',
      '_Weitere Maßnahmen des Betreibers, zum Beispiel für Datenbank, Sicherungen und den Zugang zu den Servern: vom Betreiber zu ergänzen._',
    ],
  },
  policy: {
    title: 'Datenschutzerklärung: Nutzungsanalyse',
    intro: (d) =>
      `_Dies ist ein Abschnitt für die Datenschutzerklärung der Anwendung ${code(d.app)}. Er wird aus der Konfiguration mit dem Fingerprint ${code(d.fingerprint)} erzeugt und beschreibt, was die Software Zählwerk darin tut. Der Betreiber füllt die kursiv gesetzten Teile aus und prüft die gesamte Erklärung: Die rechtliche Bewertung bleibt beim Betreiber._`,
    heading: 'Nutzungsanalyse',
    paragraphs: (d) => [
      [
        'Zweck',
        'Wir zählen, wie unsere Anwendung genutzt wird, um _Zweck: vom Betreiber zu ergänzen_. Dafür setzen wir die Software Zählwerk ein, die in unserer Anwendung läuft und ihre Daten nur in unserer eigenen Datenbank speichert.',
      ],
      [
        'Was wir erfassen',
        `Wenn Sie ${pages(d) ? 'eine Seite öffnen oder ' : ''}eine Funktion nutzen, die wir als Ereignis zählen, erfassen wir den Zeitpunkt, gekürzt auf ${d.fields.time === 'day' ? 'den Tag' : 'die Stunde'}; ${pages(d) ? 'die Seite als Vorlage ohne ihre Einzelheiten (zum Beispiel `/items/:id`) oder ' : ''}den Namen des Ereignisses${anyProps(d) ? ' mit wenigen festgelegten Angaben' : ''}${d.fields.referrer_host ? '; die Website, von der Sie kommen (nur ihren Hostnamen)' : ''}${d.fields.country ? '; Ihr Land' : ''}; und die Klasse Ihres Geräts (Desktop, Mobilgerät oder Tablet).`,
      ],
      [
        'Wie Besucher gezählt werden',
        `Um verschiedene Besucher zu zählen, berechnen wir einen pseudonymen Code, einen Hashwert aus ${d.visitor.identity.map((s) => (s === 'user_id' ? 'Ihrer Benutzerkennung, wenn unsere Anwendung eine übergibt' : 'Ihrer IP-Adresse und den Angaben Ihres Browsers')).join(', sonst aus ')}, zusammen mit einem Zufallswert, der jeden Tag ersetzt wird. Innerhalb eines Tages steht derselbe Code für denselben Besucher; über Tage hinweg kann er Ihre Besuche nicht verknüpfen${d.visitor.hash_kept === 'until_day_close' ? ' und wird gelöscht, wenn der Tag vorbei ist' : ''}. Ihre IP-Adresse wird nicht gespeichert.`,
      ],
      [
        'Was wir nie erfassen',
        `Wir speichern nie: ${never(d, DE, 'de')}. Ihre IP-Adresse und die Angaben Ihres Browsers werden nur im Arbeitsspeicher verwendet, für die genannten Schritte.`,
      ],
      [
        'Ihr Gerät',
        'Wir speichern dafür nichts auf Ihrem Gerät: keine Cookies und keinen lokalen Speicher.',
      ],
      [
        'Auswertung',
        d.answers.k.value > 1
          ? `Zahlen werden nur für Gruppen von mindestens ${String(d.answers.k.value)} Besuchern angezeigt${noPerson(d).length > 0 ? ', außer bei Ereignissen, die keine Person auslöst' : ''}. Keine Auswertung zeigt Daten zu einer einzelnen Person.`
          : 'Auswertungen zeigen Summen; keine zeigt Daten zu einer einzelnen Person. Summen werden unabhängig von der Zahl der Besucher dahinter angezeigt.',
      ],
      [
        'Wie lange wir speichern',
        [
          policyRawDe(d),
          d.retention.rollup_hour_months === false
            ? ''
            : `Stündliche Summen: ${DE.months(d.retention.rollup_hour_months)}.`,
          d.retention.rollup_day_months === false
            ? ''
            : `Tägliche Summen: ${DE.months(d.retention.rollup_day_months)}.`,
        ]
          .filter((s) => s !== '')
          .join(' '),
      ],
      [
        'Empfänger',
        'Zählwerk übermittelt diese Daten an niemanden, auch nicht an den Anbieter der Software. _Weitere Empfänger, zum Beispiel unser Hosting-Anbieter, und Übermittlungen in Drittländer: vom Betreiber zu ergänzen._',
      ],
      [
        'Rechtsgrundlage',
        '_Rechtsgrundlage, bei einem berechtigten Interesse auch dieses Interesse: vom Betreiber zu ergänzen._',
      ],
      [
        'Ihre Rechte',
        '_Ihre Rechte, oder wo diese Datenschutzerklärung sie beschreibt: vom Betreiber zu ergänzen._',
      ],
    ],
  },
};

const WORDS: Record<BaseLocale, EuWords> = { en: EN, de: DE };

/** What a jurisdiction changes in the record entry: the frame, not the facts. */
export interface RecordFrame {
  title: string;
  intro: string;
  headings: EuWords['record']['headings'];
  /** Replaces the transfers section, for a law that words it differently. */
  transfers?: string[];
}

/** What a jurisdiction changes in the policy section. */
export interface PolicyFrame {
  title?: string;
  intro?: (d: D) => string;
  /** Edits the paragraphs (label, text) of the section. */
  paragraphs?: (ps: [string, string][]) => [string, string][];
}

/** The entry for the record of processing activities (Art. 30(1) GDPR). */
export function renderRecordOfProcessing(
  d: D,
  locale: BaseLocale,
  frame?: RecordFrame,
): string {
  const w = WORDS[locale];
  const r = w.record;
  const [h1, h2, h3, h4, h5, h6, h7, h8] = frame?.headings ?? r.headings;
  const retention = [
    w.rawEvents(d),
    ...ANNEX_WORDS[locale].retention(d).slice(1),
  ];
  return (
    [
      `# ${frame?.title ?? r.title}`,
      frame?.intro ?? r.intro,
      `## ${h1}`,
      r.controller,
      `## ${h2}`,
      bullets(r.purpose(d)),
      `## ${h3}`,
      bullets(r.subjects(d)),
      `## ${h4}`,
      bullets(r.recipients),
      `## ${h5}`,
      bullets(frame?.transfers ?? r.transfers),
      `## ${h6}`,
      bullets(retention),
      `## ${h7}`,
      bullets(r.measures(d)),
      `## ${h8}`,
      bullets(ANNEX_WORDS[locale].fingerprint(d)),
    ].join('\n\n') + '\n'
  );
}

/** The section on usage analytics for the privacy policy (Art. 13 GDPR). */
export function renderPrivacyPolicy(
  d: D,
  locale: BaseLocale,
  frame?: PolicyFrame,
): string {
  const p = WORDS[locale].policy;
  const paragraphs = p.paragraphs(d);
  return (
    [
      `# ${frame?.title ?? p.title}`,
      (frame?.intro ?? p.intro)(d),
      `## ${p.heading}`,
      ...(frame?.paragraphs?.(paragraphs) ?? paragraphs).map(
        ([label, text]) => `**${label}.** ${text}`,
      ),
    ].join('\n\n') + '\n'
  );
}

/** The default frame of the `eu` documents, for a pack to adapt. */
export function euDefaults(locale: BaseLocale): {
  record: RecordFrame;
  policyIntro: (d: D) => string;
} {
  const { record, policy } = WORDS[locale];
  return {
    record: {
      title: record.title,
      intro: record.intro,
      headings: record.headings,
    },
    policyIntro: policy.intro,
  };
}

import type { ComplianceDescription } from './describe.js';

export type ComplianceLocale = 'en' | 'de';

type D = ComplianceDescription;

/** Everything a locale says; each sentence reads one field of the description. */
interface Words {
  title: string;
  intro: string;
  headings: [string, string, string, string, string, string, string];
  purpose: string;
  limits: (d: D) => string[];
  pageViewsLabel: string;
  eventsLabel: string;
  yes: string;
  no: string;
  fields: (d: D) => [string, boolean, string][];
  pageViews: (d: D) => string[];
  events: (d: D) => string[];
  never: Record<string, string>;
  hostValues: string;
  withoutPerson: string;
  retention: (d: D) => string[];
  answers: (d: D) => string[];
  access: (d: D) => string[];
  fingerprint: (d: D) => string[];
}

const code = (s: string) => `\`${s}\``;
const plural = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;
const list = (items: readonly string[]) => items.map(code).join(', ');
const noPerson = (d: D) => d.events.without_person ?? [];

/** One goal as words: `id` (page `/x`) or `id` (event `e` with `k` = `v`). */
const goalWords =
  (page: string, event: string, withProp: string) =>
  ([id, g]: [string, NonNullable<D['goals']>[string]]) => {
    if ('route' in g) return `${code(id)} (${page} ${code(g.route)})`;
    const prop = Object.entries(g.prop ?? {})[0];
    return `${code(id)} (${event} ${code(g.event)}${prop === undefined ? '' : ` ${withProp} ${code(prop[0])} = ${code(prop[1])}`})`;
  };

const funnelWords = (d: D) =>
  Object.entries(d.funnels?.steps ?? {})
    .map(([id, steps]) => `${code(id)} (${steps.map(code).join(' → ')})`)
    .join(', ');

const EN: Words = {
  title: 'Usage analytics: description of the processing',
  intro:
    'This document describes how the usage analytics software Zählwerk behaves in the configuration named under 7. It is generated from that configuration. It describes the software, not the legal position: the legal assessment stays with the parties.',
  headings: [
    '1. Purpose and limits',
    '2. Data recorded',
    '3. Data never recorded',
    '4. Retention and deletion',
    '5. Evaluation and k-anonymity',
    '6. Access and logging',
    '7. Configuration',
  ],
  purpose: '_Purpose: to be filled in by the operator._',
  limits: (d) => [
    `Profile ${code(d.profile.id)} (${d.profile.for}).${d.profile.custom === true ? ` The operator defined this profile${d.profile.extends === undefined ? '' : `, based on ${code(d.profile.extends)}`}; its rules are listed in this document.` : ''} A setting that would weaken it is refused when the application starts.`,
    d.answers.per_person_views
      ? 'Some views show data for one person.'
      : 'No view shows data for one person.',
    d.answers.k.value > 1
      ? `No evaluation shows a figure for a group of fewer than ${String(d.answers.k.value)} distinct visitors (for the limits of this, see 5).${noPerson(d).length > 0 ? ' Events with no person behind them are the exception (see 2 and 5).' : ''}`
      : 'Figures are shown whatever the size of the group (k = 1).',
  ],
  pageViewsLabel: '**Page views**',
  eventsLabel: '**Events**',
  yes: 'recorded',
  no: 'not recorded',
  fields: (d) => [
    [
      'Time',
      true,
      `Truncated to the ${d.fields.time === 'day' ? 'day' : 'hour'} (UTC)`,
    ],
    [
      'Page or event',
      true,
      'The route template of a page (for example `/items/:id`), or the name of an event',
    ],
    [
      'Event properties',
      true,
      'Only the allowed keys listed below; values are short texts, numbers or yes/no',
    ],
    [
      'Visitor',
      true,
      `A hash of ${d.visitor.identity.map((s) => (s === 'user_id' ? 'the user id passed by the application' : 'IP address and user agent')).join(', or else ')}, salted with a random value that is replaced every day; it cannot link a person across days`,
    ],
    ['Referrer', d.fields.referrer_host, 'The host name only, never the path'],
    [
      'Country',
      d.fields.country,
      'Looked up from the IP address by a function of the application',
    ],
    [
      'Device class',
      d.fields.device_class,
      'Desktop, mobile or tablet, from the user agent; no browser versions',
    ],
  ],
  pageViews: (d) => [
    `Server page views: ${{ html: 'responses that are HTML pages', all: 'every request that matches a route', none: 'none', host_rule: 'requests the application selects' }[d.page_views.server]}. Requests from known bots, recognised by their user agent, are not recorded as page views.`,
    ...(d.page_views.excluded_routes.length > 0
      ? [`Never recorded: ${list(d.page_views.excluded_routes)}.`]
      : []),
    d.page_views.collector.enabled
      ? `Page views from the browser: on, ${d.page_views.collector.routes === 'host_rule' ? 'for routes the application accepts' : d.page_views.collector.routes === 'any' ? 'for any route template' : (d.page_views.collector.routes ?? []).length === 0 ? 'for no route' : `only for these routes: ${list(d.page_views.collector.routes ?? [])}`}.`
      : 'Page views from the browser: off.',
  ],
  events: (d) => [
    ...(d.events.declared.length === 0
      ? ['No events are declared.']
      : d.events.declared.map(
          (n) =>
            `Event ${code(n)}: ${noPerson(d).includes(n) ? 'no person behind it, so recorded without a visitor; ' : ''}${(d.events.props[n] ?? []).length > 0 ? `properties ${list(d.events.props[n] ?? [])}` : 'no properties'}.`,
        )),
    'An event name the application sends that is not declared is recorded without properties.',
  ],
  never: {
    full_urls: 'Full addresses (URLs) of pages',
    query_strings: 'Query strings',
    ip_addresses: 'IP addresses',
    user_agents: 'User agents (browser and system details)',
    visitor_user_ids:
      'User ids or names of visitors (a user id is only used for the daily hash)',
    cookies_or_device_storage: 'Cookies or anything else stored on the device',
    referrer_host: 'The referring site',
    utm_source: 'Campaign parameters (UTM)',
    country: 'Country',
  },
  hostValues:
    'Property values are passed by the application. The operator makes sure they contain no personal data. Any property not listed under 2 is dropped when it arrives.',
  withoutPerson:
    'The operator declares which events have no person behind them (marked under 2) and makes sure that no person causes them. Such an event is recorded without reading the request: no IP address, user agent or user id.',
  retention: (d) => [
    d.retention.raw_events === 'day_close'
      ? 'Single events with their visitor hash: until day close, shortly after midnight UTC. After that only daily figures remain.'
      : `Single events with their visitor hash: ${plural(d.retention.raw_events.days, 'day', 'days')}.`,
    'The daily salt: deleted at day close.',
    d.retention.rollup_hour_months === false
      ? 'Hourly figures: not kept.'
      : `Hourly figures: ${plural(d.retention.rollup_hour_months, 'month', 'months')}.`,
    d.retention.rollup_day_months === false
      ? 'Daily figures: not kept.'
      : `Daily figures: ${plural(d.retention.rollup_day_months, 'month', 'months')}.`,
    ...(d.access.access_log.enabled
      ? [
          'Access log: Zählwerk deletes no entries; the operator decides how long it is kept.',
        ]
      : []),
    `Day close and deletion run as jobs. Until day close has run for a day, that day's salt${d.retention.raw_events === 'day_close' ? ' and single events are' : ' is'} still stored. Day close counts as overdue two hours after midnight UTC; the next use of the analytics then starts it.`,
    {
      auto: 'Deletion runs automatically in the application.',
      manual:
        'The application runs deletion itself and must do so at least once a day; any later use of the analytics also starts a missed day close.',
      host_driver:
        "Deletion runs as workflows in the operator's job system; Zählwerk still starts them on time and checks for an overdue day close.",
    }[d.retention.jobs],
  ],
  answers: (d) => [
    `Smallest time unit in any answer: one ${d.answers.time_resolution}.`,
    `k = ${String(d.answers.k.value)} (the profile requires at least ${String(d.answers.k.min)}).`,
    d.answers.rows_below_k === 'left_out'
      ? 'Rows for fewer than k visitors are left out entirely and neither shown nor counted. Where a hidden row could be worked out from the others, a further row is left out as well.'
      : 'Rows for fewer than k visitors are shown without numbers. Where such a row could be worked out from the others, a further row is shown without numbers as well.',
    ...(noPerson(d).length > 0
      ? [
          `Events with no person behind them (${list(noPerson(d))}) are counted exactly, also below k. A row that also counts other events follows k.`,
        ]
      : []),
    ...(d.goals === undefined
      ? []
      : [
          `Goals: ${Object.entries(d.goals)
            .map(goalWords('page', 'event', 'with'))
            .join(
              ', ',
            )}. Each goal is counted as the figures of that page or event, with the same k-anonymity.`,
        ]),
    ...(d.funnels === undefined
      ? []
      : [
          `Funnels: ${funnelWords(d)}. A funnel counts per day how many visitors reached a step and every step before it. Steps are linked only by the daily visitor hash within one UTC day, never across days; the order of the events within the day is not checked. A step is shown only for at least k visitors, and only if it differs by 0 or at least k from every shown goal and every shown step, in any funnel, whose goals are a part of its own. Funnels need k of at least ${String(d.funnels.min_k)}.`,
          'Known limit: combining three or more of the numbers shown (for example the visitors of a day, two goals and the funnel step that links them) can reveal a group smaller than k, such as the people who reached one goal but neither of two others. k is the main protection; it can be raised.',
        ]),
    ...(d.funnels?.refused_by === undefined
      ? []
      : [
          `The profile \`${d.funnels.refused_by}\` does not allow funnels; the custom profile \`${d.profile.id}\` allows them. Funnels link the steps a person takes within one day through the daily visitor hash; whether this is permitted is a matter for the works agreement.`,
        ]),
    ...(d.entry_pages === undefined
      ? []
      : [
          `Entry pages and single-page visitors: per day, a visitor's entry page is the page of their views in their first hour of that day, when all of those views are of the same page; otherwise it is counted as unknown ("several pages in the first hour"). A single-page visitor viewed exactly one page that day. Views are linked only by the daily visitor hash within one UTC day, never across days, and their order within an hour is not used. An entry page is shown only for at least k visitors, and only if it differs by 0 or at least k from the visitors of its page, of its module and of all pages; the hidden entry pages of a day add up to 0 or at least k. The number of single-page visitors is shown when it is 0 or at least k, and only if it differs by 0 or at least k from the visitors with a view and from those visitors without the unknown entry; the share of single-page visitors is calculated only from days on which that number is shown. A period of several days adds up only the days on which a number is shown. Entry pages need k of at least ${String(d.entry_pages.min_k)}.`,
          "Known limit: combining three or more of the numbers shown (for example the entry pages of a module's pages and the module's visitors) can reveal a group smaller than k. k is the main protection; it can be raised.",
        ]),
    ...(d.entry_pages?.refused_by === undefined
      ? []
      : [
          `The profile \`${d.entry_pages.refused_by}\` does not allow entry pages; the custom profile \`${d.profile.id}\` allows them. Entry pages link the pages a person views within one day through the daily visitor hash; whether this is permitted is a matter for the works agreement.`,
        ]),
    'This holds within one evaluation. Comparing different evaluations of the same days (for example a total and a breakdown) can show the sum of hidden figures, and in some cases one hidden figure. k is the main protection; it can be raised.',
    'Visitors over several days are counted as visitor-days, because a person cannot be linked from one day to the next.',
    `One question covers at most ${String(d.answers.max_period_days)} days.`,
  ],
  access: (d) => [
    'Every request for data passes the authorisation check of the application before it is answered. The page and script of the dashboard hold no data and are served without it. Questions the application asks in its own code are its own responsibility.',
    d.access.access_log.enabled
      ? `Every question that passes the authorisation check is logged, whether it is answered or refused${d.access.access_log.required ? '; the profile does not allow turning this off' : ''}. Requests the check refuses are not logged. An entry holds the time, the application, the id of the person asking as the application passes it (or \`anonymous\`), the kind of access (figures or access log), the question as asked, and whether it was answered; never the answer.`
      : 'No access log is kept. A hook of the application (`onAccess`), if it has one, still receives each question that passes the check.',
    ...(d.access.access_log.exportable
      ? ['The access log can be exported, for example for the works council.']
      : []),
  ],
  fingerprint: (d) => [
    `Zählwerk ${d.software.version}, profile ${code(d.profile.id)}, application ${code(d.app)}.`,
    `Fingerprint: ${code(d.fingerprint)}. If the running configuration has a different fingerprint, this description no longer applies.`,
    ...(d.clock === 'host'
      ? [
          'Times come from a clock the application provides, not from the system clock. This setting is meant for demonstration and test instances.',
        ]
      : []),
  ],
};

const DE: Words = {
  title: 'Nutzungsanalyse: Beschreibung der Verarbeitung',
  intro:
    'Dieses Dokument beschreibt, wie sich die Software Zählwerk zur Nutzungsanalyse in der unter 7. genannten Konfiguration verhält. Es wird aus dieser Konfiguration erzeugt. Es beschreibt die Software, nicht die Rechtslage: Die rechtliche Bewertung bleibt bei den Parteien.',
  headings: [
    '1. Zweck und Grenzen',
    '2. Erfasste Daten',
    '3. Nie erfasste Daten',
    '4. Aufbewahrung und Löschung',
    '5. Auswertung und k-Anonymität',
    '6. Zugriff und Protokollierung',
    '7. Konfiguration',
  ],
  purpose: '_Zweck: vom Betreiber zu ergänzen._',
  limits: (d) => [
    `Profil ${code(d.profile.id)} (${d.profile.custom === true ? d.profile.for : ({ 'public-site': 'öffentliche Websites', product: 'Anwendungen für Kunden', 'internal-betrvg': 'von Beschäftigten genutzte Werkzeuge' }[d.profile.id] ?? d.profile.for)}).${d.profile.custom === true ? ` Der Betreiber hat dieses Profil festgelegt${d.profile.extends === undefined ? '' : `, auf Grundlage von ${code(d.profile.extends)}`}; seine Regeln stehen in diesem Dokument.` : ''} Eine Einstellung, die es abschwächen würde, wird beim Start der Anwendung abgewiesen.`,
    d.answers.per_person_views
      ? 'Einige Ansichten zeigen Daten zu einer einzelnen Person.'
      : 'Keine Ansicht zeigt Daten zu einer einzelnen Person.',
    d.answers.k.value > 1
      ? `Keine Auswertung zeigt eine Zahl für eine Gruppe von weniger als ${String(d.answers.k.value)} verschiedenen Besuchern (zu den Grenzen siehe 5.).${noPerson(d).length > 0 ? ' Ausgenommen sind Ereignisse ohne Person dahinter (siehe 2. und 5.).' : ''}`
      : 'Zahlen werden unabhängig von der Größe der Gruppe angezeigt (k = 1).',
  ],
  pageViewsLabel: '**Seitenaufrufe**',
  eventsLabel: '**Ereignisse**',
  yes: 'erfasst',
  no: 'nicht erfasst',
  fields: (d) => [
    [
      'Zeitpunkt',
      true,
      `Auf ${d.fields.time === 'day' ? 'den Tag' : 'die Stunde'} gekürzt (UTC)`,
    ],
    [
      'Seite oder Ereignis',
      true,
      'Die Routenvorlage einer Seite (zum Beispiel `/items/:id`) oder der Name eines Ereignisses',
    ],
    [
      'Eigenschaften von Ereignissen',
      true,
      'Nur die unten genannten zugelassenen Schlüssel; Werte sind kurze Texte, Zahlen oder ja/nein',
    ],
    [
      'Besucher',
      true,
      `Ein Hashwert aus ${d.visitor.identity.map((s) => (s === 'user_id' ? 'der von der Anwendung übergebenen Benutzerkennung' : 'IP-Adresse und User-Agent')).join(', sonst aus ')}, gesalzen mit einem Zufallswert, der täglich ersetzt wird; er kann eine Person nicht über Tage hinweg verknüpfen`,
    ],
    [
      'Verweisende Seite',
      d.fields.referrer_host,
      'Nur der Hostname, nie der Pfad',
    ],
    [
      'Land',
      d.fields.country,
      'Von einer Funktion der Anwendung aus der IP-Adresse ermittelt',
    ],
    [
      'Geräteklasse',
      d.fields.device_class,
      'Desktop, Mobilgerät oder Tablet, aus dem User-Agent; keine Browserversionen',
    ],
  ],
  pageViews: (d) => [
    `Seitenaufrufe auf dem Server: ${{ html: 'Antworten, die HTML-Seiten sind', all: 'jede Anfrage, die zu einer Route passt', none: 'keine', host_rule: 'Anfragen, die die Anwendung auswählt' }[d.page_views.server]}. Anfragen bekannter Bots, erkannt am User-Agent, werden nicht als Seitenaufrufe erfasst.`,
    ...(d.page_views.excluded_routes.length > 0
      ? [`Nie erfasst: ${list(d.page_views.excluded_routes)}.`]
      : []),
    d.page_views.collector.enabled
      ? `Seitenaufrufe aus dem Browser: an, ${d.page_views.collector.routes === 'host_rule' ? 'für Routen, die die Anwendung zulässt' : d.page_views.collector.routes === 'any' ? 'für jede Routenvorlage' : (d.page_views.collector.routes ?? []).length === 0 ? 'für keine Route' : `nur für diese Routen: ${list(d.page_views.collector.routes ?? [])}`}.`
      : 'Seitenaufrufe aus dem Browser: aus.',
  ],
  events: (d) => [
    ...(d.events.declared.length === 0
      ? ['Es sind keine Ereignisse festgelegt.']
      : d.events.declared.map(
          (n) =>
            `Ereignis ${code(n)}: ${noPerson(d).includes(n) ? 'ohne Person dahinter, daher ohne Besucher erfasst; ' : ''}${(d.events.props[n] ?? []).length > 0 ? `Eigenschaften ${list(d.events.props[n] ?? [])}` : 'keine Eigenschaften'}.`,
        )),
    'Ein Ereignisname, den die Anwendung sendet, der aber nicht festgelegt ist, wird ohne Eigenschaften erfasst.',
  ],
  never: {
    full_urls: 'Vollständige Adressen (URLs) von Seiten',
    query_strings: 'Abfrageparameter (Query-Strings)',
    ip_addresses: 'IP-Adressen',
    user_agents: 'User-Agents (Angaben zu Browser und System)',
    visitor_user_ids:
      'Benutzerkennungen oder Namen von Besuchern (eine Benutzerkennung dient nur dem täglichen Hashwert)',
    cookies_or_device_storage:
      'Cookies oder andere auf dem Gerät gespeicherte Daten',
    referrer_host: 'Die verweisende Seite',
    utm_source: 'Kampagnenparameter (UTM)',
    country: 'Land',
  },
  hostValues:
    'Werte von Eigenschaften übergibt die Anwendung. Der Betreiber stellt sicher, dass sie keine personenbezogenen Daten enthalten. Jede Eigenschaft, die unter 2. nicht genannt ist, wird beim Eingang verworfen.',
  withoutPerson:
    'Welche Ereignisse keine Person dahinter haben, legt der Betreiber fest (unter 2. gekennzeichnet); er stellt sicher, dass keine Person sie auslöst. Ein solches Ereignis wird erfasst, ohne die Anfrage zu lesen: ohne IP-Adresse, User-Agent und Benutzerkennung.',
  retention: (d) => [
    d.retention.raw_events === 'day_close'
      ? 'Einzelne Ereignisse mit ihrem Besucher-Hashwert: bis zum Tagesabschluss kurz nach Mitternacht UTC. Danach bleiben nur Tageszahlen.'
      : `Einzelne Ereignisse mit ihrem Besucher-Hashwert: ${plural(d.retention.raw_events.days, 'Tag', 'Tage')}.`,
    'Das tägliche Salz: wird beim Tagesabschluss gelöscht.',
    d.retention.rollup_hour_months === false
      ? 'Stundenzahlen: werden nicht aufbewahrt.'
      : `Stundenzahlen: ${plural(d.retention.rollup_hour_months, 'Monat', 'Monate')}.`,
    d.retention.rollup_day_months === false
      ? 'Tageszahlen: werden nicht aufbewahrt.'
      : `Tageszahlen: ${plural(d.retention.rollup_day_months, 'Monat', 'Monate')}.`,
    ...(d.access.access_log.enabled
      ? [
          'Zugriffsprotokoll: Zählwerk löscht keine Einträge; wie lange es aufbewahrt wird, entscheidet der Betreiber.',
        ]
      : []),
    `Tagesabschluss und Löschung laufen als Aufträge. Bis der Tagesabschluss für einen Tag gelaufen ist, ${d.retention.raw_events === 'day_close' ? 'sind Salz und einzelne Ereignisse' : 'ist das Salz'} dieses Tages noch gespeichert. Der Tagesabschluss gilt zwei Stunden nach Mitternacht UTC als überfällig; die nächste Nutzung der Analyse startet ihn dann.`,
    {
      auto: 'Die Löschung läuft automatisch in der Anwendung.',
      manual:
        'Die Anwendung führt die Löschung selbst aus und muss das mindestens einmal täglich tun; jede spätere Nutzung der Analyse startet einen versäumten Tagesabschluss ebenfalls.',
      host_driver:
        'Die Löschung läuft als Workflows im Auftragssystem des Betreibers; Zählwerk startet sie weiterhin rechtzeitig und prüft, ob ein Tagesabschluss überfällig ist.',
    }[d.retention.jobs],
  ],
  answers: (d) => [
    `Kleinste Zeiteinheit einer Antwort: ${d.answers.time_resolution === 'day' ? 'ein Tag' : 'eine Stunde'}.`,
    `k = ${String(d.answers.k.value)} (das Profil verlangt mindestens ${String(d.answers.k.min)}).`,
    d.answers.rows_below_k === 'left_out'
      ? 'Zeilen mit weniger als k Besuchern werden ganz weggelassen und weder angezeigt noch mitgezählt. Ließe sich eine weggelassene Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls weggelassen.'
      : 'Zeilen mit weniger als k Besuchern werden ohne Zahlen angezeigt. Ließe sich eine solche Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls ohne Zahlen angezeigt.',
    ...(noPerson(d).length > 0
      ? [
          `Ereignisse ohne Person dahinter (${list(noPerson(d))}) werden genau gezählt, auch unter k. Eine Zeile, die auch andere Ereignisse zählt, folgt k.`,
        ]
      : []),
    ...(d.goals === undefined
      ? []
      : [
          `Ziele: ${Object.entries(d.goals)
            .map(goalWords('Seite', 'Ereignis', 'mit'))
            .join(
              ', ',
            )}. Jedes Ziel wird mit den Zahlen dieser Seite oder dieses Ereignisses gezählt, mit derselben k-Anonymität.`,
        ]),
    ...(d.funnels === undefined
      ? []
      : [
          `Trichter: ${funnelWords(d)}. Ein Trichter zählt je Tag, wie viele Besucher einen Schritt und alle Schritte davor erreicht haben. Schritte werden nur über den täglichen Besucher-Hash innerhalb eines UTC-Tages verknüpft, nie über Tage hinweg; die Reihenfolge der Ereignisse innerhalb des Tages wird nicht geprüft. Ein Schritt wird nur bei mindestens k Besuchern angezeigt, und nur wenn er sich von jedem angezeigten Ziel und jedem angezeigten Schritt, in jedem Trichter, dessen Ziele ein Teil seiner eigenen sind, um 0 oder mindestens k unterscheidet. Trichter setzen k von mindestens ${String(d.funnels.min_k)} voraus.`,
          'Bekannte Grenze: Wer drei oder mehr der angezeigten Zahlen verrechnet (etwa die Besucher eines Tages, zwei Ziele und den Trichterschritt, der sie verknüpft), kann eine Gruppe kleiner als k erkennen, etwa die Personen, die ein Ziel, aber keines von zwei anderen erreicht haben. k ist der wichtigste Schutz; er kann erhöht werden.',
        ]),
    ...(d.funnels?.refused_by === undefined
      ? []
      : [
          `Das Profil \`${d.funnels.refused_by}\` erlaubt keine Trichter; das eigene Profil \`${d.profile.id}\` erlaubt sie. Trichter verknüpfen die Schritte, die eine Person innerhalb eines Tages geht, über den täglichen Besucher-Hash; ob das zulässig ist, regelt die Betriebsvereinbarung.`,
        ]),
    ...(d.entry_pages === undefined
      ? []
      : [
          `Einstiegsseiten und Besucher mit nur einer Seite: Je Tag ist die Einstiegsseite eines Besuchers die Seite seiner Aufrufe in seiner ersten Stunde an diesem Tag, wenn alle diese Aufrufe dieselbe Seite betreffen; sonst wird sie als unbekannt gezählt („mehrere Seiten in der ersten Stunde“). Ein Besucher mit nur einer Seite hat an diesem Tag genau eine Seite aufgerufen. Aufrufe werden nur über den täglichen Besucher-Hash innerhalb eines UTC-Tages verknüpft, nie über Tage hinweg; ihre Reihenfolge innerhalb einer Stunde wird nicht verwendet. Eine Einstiegsseite wird nur bei mindestens k Besuchern angezeigt, und nur wenn sie sich von den Besuchern ihrer Seite, ihres Moduls und aller Seiten um 0 oder mindestens k unterscheidet; die verborgenen Einstiegsseiten eines Tages ergeben zusammen 0 oder mindestens k. Die Zahl der Besucher mit nur einer Seite wird angezeigt, wenn sie 0 oder mindestens k beträgt, und nur wenn sie sich von den Besuchern mit Seitenaufruf und von diesen Besuchern ohne die unbekannte Einstiegsseite um 0 oder mindestens k unterscheidet; der Anteil dieser Besucher wird nur aus Tagen berechnet, an denen die Zahl angezeigt wird. Ein Zeitraum mit mehreren Tagen addiert nur die Tage, an denen eine Zahl angezeigt wird. Einstiegsseiten setzen k von mindestens ${String(d.entry_pages.min_k)} voraus.`,
          'Bekannte Grenze: Wer drei oder mehr der angezeigten Zahlen verrechnet (etwa die Einstiegsseiten der Seiten eines Moduls und die Besucher des Moduls), kann eine Gruppe kleiner als k erkennen. k ist der wichtigste Schutz; er kann erhöht werden.',
        ]),
    ...(d.entry_pages?.refused_by === undefined
      ? []
      : [
          `Das Profil \`${d.entry_pages.refused_by}\` erlaubt keine Einstiegsseiten; das eigene Profil \`${d.profile.id}\` erlaubt sie. Einstiegsseiten verknüpfen die Seiten, die eine Person innerhalb eines Tages aufruft, über den täglichen Besucher-Hash; ob das zulässig ist, regelt die Betriebsvereinbarung.`,
        ]),
    'Das gilt innerhalb einer Auswertung. Ein Vergleich verschiedener Auswertungen derselben Tage (zum Beispiel einer Summe und einer Aufschlüsselung) kann die Summe verborgener Zahlen zeigen, in manchen Fällen auch eine einzelne verborgene Zahl. k ist der wichtigste Schutz; es kann erhöht werden.',
    'Besucher über mehrere Tage werden als Besuchertage gezählt, weil eine Person nicht von einem Tag zum nächsten verknüpft werden kann.',
    `Eine Abfrage umfasst höchstens ${String(d.answers.max_period_days)} Tage.`,
  ],
  access: (d) => [
    'Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie beantwortet wird. Seite und Skript des Dashboards enthalten keine Daten und werden ohne sie ausgeliefert. Abfragen, die die Anwendung in ihrem eigenen Code stellt, verantwortet sie selbst.',
    d.access.access_log.enabled
      ? `Jede Abfrage, die die Berechtigungsprüfung passiert, wird protokolliert, ob sie beantwortet oder abgelehnt wird${d.access.access_log.required ? '; das Profil erlaubt nicht, dies abzuschalten' : ''}. Anfragen, die die Prüfung ablehnt, werden nicht protokolliert. Ein Eintrag enthält den Zeitpunkt, die Anwendung, die Kennung der fragenden Person, wie die Anwendung sie übergibt (oder \`anonymous\`), die Art des Zugriffs (Zahlen oder Zugriffsprotokoll), die Abfrage wie gestellt und ob sie beantwortet wurde; nie die Antwort.`
      : 'Es wird kein Zugriffsprotokoll geführt. Eine Funktion der Anwendung (`onAccess`), falls vorhanden, erhält trotzdem jede Abfrage, die die Prüfung passiert.',
    ...(d.access.access_log.exportable
      ? [
          'Das Zugriffsprotokoll kann exportiert werden, zum Beispiel für den Betriebsrat.',
        ]
      : []),
  ],
  fingerprint: (d) => [
    `Zählwerk ${d.software.version}, Profil ${code(d.profile.id)}, Anwendung ${code(d.app)}.`,
    `Fingerprint: ${code(d.fingerprint)}. Hat die laufende Konfiguration einen anderen Fingerprint, gilt diese Beschreibung nicht mehr.`,
    ...(d.clock === 'host'
      ? [
          'Zeitangaben stammen aus einer Uhr, die die Anwendung vorgibt, nicht aus der Systemuhr. Diese Einstellung ist für Demonstrations- und Testinstanzen gedacht.',
        ]
      : []),
  ],
};

const WORDS: Record<ComplianceLocale, Words> = { en: EN, de: DE };

const bullets = (lines: readonly string[]) =>
  lines.map((l) => `- ${l}`).join('\n');

/**
 * Renders a description as Markdown with fixed headings, for use as or in
 * an annex to a works agreement. The operator fills in the purpose.
 */
export function renderCompliance(
  description: ComplianceDescription,
  options: { locale: ComplianceLocale },
): string {
  const w = WORDS[options.locale];
  const d = description;
  const [h1, h2, h3, h4, h5, h6, h7] = w.headings;
  const rows = w
    .fields(d)
    .map(([name, on, detail]) =>
      on ? `**${name}:** ${w.yes}. ${detail}.` : `**${name}:** ${w.no}.`,
    );
  return (
    [
      `# ${w.title}`,
      w.intro,
      `## ${h1}`,
      `${w.purpose}\n\n${bullets(w.limits(d))}`,
      `## ${h2}`,
      bullets(rows),
      `${w.pageViewsLabel}\n\n${bullets(w.pageViews(d))}`,
      `${w.eventsLabel}\n\n${bullets(w.events(d))}`,
      `## ${h3}`,
      bullets(d.never_recorded.map((n) => w.never[n] ?? n)),
      w.hostValues,
      ...(noPerson(d).length > 0 ? [w.withoutPerson] : []),
      `## ${h4}`,
      bullets(w.retention(d)),
      `## ${h5}`,
      bullets(w.answers(d)),
      `## ${h6}`,
      bullets(w.access(d)),
      `## ${h7}`,
      bullets(w.fingerprint(d)),
    ].join('\n\n') + '\n'
  );
}

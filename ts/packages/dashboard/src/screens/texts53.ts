import type { Locale } from '../i18n.js';

/**
 * The texts of the Sources, Devices, Countries, Unused and Access log
 * screens. They live apart from `i18n.ts` so that the screens built in
 * parallel do not edit the same lines of the catalog.
 */
type Message = string | { one: string; other: string };

const en = {
  direct_or_unknown: 'Direct or unknown',
  unknown: 'Unknown',
  source_col: 'Source',
  device_col: 'Device',
  country_col: 'Country',
  device_desktop: 'Desktop',
  device_mobile: 'Mobile',
  device_tablet: 'Tablet',
  devices_note: 'Events of every kind, counted by the device that sent them.',
  unused_title: 'Unused in the last {n} days',
  unused_title_range: 'Unused from {range}',
  unused_pages_help:
    'Known pages with no views at all. Rarely used pages are not listed here: they were used, by fewer than {k} people on each day they were used.',
  unused_events_help:
    'Known events that never happened. Rarely used events are not listed here: they happened, but with fewer than {k} people on each day they happened.',
  unused_kind: 'List',
  unused_no_routes:
    'Pages cannot be listed: the host gave no fixed list of its pages (for example because they are set by a function). Events can still be listed.',
  unused_no_events:
    'No event names are configured, so events cannot be listed.',
  unused_none_pages: 'Every known page was used in this period.',
  unused_none_events: 'Every known event happened in this period.',
  al_when: 'When (UTC)',
  al_actor: 'Actor',
  al_question: 'Question',
  al_outcome: 'Outcome',
  al_all: 'All',
  al_help: 'Shows who asked which question, never the answer.',
  al_filter_note: 'The filters apply to the entries loaded so far.',
  al_export: 'Export CSV',
  al_exporting: 'Exporting…',
  al_export_failed: 'The export failed.',
  al_export_large:
    'The log is too large to export in one go. Export it from the database instead.',
  al_export_note:
    'The export holds the whole log, not only the filtered entries.',
  al_more: 'Load more',
  al_more_failed: 'Could not load more entries.',
  al_loaded: {
    one: '1 more entry loaded.',
    other: '{n} more entries loaded.',
  },
  al_empty: 'No entries yet.',
  al_no_match: 'No loaded entry matches the filters.',
  al_raw: 'Show the question as sent',
  al_table: 'Access log entries',
  outcome_answered: 'Answered',
  outcome_refused: 'Refused',
  outcome_unknown: 'Not reported',
  q_by: '{what} by {dims}',
  q_days: { one: '1 day', other: '{n} days' },
  q_per_day: 'per day',
  q_per_hour: 'per hour',
  q_only: 'only {dim}: {value}',
  q_dim_route: 'page',
  q_dim_name: 'event name',
  q_dim_referrer_host: 'source',
  q_dim_country: 'country',
  q_dim_device: 'device',
  q_dim_module: 'module',
  q_dim_prop: 'property {key}',
  q_read_log: 'Read the access log',
  q_export_log: 'Exported the access log',
  q_unreadable: 'A question that could not be read',
} satisfies Record<string, Message>;

const de: Record<keyof typeof en, Message> = {
  direct_or_unknown: 'Direkt oder unbekannt',
  unknown: 'Unbekannt',
  source_col: 'Herkunft',
  device_col: 'Gerät',
  country_col: 'Land',
  device_desktop: 'Desktop',
  device_mobile: 'Mobil',
  device_tablet: 'Tablet',
  devices_note:
    'Ereignisse jeder Art, gezählt nach dem Gerät, das sie gesendet hat.',
  unused_title: 'Ungenutzt in den letzten {n} Tagen',
  unused_title_range: 'Ungenutzt im Zeitraum {range}',
  unused_pages_help:
    'Bekannte Seiten ganz ohne Aufrufe. Selten genutzte Seiten fehlen hier: Sie wurden genutzt, nur von weniger als {k} Personen pro Tag.',
  unused_events_help:
    'Bekannte Ereignisse, die nie eingetreten sind. Selten genutzte Ereignisse fehlen hier: Sie sind eingetreten, nur bei weniger als {k} Personen pro Tag.',
  unused_kind: 'Liste',
  unused_no_routes:
    'Seiten lassen sich nicht auflisten: Der Betreiber hat keine feste Liste seiner Seiten angegeben (zum Beispiel, weil sie von einer Funktion bestimmt werden). Ereignisse lassen sich weiter auflisten.',
  unused_no_events:
    'Es sind keine Ereignisnamen eingerichtet, daher lassen sich Ereignisse nicht auflisten.',
  unused_none_pages: 'Jede bekannte Seite wurde in diesem Zeitraum genutzt.',
  unused_none_events:
    'Jedes bekannte Ereignis ist in diesem Zeitraum eingetreten.',
  al_when: 'Wann (UTC)',
  al_actor: 'Akteur',
  al_question: 'Frage',
  al_outcome: 'Ergebnis',
  al_all: 'Alle',
  al_help: 'Zeigt, wer welche Frage gestellt hat, nie die Antwort.',
  al_filter_note: 'Die Filter gelten für die bisher geladenen Einträge.',
  al_export: 'CSV exportieren',
  al_exporting: 'Wird exportiert…',
  al_export_failed: 'Der Export ist fehlgeschlagen.',
  al_export_large:
    'Das Protokoll ist zu groß für einen einzelnen Export. Exportieren Sie es aus der Datenbank.',
  al_export_note:
    'Der Export enthält das ganze Protokoll, nicht nur die gefilterten Einträge.',
  al_more: 'Mehr laden',
  al_more_failed: 'Weitere Einträge konnten nicht geladen werden.',
  al_loaded: {
    one: '1 weiterer Eintrag geladen.',
    other: '{n} weitere Einträge geladen.',
  },
  al_empty: 'Noch keine Einträge.',
  al_no_match: 'Kein geladener Eintrag passt zu den Filtern.',
  al_raw: 'Frage wie gesendet anzeigen',
  al_table: 'Einträge des Zugriffsprotokolls',
  outcome_answered: 'Beantwortet',
  outcome_refused: 'Abgelehnt',
  outcome_unknown: 'Nicht gemeldet',
  q_by: '{what} nach {dims}',
  q_days: { one: '1 Tag', other: '{n} Tage' },
  q_per_day: 'je Tag',
  q_per_hour: 'je Stunde',
  q_only: 'nur {dim}: {value}',
  q_dim_route: 'Seite',
  q_dim_name: 'Ereignisname',
  q_dim_referrer_host: 'Herkunft',
  q_dim_country: 'Land',
  q_dim_device: 'Gerät',
  q_dim_module: 'Modul',
  q_dim_prop: 'Eigenschaft {key}',
  q_read_log: 'Zugriffsprotokoll gelesen',
  q_export_log: 'Zugriffsprotokoll exportiert',
  q_unreadable: 'Eine Frage, die nicht gelesen werden konnte',
};

export type Key53 = keyof typeof en;
const catalogs: Record<Locale, Record<Key53, Message>> = { en, de };
const rules = new Map<Locale, Intl.PluralRules>();

/** Like `t` in `i18n.ts`, for this file's keys. */
export function t53(
  locale: Locale,
  key: Key53,
  params: Record<string, string | number> = {},
): string {
  const m = catalogs[locale][key];
  let text: string;
  if (typeof m === 'string') text = m;
  else {
    let r = rules.get(locale);
    if (r === undefined) {
      r = new Intl.PluralRules(locale);
      rules.set(locale, r);
    }
    text = r.select(Number(params['n'] ?? 0)) === 'one' ? m.one : m.other;
  }
  return text.replace(/\{(\w+)\}/g, (_, name: string) =>
    String(params[name] ?? ''),
  );
}

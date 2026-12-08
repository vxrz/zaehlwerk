/** The text catalog (design "Wording") and `Intl` formatting. */

export type Locale = 'en' | 'de';
type Message = string | { one: string; other: string };
type Catalog = Record<string, Message>;

const en = {
  analytics: 'Analytics',
  no_sections: 'Nothing to show: no section is available for this profile.',
  dim_route: 'pages',
  dim_name: 'events',
  dim_referrer_host: 'sources',
  dim_country: 'countries',
  dim_device: 'devices',
  dim_module: 'modules',
  dim_kind: 'kind (view or event)',
  overview: 'Overview',
  pages: 'Pages',
  events: 'Events',
  sources: 'Sources',
  devices: 'Devices',
  countries: 'Countries',
  unused: 'Unused',
  access_log: 'Access log',
  section: 'Section',
  views: 'Views',
  visitors: 'Visitors',
  visitor_days: 'Visitor-days',
  loading: 'Loading…',
  retry: 'Try again',
  load_failed: 'Could not load the numbers.',
  no_access: 'You do not have access to analytics.',
  section_placeholder: 'This screen is not built yet.',
  period: 'Period',
  period_7d: 'Last 7 days',
  period_30d: 'Last 30 days',
  period_90d: 'Last 90 days',
  period_month: 'This month',
  period_last_month: 'Last month',
  period_custom: 'Custom range…',
  custom_title: 'Custom range',
  custom_from: 'From',
  custom_to: 'To',
  apply: 'Apply',
  cancel: 'Cancel',
  close: 'Close',
  compare: {
    one: 'Compare with the previous day',
    other: 'Compare with the previous {n} days',
  },
  compare_month: 'Compare with the previous month',
  compare_retention: 'Not available: the previous period is no longer kept.',
  compare_no_days: 'Not available: this period has no closed day yet.',
  utc_days: 'Days in UTC',
  below_k: '< {k}',
  complementary: 'hidden',
  missing: '–',
  missing_long: 'none, or fewer than {k} people',
  left_out: 'Groups and days with fewer than {k} people are left out.',
  partial: '{h} of {n} days hidden in this number',
  totals_include_hidden: 'The total includes hidden rows.',
  today_later: 'Today appears after day close.',
  empty_install:
    'No numbers yet. They appear after the first day close, shortly after midnight UTC.',
  next_close: 'Next day close: {time}',
  day_close_ok: 'Closed {date}',
  day_close_none: 'No day closed yet',
  day_close_overdue_status: 'Day close overdue',
  day_close_overdue: 'Day close is overdue. Last run: {time}.',
  day_close_overdue_never: 'Day close is overdue. It has not run yet.',
  why_hidden: 'Why are numbers hidden?',
  custom_not_a_date: 'Enter two dates.',
  custom_order: 'The end is before the start.',
  custom_today: 'Today is not closed yet.',
  custom_long: {
    one: 'The range is longer than 1 day.',
    other: 'The range is longer than {n} days.',
  },
  custom_retention: 'The start is further back than the numbers are kept.',
  explain_title: 'Why some numbers are hidden',
  explain_body:
    'This dashboard uses the profile {profile}. It never shows a group of fewer than {k} people on a day, so no single person can be picked out. When one number is hidden, a second may be hidden too, so the first cannot be worked out from the total. Numbers are counted per day, and people are not recognised from one day to the next, so "visitor-days" adds up each day\'s people. ',
  explain_totals: 'Totals include the hidden numbers.',
  explain_totals_hide:
    'Groups and days with fewer than {k} people are left out, so totals and rows may not add up.',
  explain_collects: 'What this profile can break numbers down by: {list}.',
  explain_never:
    'What it never collects: names, IP addresses, the full addresses of pages.',
  some_days_hidden: 'some days hidden',
  some_hours_hidden: 'some hours hidden',
  vs_previous: 'vs previous period',
  updating: 'Updating…',
  // Overview, Pages and Events, and the filters.
  add_filter: '+ Filter',
  filter_by: 'Filter by',
  filter_route: 'Route',
  filter_name: 'Event',
  filter_referrer_host: 'Source',
  filter_country: 'Country',
  filter_device: 'Device',
  filter_module: 'Module',
  filter_chip: '{name}: {value}',
  remove_filter: 'Remove filter {chip}',
  filter_values: 'Values for {name}',
  filter_none: 'No visible values for this filter in this period.',
  value_unset: 'Not set',
  views_per_day: 'Views per day',
  events_per_day: 'Events per day',
  visitors_per_day: 'Visitors per day',
  unit_views: 'views',
  unit_events: 'events',
  unit_visitors: 'visitors',
  trend_metric: 'Show',
  top_pages: 'Top pages',
  top_events: 'Top events',
  all_pages: 'All pages',
  all_events: 'All events',
  change: 'Change',
  change_partial: 'This period or the previous one has hidden days',
  change_hidden: 'A number is hidden',
  change_zero: 'The previous period had none',
  change_missing: 'No number for one period: none, or too few people',
  group_by: 'Group by',
  group_route: 'Route',
  group_module: 'Module',
  search_routes: 'Search routes',
  search_events: 'Search events',
  col_route: 'Route',
  list_routes: 'Routes',
  entry_pages: 'Entry pages',
  col_entry_route: 'Entry page',
  entry_unknown: 'Several pages in the first hour',
  single_page: 'Single-page visitors',
  single_page_share: 'Share of visitors with a view',
  single_page_hint:
    'Visitors who viewed one page only that day, per day; days are not linked.',
  too_many_filters:
    'Not shown: too many filters for this breakdown. Remove a filter to see it.',
  filter_limit:
    'No more filters can be added to this view. Remove a filter to add another.',
  list_events: 'Event names',
  col_module: 'Module',
  col_event: 'Event',
  by_device: 'By device',
  by_prop: 'By {prop}',
  route_views_per_day: 'Views per day for this route',
  event_per_day: 'Per day',
  events_no_route:
    'Events have no route. Remove the route filter to see events.',
  no_views_period: 'No views in this period.',
  empty_hide: 'No groups with at least {k} people in this period.',
  last_period_with_data: 'Go to the last period with data',
  all_hidden:
    'All numbers in this period are hidden: fewer than {k} people on each day.',
  reset_question: 'Reset to the nearest allowed question',
  segments_hidden: 'Not drawn: some parts are hidden.',
  sort_by: 'Sort by {column}',
  show_details: 'Show details for {row}',
  total: 'Total',
  show_as_table: 'Show as table',
  previous_period: 'Previous period',
  table_date: 'Date',
  table_time: 'Time',
  days_hidden: {
    one: '{n} day hidden ({reasons})',
    other: '{n} days hidden ({reasons})',
  },
  hours_hidden: {
    one: '{n} hour hidden ({reasons})',
    other: '{n} hours hidden ({reasons})',
  },
  days_missing: {
    one: '{n} day without a number (none, or fewer than {k} people)',
    other: '{n} days without a number (none, or fewer than {k} people)',
  },
  hours_missing: {
    one: '{n} hour without a number (none, or fewer than {k} people)',
    other: '{n} hours without a number (none, or fewer than {k} people)',
  },
  previous_days_hidden: {
    one: '{n} day of the previous period hidden',
    other: '{n} days of the previous period hidden',
  },
  previous_hours_hidden: {
    one: '{n} hour of the previous period hidden',
    other: '{n} hours of the previous period hidden',
  },
  chart_summary: '{label}, {from} to {to}.',
  chart_keys_hint:
    'Use the left and right arrow keys, Home and End to move between points. Escape closes the details.',
  hidden_below_k_long: 'hidden, fewer than {k} people',
  hidden_complementary_long: 'hidden so another number cannot be worked out',
  previous_live: 'Previous period, {date}: {text}.',
  table: 'Table',
  name_col: 'Name',
  details: 'Details',
  // Sources, devices, countries, unused, access log (#53)
  too_many_filters_view:
    'This view cannot combine that many filters. Remove one to see the numbers.',
  direct_or_unknown: 'Direct or unknown',
  unknown: 'Unknown',
  source_col: 'Source',
  device_col: 'Device',
  country_col: 'Country',
  device_desktop: 'Desktop',
  device_mobile: 'Mobile',
  device_tablet: 'Tablet',
  unused_title: 'Unused in the last {n} days',
  unused_title_range: 'Unused from {range}',
  unused_pages_help:
    'Known pages with no views at all. Rarely used pages are not listed here: they were used, by fewer than {k} people on each day they were used.',
  unused_events_help:
    'Known events that never happened. Rarely used events are not listed here: they happened, but with fewer than {k} people on each day they happened.',
  unused_title_hide: 'Not listed in the last {n} days',
  unused_title_range_hide: 'Not listed from {range}',
  unused_pages_help_hide:
    'Known pages with no row: unused, or used by fewer than {k} people on each day.',
  unused_events_help_hide:
    'Known events with no row: they never happened, or happened with fewer than {k} people on each day.',
  unused_none_pages_hide: 'Every known page is listed in this period.',
  unused_none_events_hide: 'Every known event is listed in this period.',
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
  al_export: 'Export CSV',
  al_exporting: 'Exporting…',
  al_export_failed: 'The export failed.',
  al_export_large:
    'The log is too large to export in one go. Export it from the database instead.',
  al_more: 'Load more',
  al_more_failed: 'Could not load more entries.',
  al_loaded: {
    one: '1 more entry loaded.',
    other: '{n} more entries loaded.',
  },
  al_empty: 'No entries yet.',
  al_raw: 'Show the question as sent',
  al_table: 'Access log entries',
  outcome_answered: 'Answered',
  outcome_refused: 'Refused',
  outcome_unknown: 'Unknown',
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
  al_no_match: 'No entry matches the filters.',
  al_export_note: 'The export holds the entries that match the filters.',
  al_actor_hint: 'Exact name',
  outcome_not_allowed: 'Not allowed by the profile',
  outcome_invalid: 'Invalid question',
} satisfies Catalog;

const de: Record<keyof typeof en, Message> = {
  analytics: 'Analyse',
  no_sections:
    'Nichts anzuzeigen: Für dieses Profil ist kein Bereich verfügbar.',
  dim_route: 'Seiten',
  dim_name: 'Ereignisse',
  dim_referrer_host: 'Herkunft',
  dim_country: 'Länder',
  dim_device: 'Geräte',
  dim_module: 'Module',
  dim_kind: 'Art (Aufruf oder Ereignis)',
  overview: 'Überblick',
  pages: 'Seiten',
  events: 'Ereignisse',
  sources: 'Herkunft',
  devices: 'Geräte',
  countries: 'Länder',
  unused: 'Ungenutzt',
  access_log: 'Zugriffsprotokoll',
  section: 'Bereich',
  views: 'Aufrufe',
  visitors: 'Personen',
  visitor_days: 'Personentage',
  loading: 'Wird geladen…',
  retry: 'Erneut versuchen',
  load_failed: 'Die Zahlen konnten nicht geladen werden.',
  no_access: 'Sie haben keinen Zugriff auf die Auswertung.',
  section_placeholder: 'Diese Ansicht gibt es noch nicht.',
  period: 'Zeitraum',
  period_7d: 'Letzte 7 Tage',
  period_30d: 'Letzte 30 Tage',
  period_90d: 'Letzte 90 Tage',
  period_month: 'Dieser Monat',
  period_last_month: 'Letzter Monat',
  period_custom: 'Eigener Zeitraum…',
  custom_title: 'Eigener Zeitraum',
  custom_from: 'Von',
  custom_to: 'Bis',
  apply: 'Übernehmen',
  cancel: 'Abbrechen',
  close: 'Schließen',
  compare: {
    one: 'Mit dem Vortag vergleichen',
    other: 'Mit den {n} Tagen davor vergleichen',
  },
  compare_month: 'Mit dem Vormonat vergleichen',
  compare_retention:
    'Nicht möglich: Der frühere Zeitraum wird nicht mehr aufbewahrt.',
  compare_no_days:
    'Nicht möglich: In diesem Zeitraum gibt es noch keinen abgeschlossenen Tag.',
  utc_days: 'Tage in UTC',
  below_k: '< {k}',
  complementary: 'ausgeblendet',
  missing: '–',
  missing_long: 'keine oder weniger als {k} Personen',
  left_out: 'Gruppen und Tage mit weniger als {k} Personen werden ausgelassen.',
  partial: '{h} von {n} Tagen in dieser Zahl ausgeblendet',
  totals_include_hidden: 'Die Summe enthält ausgeblendete Zeilen.',
  today_later: 'Heute erscheint nach dem Tagesabschluss.',
  empty_install:
    'Noch keine Zahlen. Sie erscheinen nach dem ersten Tagesabschluss, kurz nach Mitternacht UTC.',
  next_close: 'Nächster Tagesabschluss: {time}',
  day_close_ok: 'Abgeschlossen {date}',
  day_close_none: 'Noch kein Tag abgeschlossen',
  day_close_overdue_status: 'Tagesabschluss überfällig',
  day_close_overdue: 'Tagesabschluss überfällig. Zuletzt: {time}.',
  day_close_overdue_never:
    'Tagesabschluss überfällig. Er ist noch nie gelaufen.',
  why_hidden: 'Warum sind Zahlen ausgeblendet?',
  custom_not_a_date: 'Geben Sie zwei Daten ein.',
  custom_order: 'Das Ende liegt vor dem Beginn.',
  custom_today: 'Heute ist noch nicht abgeschlossen.',
  custom_long: {
    one: 'Der Zeitraum ist länger als 1 Tag.',
    other: 'Der Zeitraum ist länger als {n} Tage.',
  },
  custom_retention:
    'Der Beginn liegt weiter zurück, als Zahlen aufbewahrt werden.',
  explain_title: 'Warum manche Zahlen ausgeblendet sind',
  explain_body:
    'Diese Auswertung nutzt das Profil {profile}. Sie zeigt nie eine Gruppe von weniger als {k} Personen an einem Tag, damit keine Einzelperson erkennbar ist. Wird eine Zahl ausgeblendet, kann eine zweite mit ausgeblendet werden, damit sich die erste nicht aus der Summe errechnen lässt. Gezählt wird pro Tag, und Personen werden von einem Tag zum nächsten nicht wiedererkannt; „Personentage“ zählt deshalb die Personen jedes Tages zusammen. ',
  explain_totals: 'Summen enthalten die ausgeblendeten Zahlen.',
  explain_totals_hide:
    'Gruppen und Tage mit weniger als {k} Personen werden ausgelassen, daher passen Summen und Zeilen womöglich nicht zusammen.',
  explain_collects: 'Danach kann dieses Profil Zahlen aufschlüsseln: {list}.',
  explain_never:
    'Was es nie erfasst: Namen, IP-Adressen, die vollständigen Adressen von Seiten.',
  some_days_hidden: 'einige Tage ausgeblendet',
  some_hours_hidden: 'einige Stunden ausgeblendet',
  vs_previous: 'gegenüber dem Zeitraum davor',
  updating: 'Wird aktualisiert…',
  add_filter: '+ Filter',
  filter_by: 'Filtern nach',
  filter_route: 'Seite',
  filter_name: 'Ereignis',
  filter_referrer_host: 'Herkunft',
  filter_country: 'Land',
  filter_device: 'Gerät',
  filter_module: 'Modul',
  filter_chip: '{name}: {value}',
  remove_filter: 'Filter {chip} entfernen',
  filter_values: 'Werte für {name}',
  filter_none:
    'Für diesen Filter gibt es in diesem Zeitraum keine sichtbaren Werte.',
  value_unset: 'Nicht gesetzt',
  views_per_day: 'Aufrufe pro Tag',
  events_per_day: 'Ereignisse pro Tag',
  visitors_per_day: 'Personen pro Tag',
  unit_views: 'Aufrufe',
  unit_events: 'Ereignisse',
  unit_visitors: 'Personen',
  trend_metric: 'Anzeigen',
  top_pages: 'Häufigste Seiten',
  top_events: 'Häufigste Ereignisse',
  all_pages: 'Alle Seiten',
  all_events: 'Alle Ereignisse',
  change: 'Veränderung',
  change_partial: 'In diesem oder dem Zeitraum davor sind Tage ausgeblendet',
  change_hidden: 'Eine Zahl ist ausgeblendet',
  change_zero: 'Im Zeitraum davor gab es keine',
  change_missing:
    'Für einen Zeitraum fehlt die Zahl: keine oder zu wenige Personen',
  group_by: 'Gruppieren nach',
  group_route: 'Seite',
  group_module: 'Modul',
  search_routes: 'Seiten suchen',
  search_events: 'Ereignisse suchen',
  col_route: 'Seite',
  list_routes: 'Routen',
  entry_pages: 'Einstiegsseiten',
  col_entry_route: 'Einstiegsseite',
  entry_unknown: 'Mehrere Seiten in der ersten Stunde',
  single_page: 'Besuche mit nur einer Seite',
  single_page_share: 'Anteil der Besucher mit Seitenaufruf',
  single_page_hint:
    'Besucher, die an dem Tag nur eine Seite aufgerufen haben, je Tag; Tage werden nicht verknüpft.',
  too_many_filters:
    'Nicht angezeigt: zu viele Filter für diese Aufschlüsselung. Entfernen Sie einen Filter, um sie zu sehen.',
  filter_limit:
    'Es können keine weiteren Filter hinzugefügt werden. Entfernen Sie einen Filter, um einen anderen zu setzen.',
  list_events: 'Ereignisnamen',
  col_module: 'Modul',
  col_event: 'Ereignis',
  by_device: 'Nach Gerät',
  by_prop: 'Nach {prop}',
  route_views_per_day: 'Aufrufe pro Tag für diese Seite',
  event_per_day: 'Pro Tag',
  events_no_route:
    'Ereignisse haben keine Seite. Entfernen Sie den Seitenfilter, um Ereignisse zu sehen.',
  no_views_period: 'Keine Aufrufe in diesem Zeitraum.',
  empty_hide: 'Keine Gruppen mit mindestens {k} Personen in diesem Zeitraum.',
  last_period_with_data: 'Zum letzten Zeitraum mit Daten',
  all_hidden:
    'Alle Zahlen in diesem Zeitraum sind ausgeblendet: weniger als {k} Personen an jedem Tag.',
  reset_question: 'Auf die nächste erlaubte Frage zurücksetzen',
  segments_hidden: 'Nicht gezeichnet: Einige Teile sind ausgeblendet.',
  sort_by: 'Nach {column} sortieren',
  show_details: 'Details zu {row} anzeigen',
  total: 'Summe',
  show_as_table: 'Als Tabelle anzeigen',
  previous_period: 'Zeitraum davor',
  table_date: 'Datum',
  table_time: 'Zeit',
  days_hidden: {
    one: '{n} Tag ausgeblendet ({reasons})',
    other: '{n} Tage ausgeblendet ({reasons})',
  },
  hours_hidden: {
    one: '{n} Stunde ausgeblendet ({reasons})',
    other: '{n} Stunden ausgeblendet ({reasons})',
  },
  days_missing: {
    one: '{n} Tag ohne Zahl (keine oder weniger als {k} Personen)',
    other: '{n} Tage ohne Zahl (keine oder weniger als {k} Personen)',
  },
  hours_missing: {
    one: '{n} Stunde ohne Zahl (keine oder weniger als {k} Personen)',
    other: '{n} Stunden ohne Zahl (keine oder weniger als {k} Personen)',
  },
  previous_days_hidden: {
    one: '{n} Tag des Zeitraums davor ausgeblendet',
    other: '{n} Tage des Zeitraums davor ausgeblendet',
  },
  previous_hours_hidden: {
    one: '{n} Stunde des Zeitraums davor ausgeblendet',
    other: '{n} Stunden des Zeitraums davor ausgeblendet',
  },
  chart_summary: '{label}, {from} bis {to}.',
  chart_keys_hint:
    'Mit den Pfeiltasten links und rechts, Pos1 und Ende wechseln Sie zwischen den Punkten. Esc schließt die Details.',
  hidden_below_k_long: 'ausgeblendet, weniger als {k} Personen',
  hidden_complementary_long:
    'ausgeblendet, damit sich eine andere Zahl nicht errechnen lässt',
  previous_live: 'Zeitraum davor, {date}: {text}.',
  table: 'Tabelle',
  name_col: 'Name',
  details: 'Details',
  // Sources, devices, countries, unused, access log (#53)
  too_many_filters_view:
    'Diese Ansicht kann nicht so viele Filter verbinden. Entfernen Sie einen, um die Zahlen zu sehen.',
  direct_or_unknown: 'Direkt oder unbekannt',
  unknown: 'Unbekannt',
  source_col: 'Herkunft',
  device_col: 'Gerät',
  country_col: 'Land',
  device_desktop: 'Desktop',
  device_mobile: 'Mobil',
  device_tablet: 'Tablet',
  unused_title: 'Ungenutzt in den letzten {n} Tagen',
  unused_title_range: 'Ungenutzt im Zeitraum {range}',
  unused_pages_help:
    'Bekannte Seiten ganz ohne Aufrufe. Selten genutzte Seiten fehlen hier: Sie wurden genutzt, nur von weniger als {k} Personen pro Tag.',
  unused_events_help:
    'Bekannte Ereignisse, die nie eingetreten sind. Selten genutzte Ereignisse fehlen hier: Sie sind eingetreten, nur bei weniger als {k} Personen pro Tag.',
  unused_title_hide: 'Nicht aufgeführt in den letzten {n} Tagen',
  unused_title_range_hide: 'Nicht aufgeführt im Zeitraum {range}',
  unused_pages_help_hide:
    'Bekannte Seiten ohne Zeile: ungenutzt oder an jedem Tag von weniger als {k} Personen genutzt.',
  unused_events_help_hide:
    'Bekannte Ereignisse ohne Zeile: nie eingetreten oder an jedem Tag bei weniger als {k} Personen eingetreten.',
  unused_none_pages_hide:
    'Jede bekannte Seite ist in diesem Zeitraum aufgeführt.',
  unused_none_events_hide:
    'Jedes bekannte Ereignis ist in diesem Zeitraum aufgeführt.',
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
  al_export: 'CSV exportieren',
  al_exporting: 'Wird exportiert…',
  al_export_failed: 'Der Export ist fehlgeschlagen.',
  al_export_large:
    'Das Protokoll ist zu groß für einen einzelnen Export. Exportieren Sie es aus der Datenbank.',
  al_more: 'Mehr laden',
  al_more_failed: 'Weitere Einträge konnten nicht geladen werden.',
  al_loaded: {
    one: '1 weiterer Eintrag geladen.',
    other: '{n} weitere Einträge geladen.',
  },
  al_empty: 'Noch keine Einträge.',
  al_raw: 'Frage wie gesendet anzeigen',
  al_table: 'Einträge des Zugriffsprotokolls',
  outcome_answered: 'Beantwortet',
  outcome_refused: 'Abgelehnt',
  outcome_unknown: 'Unbekannt',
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
  al_no_match: 'Kein Eintrag passt zu den Filtern.',
  al_export_note: 'Der Export enthält die Einträge, die zu den Filtern passen.',
  al_actor_hint: 'Genauer Name',
  outcome_not_allowed: 'Vom Profil nicht erlaubt',
  outcome_invalid: 'Ungültige Frage',
};

export type Key = keyof typeof en;
/** The catalog's keys, to look up a key built from data. */
export const CATALOG_KEYS: Record<string, true> = Object.fromEntries(
  Object.keys(en).map((k) => [k, true]),
);
const catalogs: Record<Locale, Record<Key, Message>> = { en, de };

/** `de`, `de-AT` and so on give `de`; anything else gives `en`. */
export function pickLocale(attr: string, pageLang: string): Locale {
  const tag = (attr || pageLang).toLowerCase();
  return tag === 'de' || tag.startsWith('de-') ? 'de' : 'en';
}

/**
 * A message with `{name}` placeholders. A message with `one` and `other`
 * forms is chosen by `Intl.PluralRules` from `params.n`.
 */
export function t(
  locale: Locale,
  key: Key,
  params: Record<string, string | number> = {},
): string {
  const m = catalogs[locale][key];
  let text: string;
  if (typeof m === 'string') text = m;
  else {
    const n = Number(params['n'] ?? 0);
    text =
      fmt(locale, 'plural', () => new Intl.PluralRules(locale)).select(n) ===
      'one'
        ? m.one
        : m.other;
  }
  return text.replace(/\{(\w+)\}/g, (_, name: string) =>
    String(params[name] ?? ''),
  );
}

const day = (s: string) => new Date(`${s}T00:00:00Z`);

const formatters = new Map<string, unknown>();
/** One `Intl` formatter per kind and locale: building one costs far more than using it. */
function fmt<T>(locale: Locale, kind: string, make: () => T): T {
  const key = `${kind}:${locale}`;
  let f = formatters.get(key) as T | undefined;
  if (f === undefined) {
    f = make();
    formatters.set(key, f);
  }
  return f;
}

export const formatNumber = (locale: Locale, n: number) =>
  fmt(locale, 'number', () => new Intl.NumberFormat(locale)).format(n);

/** A UTC day or instant as "3 Dec". */
export const formatShortDate = (locale: Locale, at: string | number) =>
  fmt(
    locale,
    'short-date',
    () =>
      new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }),
  ).format(typeof at === 'string' && at.length === 10 ? day(at) : new Date(at));

/** An instant as "1 Dec, 00:14 UTC". */
export const formatDateTime = (locale: Locale, at: string | number) =>
  fmt(
    locale,
    'date-time',
    () =>
      new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC',
        timeZoneName: 'short',
      }),
  ).format(new Date(at));

/** "3 Nov – 2 Dec 2026" for inclusive UTC days. */
export const formatRange = (locale: Locale, from: string, to: string) =>
  fmt(
    locale,
    'range',
    () =>
      new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }),
  ).formatRange(day(from), day(to));

export const formatList = (locale: Locale, items: string[]) =>
  fmt(
    locale,
    'list',
    () => new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }),
  ).format(items);

/** An instant as "00:00" in UTC. */
export const formatTime = (locale: Locale, at: number) =>
  fmt(
    locale,
    'time',
    () =>
      new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC',
      }),
  ).format(new Date(at));

/** A short axis number, for example "1.2K". */
export const formatCompact = (locale: Locale, n: number) =>
  fmt(
    locale,
    'compact',
    () => new Intl.NumberFormat(locale, { notation: 'compact' }),
  ).format(n);

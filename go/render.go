package zaehlwerk

import (
	"fmt"
	"strings"
)

// Locale is a language of the compliance annex: "en" or "de".
type Locale string

// The locales RenderCompliance writes.
const (
	English Locale = "en"
	German  Locale = "de"
)

// words is everything a locale says; each sentence reads one field of
// the description.
type words struct {
	title, intro   string
	headings       [7]string
	purpose        string
	limits         func(d *Description) []string
	pageViewsLabel string
	eventsLabel    string
	yes, no        string
	fields         func(d *Description) []fieldRow
	pageViews      func(d *Description) []string
	events         func(d *Description) []string
	never          map[string]string
	hostValues     string
	withoutPerson  string
	retention      func(d *Description) []string
	answers        func(d *Description) []string
	access         func(d *Description) []string
	fingerprint    func(d *Description) []string
}

type fieldRow struct {
	name   string
	on     bool
	detail string
}

func code(s string) string { return "`" + s + "`" }

func list(items []string) string {
	out := make([]string, len(items))
	for i, s := range items {
		out[i] = code(s)
	}
	return strings.Join(out, ", ")
}

func plural(n int, one, many string) string {
	if n == 1 {
		return fmt.Sprintf("%d %s", n, one)
	}
	return fmt.Sprintf("%d %s", n, many)
}

func contains(items []string, s string) bool {
	for _, i := range items {
		if i == s {
			return true
		}
	}
	return false
}

func ifThen(ok bool, s string) string {
	if ok {
		return s
	}
	return ""
}

func orElse(ok bool, a, b string) string {
	if ok {
		return a
	}
	return b
}

func maybe(ok bool, lines ...string) []string {
	if ok {
		return lines
	}
	return nil
}

func join(parts ...[]string) []string {
	var out []string
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

// collectorRoutes words the routes a collector accepts.
func collectorRoutes(r CollectorRoutes, hostRule, anyRoute, none, only string) string {
	switch {
	case r.Kind == "host_rule":
		return hostRule
	case r.Kind == "any":
		return anyRoute
	case len(r.List) == 0:
		return none
	}
	return only + list(r.List)
}

var en = words{
	title: "Usage analytics: description of the processing",
	intro: "This document describes how the usage analytics software Zählwerk behaves in the configuration named under 7. It is generated from that configuration. It describes the software, not the legal position: the legal assessment stays with the parties.",
	headings: [7]string{
		"1. Purpose and limits",
		"2. Data recorded",
		"3. Data never recorded",
		"4. Retention and deletion",
		"5. Evaluation and k-anonymity",
		"6. Access and logging",
		"7. Configuration",
	},
	purpose: "_Purpose: to be filled in by the operator._",
	limits: func(d *Description) []string {
		custom := ""
		if d.Profile.Custom {
			custom = " The operator defined this profile" + ifThen(d.Profile.Extends != "", ", based on "+code(d.Profile.Extends)) + "; its rules are listed in this document."
		}
		k := "Figures are shown whatever the size of the group (k = 1)."
		if d.Answers.K.Value > 1 {
			k = fmt.Sprintf("No evaluation shows a figure for a group of fewer than %d distinct visitors (for the limits of this, see 5).", d.Answers.K.Value) +
				ifThen(len(d.Events.WithoutPerson) > 0, " Events with no person behind them are the exception (see 2 and 5).")
		}
		return []string{
			fmt.Sprintf("Profile %s (%s).%s A setting that would weaken it is refused when the application starts.", code(d.Profile.ID), d.Profile.For, custom),
			orElse(d.Answers.PerPersonViews, "Some views show data for one person.", "No view shows data for one person."),
			k,
		}
	},
	pageViewsLabel: "**Page views**",
	eventsLabel:    "**Events**",
	yes:            "recorded",
	no:             "not recorded",
	fields: func(d *Description) []fieldRow {
		ids := make([]string, len(d.Visitor.Identity))
		for i, s := range d.Visitor.Identity {
			ids[i] = orElse(s == "user_id", "the user id passed by the application", "IP address and user agent")
		}
		return []fieldRow{
			{"Time", true, "Truncated to the " + orElse(d.Fields.Time == "day", "day", "hour") + " (UTC)"},
			{"Page or event", true, "The route template of a page (for example `/items/:id`), or the name of an event"},
			{"Event properties", true, "Only the allowed keys listed below; values are short texts, numbers or yes/no"},
			{"Visitor", true, "A hash of " + strings.Join(ids, ", or else ") + ", salted with a random value that is replaced every day; it cannot link a person across days"},
			{"Referrer", d.Fields.ReferrerHost, "The host name only, never the path"},
			{"Country", d.Fields.Country, "Looked up from the IP address by a function of the application"},
			{"Device class", d.Fields.DeviceClass, "Desktop, mobile or tablet, from the user agent; no browser versions"},
		}
	},
	pageViews: func(d *Description) []string {
		server := map[string]string{
			"html": "responses that are HTML pages", "all": "every request that matches a route",
			"none": "none", "host_rule": "requests the application selects",
		}[d.PageViews.Server]
		c := d.PageViews.Collector
		browser := "Page views from the browser: off."
		if c.Enabled {
			browser = "Page views from the browser: on, " + collectorRoutes(c.Routes,
				"for routes the application accepts", "for any route template", "for no route", "only for these routes: ") + "."
		}
		return join(
			[]string{"Server page views: " + server + ". Requests from known bots, recognised by their user agent, are not recorded as page views."},
			maybe(len(d.PageViews.ExcludedRoutes) > 0, "Never recorded: "+list(d.PageViews.ExcludedRoutes)+"."),
			[]string{browser},
		)
	},
	events: func(d *Description) []string {
		out := []string{"No events are declared."}
		if len(d.Events.Declared) > 0 {
			out = nil
			for _, n := range d.Events.Declared {
				out = append(out, "Event "+code(n)+": "+
					ifThen(contains(d.Events.WithoutPerson, n), "no person behind it, so recorded without a visitor; ")+
					orElse(len(d.Events.Props[n]) > 0, "properties "+list(d.Events.Props[n]), "no properties")+".")
			}
		}
		return append(out, "An event name the application sends that is not declared is recorded without properties.")
	},
	never: map[string]string{
		"full_urls":                 "Full addresses (URLs) of pages",
		"query_strings":             "Query strings",
		"ip_addresses":              "IP addresses",
		"user_agents":               "User agents (browser and system details)",
		"visitor_user_ids":          "User ids or names of visitors (a user id is only used for the daily hash)",
		"cookies_or_device_storage": "Cookies or anything else stored on the device",
		"referrer_host":             "The referring site",
		"utm_source":                "Campaign parameters (UTM)",
		"country":                   "Country",
	},
	hostValues:    "Property values are passed by the application. The operator makes sure they contain no personal data. Any property not listed under 2 is dropped when it arrives.",
	withoutPerson: "The operator declares which events have no person behind them (marked under 2) and makes sure that no person causes them. Such an event is recorded without reading the request: no IP address, user agent or user id.",
	retention: func(d *Description) []string {
		r := d.Retention
		raw := "Single events with their visitor hash: until day close, shortly after midnight UTC. After that only daily figures remain."
		if !r.RawEvents.DayClose {
			raw = "Single events with their visitor hash: " + plural(r.RawEvents.Days, "day", "days") + "."
		}
		span := orElse(r.RawEvents.DayClose, " and single events are", " is")
		jobs := map[string]string{
			"auto":        "Deletion runs automatically in the application.",
			"manual":      "The application runs deletion itself and must do so at least once a day; any later use of the analytics also starts a missed day close.",
			"host_driver": "Deletion runs as workflows in the operator's job system; Zählwerk still starts them on time and checks for an overdue day close.",
		}[r.Jobs]
		fig := func(label string, m MonthsOrOff) string {
			if m.Off {
				return label + ": not kept."
			}
			return label + ": " + plural(m.Months, "month", "months") + "."
		}
		return join(
			[]string{raw, "The daily salt: deleted at day close.", fig("Hourly figures", r.RollupHourMonths), fig("Daily figures", r.RollupDayMonths)},
			maybe(d.Access.AccessLog.Enabled, "Access log: Zählwerk deletes no entries; the operator decides how long it is kept."),
			[]string{"Day close and deletion run as jobs. Until day close has run for a day, that day's salt" + span + " still stored. Day close counts as overdue two hours after midnight UTC; the next use of the analytics then starts it.", jobs},
		)
	},
	answers: func(d *Description) []string {
		a := d.Answers
		rows := "Rows for fewer than k visitors are shown without numbers. Where such a row could be worked out from the others, a further row is shown without numbers as well."
		if a.RowsBelowK == "left_out" {
			rows = "Rows for fewer than k visitors are left out entirely and neither shown nor counted. Where a hidden row could be worked out from the others, a further row is left out as well."
		}
		return join(
			[]string{
				"Smallest time unit in any answer: one " + a.TimeResolution + ".",
				fmt.Sprintf("k = %d (the profile requires at least %d).", a.K.Value, a.K.Min),
				rows,
			},
			maybe(len(d.Events.WithoutPerson) > 0, "Events with no person behind them ("+list(d.Events.WithoutPerson)+") are counted exactly, also below k. A row that also counts other events follows k."),
			[]string{
				"This holds within one evaluation. Comparing different evaluations of the same days (for example a total and a breakdown) can show the sum of hidden figures, and in some cases one hidden figure. k is the main protection; it can be raised.",
				"Visitors over several days are counted as visitor-days, because a person cannot be linked from one day to the next.",
				fmt.Sprintf("One question covers at most %d days.", a.MaxPeriodDays),
			},
		)
	},
	access: func(d *Description) []string {
		log := d.Access.AccessLog
		entry := "No access log is kept. A hook of the application (`onAccess`), if it has one, still receives each question that passes the check."
		if log.Enabled {
			entry = "Every question that passes the authorisation check is logged, whether it is answered or refused" +
				ifThen(log.Required, "; the profile does not allow turning this off") +
				". Requests the check refuses are not logged. An entry holds the time, the application, the id of the person asking as the application passes it (or `anonymous`), the kind of access (figures or access log), the question as asked, and whether it was answered; never the answer."
		}
		return join(
			[]string{"Every request for data passes the authorisation check of the application before it is answered. The page and script of the dashboard hold no data and are served without it. Questions the application asks in its own code are its own responsibility.", entry},
			maybe(log.Exportable, "The access log can be exported, for example for the works council."),
		)
	},
	fingerprint: func(d *Description) []string {
		return join(
			[]string{
				fmt.Sprintf("Zählwerk %s, profile %s, application %s.", d.Software.Version, code(d.Profile.ID), code(d.App)),
				fmt.Sprintf("Fingerprint: %s. If the running configuration has a different fingerprint, this description no longer applies.", code(d.Fingerprint)),
			},
			maybe(d.Clock == "host", "Times come from a clock the application provides, not from the system clock. This setting is meant for demonstration and test instances."),
		)
	},
}

var deProfileFor = map[string]string{
	"public-site":     "öffentliche Websites",
	"product":         "Anwendungen für Kunden",
	"internal-betrvg": "von Beschäftigten genutzte Werkzeuge",
	"workforce":       "von Beschäftigten genutzte Werkzeuge",
}

var de = words{
	title: "Nutzungsanalyse: Beschreibung der Verarbeitung",
	intro: "Dieses Dokument beschreibt, wie sich die Software Zählwerk zur Nutzungsanalyse in der unter 7. genannten Konfiguration verhält. Es wird aus dieser Konfiguration erzeugt. Es beschreibt die Software, nicht die Rechtslage: Die rechtliche Bewertung bleibt bei den Parteien.",
	headings: [7]string{
		"1. Zweck und Grenzen",
		"2. Erfasste Daten",
		"3. Nie erfasste Daten",
		"4. Aufbewahrung und Löschung",
		"5. Auswertung und k-Anonymität",
		"6. Zugriff und Protokollierung",
		"7. Konfiguration",
	},
	purpose: "_Zweck: vom Betreiber zu ergänzen._",
	limits: func(d *Description) []string {
		label := d.Profile.For
		if !d.Profile.Custom {
			if l, ok := deProfileFor[d.Profile.ID]; ok {
				label = l
			}
		}
		custom := ""
		if d.Profile.Custom {
			custom = " Der Betreiber hat dieses Profil festgelegt" + ifThen(d.Profile.Extends != "", ", auf Grundlage von "+code(d.Profile.Extends)) + "; seine Regeln stehen in diesem Dokument."
		}
		k := "Zahlen werden unabhängig von der Größe der Gruppe angezeigt (k = 1)."
		if d.Answers.K.Value > 1 {
			k = fmt.Sprintf("Keine Auswertung zeigt eine Zahl für eine Gruppe von weniger als %d verschiedenen Besuchern (zu den Grenzen siehe 5.).", d.Answers.K.Value) +
				ifThen(len(d.Events.WithoutPerson) > 0, " Ausgenommen sind Ereignisse ohne Person dahinter (siehe 2. und 5.).")
		}
		return []string{
			fmt.Sprintf("Profil %s (%s).%s Eine Einstellung, die es abschwächen würde, wird beim Start der Anwendung abgewiesen.", code(d.Profile.ID), label, custom),
			orElse(d.Answers.PerPersonViews, "Einige Ansichten zeigen Daten zu einer einzelnen Person.", "Keine Ansicht zeigt Daten zu einer einzelnen Person."),
			k,
		}
	},
	pageViewsLabel: "**Seitenaufrufe**",
	eventsLabel:    "**Ereignisse**",
	yes:            "erfasst",
	no:             "nicht erfasst",
	fields: func(d *Description) []fieldRow {
		ids := make([]string, len(d.Visitor.Identity))
		for i, s := range d.Visitor.Identity {
			ids[i] = orElse(s == "user_id", "der von der Anwendung übergebenen Benutzerkennung", "IP-Adresse und User-Agent")
		}
		return []fieldRow{
			{"Zeitpunkt", true, "Auf " + orElse(d.Fields.Time == "day", "den Tag", "die Stunde") + " gekürzt (UTC)"},
			{"Seite oder Ereignis", true, "Die Routenvorlage einer Seite (zum Beispiel `/items/:id`) oder der Name eines Ereignisses"},
			{"Eigenschaften von Ereignissen", true, "Nur die unten genannten zugelassenen Schlüssel; Werte sind kurze Texte, Zahlen oder ja/nein"},
			{"Besucher", true, "Ein Hashwert aus " + strings.Join(ids, ", sonst aus ") + ", gesalzen mit einem Zufallswert, der täglich ersetzt wird; er kann eine Person nicht über Tage hinweg verknüpfen"},
			{"Verweisende Seite", d.Fields.ReferrerHost, "Nur der Hostname, nie der Pfad"},
			{"Land", d.Fields.Country, "Von einer Funktion der Anwendung aus der IP-Adresse ermittelt"},
			{"Geräteklasse", d.Fields.DeviceClass, "Desktop, Mobilgerät oder Tablet, aus dem User-Agent; keine Browserversionen"},
		}
	},
	pageViews: func(d *Description) []string {
		server := map[string]string{
			"html": "Antworten, die HTML-Seiten sind", "all": "jede Anfrage, die zu einer Route passt",
			"none": "keine", "host_rule": "Anfragen, die die Anwendung auswählt",
		}[d.PageViews.Server]
		c := d.PageViews.Collector
		browser := "Seitenaufrufe aus dem Browser: aus."
		if c.Enabled {
			browser = "Seitenaufrufe aus dem Browser: an, " + collectorRoutes(c.Routes,
				"für Routen, die die Anwendung zulässt", "für jede Routenvorlage", "für keine Route", "nur für diese Routen: ") + "."
		}
		return join(
			[]string{"Seitenaufrufe auf dem Server: " + server + ". Anfragen bekannter Bots, erkannt am User-Agent, werden nicht als Seitenaufrufe erfasst."},
			maybe(len(d.PageViews.ExcludedRoutes) > 0, "Nie erfasst: "+list(d.PageViews.ExcludedRoutes)+"."),
			[]string{browser},
		)
	},
	events: func(d *Description) []string {
		out := []string{"Es sind keine Ereignisse festgelegt."}
		if len(d.Events.Declared) > 0 {
			out = nil
			for _, n := range d.Events.Declared {
				out = append(out, "Ereignis "+code(n)+": "+
					ifThen(contains(d.Events.WithoutPerson, n), "ohne Person dahinter, daher ohne Besucher erfasst; ")+
					orElse(len(d.Events.Props[n]) > 0, "Eigenschaften "+list(d.Events.Props[n]), "keine Eigenschaften")+".")
			}
		}
		return append(out, "Ein Ereignisname, den die Anwendung sendet, der aber nicht festgelegt ist, wird ohne Eigenschaften erfasst.")
	},
	never: map[string]string{
		"full_urls":                 "Vollständige Adressen (URLs) von Seiten",
		"query_strings":             "Abfrageparameter (Query-Strings)",
		"ip_addresses":              "IP-Adressen",
		"user_agents":               "User-Agents (Angaben zu Browser und System)",
		"visitor_user_ids":          "Benutzerkennungen oder Namen von Besuchern (eine Benutzerkennung dient nur dem täglichen Hashwert)",
		"cookies_or_device_storage": "Cookies oder andere auf dem Gerät gespeicherte Daten",
		"referrer_host":             "Die verweisende Seite",
		"utm_source":                "Kampagnenparameter (UTM)",
		"country":                   "Land",
	},
	hostValues:    "Werte von Eigenschaften übergibt die Anwendung. Der Betreiber stellt sicher, dass sie keine personenbezogenen Daten enthalten. Jede Eigenschaft, die unter 2. nicht genannt ist, wird beim Eingang verworfen.",
	withoutPerson: "Welche Ereignisse keine Person dahinter haben, legt der Betreiber fest (unter 2. gekennzeichnet); er stellt sicher, dass keine Person sie auslöst. Ein solches Ereignis wird erfasst, ohne die Anfrage zu lesen: ohne IP-Adresse, User-Agent und Benutzerkennung.",
	retention: func(d *Description) []string {
		r := d.Retention
		raw := "Einzelne Ereignisse mit ihrem Besucher-Hashwert: bis zum Tagesabschluss kurz nach Mitternacht UTC. Danach bleiben nur Tageszahlen."
		if !r.RawEvents.DayClose {
			raw = "Einzelne Ereignisse mit ihrem Besucher-Hashwert: " + plural(r.RawEvents.Days, "Tag", "Tage") + "."
		}
		span := orElse(r.RawEvents.DayClose, "sind Salz und einzelne Ereignisse", "ist das Salz")
		jobs := map[string]string{
			"auto":        "Die Löschung läuft automatisch in der Anwendung.",
			"manual":      "Die Anwendung führt die Löschung selbst aus und muss das mindestens einmal täglich tun; jede spätere Nutzung der Analyse startet einen versäumten Tagesabschluss ebenfalls.",
			"host_driver": "Die Löschung läuft als Workflows im Auftragssystem des Betreibers; Zählwerk startet sie weiterhin rechtzeitig und prüft, ob ein Tagesabschluss überfällig ist.",
		}[r.Jobs]
		fig := func(label string, m MonthsOrOff) string {
			if m.Off {
				return label + ": werden nicht aufbewahrt."
			}
			return label + ": " + plural(m.Months, "Monat", "Monate") + "."
		}
		return join(
			[]string{raw, "Das tägliche Salz: wird beim Tagesabschluss gelöscht.", fig("Stundenzahlen", r.RollupHourMonths), fig("Tageszahlen", r.RollupDayMonths)},
			maybe(d.Access.AccessLog.Enabled, "Zugriffsprotokoll: Zählwerk löscht keine Einträge; wie lange es aufbewahrt wird, entscheidet der Betreiber."),
			[]string{"Tagesabschluss und Löschung laufen als Aufträge. Bis der Tagesabschluss für einen Tag gelaufen ist, " + span + " dieses Tages noch gespeichert. Der Tagesabschluss gilt zwei Stunden nach Mitternacht UTC als überfällig; die nächste Nutzung der Analyse startet ihn dann.", jobs},
		)
	},
	answers: func(d *Description) []string {
		a := d.Answers
		rows := "Zeilen mit weniger als k Besuchern werden ohne Zahlen angezeigt. Ließe sich eine solche Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls ohne Zahlen angezeigt."
		if a.RowsBelowK == "left_out" {
			rows = "Zeilen mit weniger als k Besuchern werden ganz weggelassen und weder angezeigt noch mitgezählt. Ließe sich eine weggelassene Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls weggelassen."
		}
		return join(
			[]string{
				"Kleinste Zeiteinheit einer Antwort: " + orElse(a.TimeResolution == "day", "ein Tag", "eine Stunde") + ".",
				fmt.Sprintf("k = %d (das Profil verlangt mindestens %d).", a.K.Value, a.K.Min),
				rows,
			},
			maybe(len(d.Events.WithoutPerson) > 0, "Ereignisse ohne Person dahinter ("+list(d.Events.WithoutPerson)+") werden genau gezählt, auch unter k. Eine Zeile, die auch andere Ereignisse zählt, folgt k."),
			[]string{
				"Das gilt innerhalb einer Auswertung. Ein Vergleich verschiedener Auswertungen derselben Tage (zum Beispiel einer Summe und einer Aufschlüsselung) kann die Summe verborgener Zahlen zeigen, in manchen Fällen auch eine einzelne verborgene Zahl. k ist der wichtigste Schutz; es kann erhöht werden.",
				"Besucher über mehrere Tage werden als Besuchertage gezählt, weil eine Person nicht von einem Tag zum nächsten verknüpft werden kann.",
				fmt.Sprintf("Eine Abfrage umfasst höchstens %d Tage.", a.MaxPeriodDays),
			},
		)
	},
	access: func(d *Description) []string {
		log := d.Access.AccessLog
		entry := "Es wird kein Zugriffsprotokoll geführt. Eine Funktion der Anwendung (`onAccess`), falls vorhanden, erhält trotzdem jede Abfrage, die die Prüfung passiert."
		if log.Enabled {
			entry = "Jede Abfrage, die die Berechtigungsprüfung passiert, wird protokolliert, ob sie beantwortet oder abgelehnt wird" +
				ifThen(log.Required, "; das Profil erlaubt nicht, dies abzuschalten") +
				". Anfragen, die die Prüfung ablehnt, werden nicht protokolliert. Ein Eintrag enthält den Zeitpunkt, die Anwendung, die Kennung der fragenden Person, wie die Anwendung sie übergibt (oder `anonymous`), die Art des Zugriffs (Zahlen oder Zugriffsprotokoll), die Abfrage wie gestellt und ob sie beantwortet wurde; nie die Antwort."
		}
		return join(
			[]string{"Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie beantwortet wird. Seite und Skript des Dashboards enthalten keine Daten und werden ohne sie ausgeliefert. Abfragen, die die Anwendung in ihrem eigenen Code stellt, verantwortet sie selbst.", entry},
			maybe(log.Exportable, "Das Zugriffsprotokoll kann exportiert werden, zum Beispiel für den Betriebsrat."),
		)
	},
	fingerprint: func(d *Description) []string {
		return join(
			[]string{
				fmt.Sprintf("Zählwerk %s, Profil %s, Anwendung %s.", d.Software.Version, code(d.Profile.ID), code(d.App)),
				fmt.Sprintf("Fingerprint: %s. Hat die laufende Konfiguration einen anderen Fingerprint, gilt diese Beschreibung nicht mehr.", code(d.Fingerprint)),
			},
			maybe(d.Clock == "host", "Zeitangaben stammen aus einer Uhr, die die Anwendung vorgibt, nicht aus der Systemuhr. Diese Einstellung ist für Demonstrations- und Testinstanzen gedacht."),
		)
	},
}

func bullets(lines []string) string {
	out := make([]string, len(lines))
	for i, l := range lines {
		out[i] = "- " + l
	}
	return strings.Join(out, "\n")
}

// RenderCompliance renders a description as Markdown with fixed headings,
// for use as or in an annex to a works agreement. The operator fills in
// the purpose. An unknown locale renders English.
func RenderCompliance(d *Description, locale Locale) string {
	if d.Software == nil {
		cp := *d
		cp.Software = &Software{Name: "zaehlwerk", Version: Version}
		d = &cp
	}
	w := &en
	if locale == German {
		w = &de
	}
	var rows []string
	for _, f := range w.fields(d) {
		if f.on {
			rows = append(rows, fmt.Sprintf("**%s:** %s. %s.", f.name, w.yes, f.detail))
		} else {
			rows = append(rows, fmt.Sprintf("**%s:** %s.", f.name, w.no))
		}
	}
	never := make([]string, len(d.NeverRecorded))
	for i, n := range d.NeverRecorded {
		never[i] = n
		if s, ok := w.never[n]; ok {
			never[i] = s
		}
	}
	h := w.headings
	parts := []string{
		"# " + w.title,
		w.intro,
		"## " + h[0],
		w.purpose + "\n\n" + bullets(w.limits(d)),
		"## " + h[1],
		bullets(rows),
		w.pageViewsLabel + "\n\n" + bullets(w.pageViews(d)),
		w.eventsLabel + "\n\n" + bullets(w.events(d)),
		"## " + h[2],
		bullets(never),
		w.hostValues,
	}
	if len(d.Events.WithoutPerson) > 0 {
		parts = append(parts, w.withoutPerson)
	}
	parts = append(parts,
		"## "+h[3], bullets(w.retention(d)),
		"## "+h[4], bullets(w.answers(d)),
		"## "+h[5], bullets(w.access(d)),
		"## "+h[6], bullets(w.fingerprint(d)),
	)
	return strings.Join(parts, "\n\n") + "\n"
}

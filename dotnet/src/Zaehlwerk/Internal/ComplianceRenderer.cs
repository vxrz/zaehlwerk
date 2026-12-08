using System.Globalization;

namespace Zaehlwerk.Internal;

/// <summary>
/// Renders a description as the Markdown annex. Each sentence reads one
/// field of the description; the words are those of the TypeScript SDK.
/// </summary>
internal static class ComplianceRenderer
{
    private sealed record Words(
        string Title,
        string Intro,
        string[] Headings,
        string Purpose,
        Func<ComplianceDescription, List<string>> Limits,
        string PageViewsLabel,
        string EventsLabel,
        string Yes,
        string No,
        Func<ComplianceDescription, List<(string Name, bool On, string Detail)>> Fields,
        Func<ComplianceDescription, List<string>> PageViews,
        Func<ComplianceDescription, List<string>> Events,
        Dictionary<string, string> Never,
        string HostValues,
        string WithoutPerson,
        Func<ComplianceDescription, List<string>> Retention,
        Func<ComplianceDescription, List<string>> Answers,
        Func<ComplianceDescription, List<string>> Access,
        Func<ComplianceDescription, List<string>> Fingerprint);

    private static string Code(string s) => $"`{s}`";

    private static string N(int n) => n.ToString(CultureInfo.InvariantCulture);

    private static string Plural(int n, string one, string many) => $"{N(n)} {(n == 1 ? one : many)}";

    private static string List(IEnumerable<string> items) => string.Join(", ", items.Select(Code));

    private static IReadOnlyList<string> NoPerson(ComplianceDescription d) => d.Events.WithoutPerson;

    private static IReadOnlyList<string> PropsOf(ComplianceDescription d, string name) =>
        d.Events.Props.TryGetValue(name, out var keys) ? keys : [];

    private static string VisitorText(ComplianceDescription d, string userId, string ipUa, string separator) =>
        string.Join(separator, d.Visitor.Identity.Select(s => s == IdentitySource.UserId ? userId : ipUa));

    private static readonly Words En = new(
        Title: "Usage analytics: description of the processing",
        Intro: "This document describes how the usage analytics software Zählwerk behaves in the configuration named under 7. It is generated from that configuration. It describes the software, not the legal position: the legal assessment stays with the parties.",
        Headings:
        [
            "1. Purpose and limits",
            "2. Data recorded",
            "3. Data never recorded",
            "4. Retention and deletion",
            "5. Evaluation and k-anonymity",
            "6. Access and logging",
            "7. Configuration",
        ],
        Purpose: "_Purpose: to be filled in by the operator._",
        Limits: d =>
        [
            $"Profile {Code(d.Profile.Id)} ({d.Profile.For}).{(d.Profile.Custom ? $" The operator defined this profile{(d.Profile.Extends is null ? string.Empty : $", based on {Code(d.Profile.Extends)}")}; its rules are listed in this document." : string.Empty)} A setting that would weaken it is refused when the application starts.",
            d.Answers.PerPersonViews
                ? "Some views show data for one person."
                : "No view shows data for one person.",
            d.Answers.K > 1
                ? $"No evaluation shows a figure for a group of fewer than {N(d.Answers.K)} distinct visitors (for the limits of this, see 5).{(NoPerson(d).Count > 0 ? " Events with no person behind them are the exception (see 2 and 5)." : string.Empty)}"
                : "Figures are shown whatever the size of the group (k = 1).",
        ],
        PageViewsLabel: "**Page views**",
        EventsLabel: "**Events**",
        Yes: "recorded",
        No: "not recorded",
        Fields: d =>
        [
            ("Time", true, $"Truncated to the {(d.Fields.Time == TimeResolution.Day ? "day" : "hour")} (UTC)"),
            ("Page or event", true, "The route template of a page (for example `/items/:id`), or the name of an event"),
            ("Event properties", true, "Only the allowed keys listed below; values are short texts, numbers or yes/no"),
            ("Visitor", true, $"A hash of {VisitorText(d, "the user id passed by the application", "IP address and user agent", ", or else ")}, salted with a random value that is replaced every day; it cannot link a person across days"),
            ("Referrer", d.Fields.ReferrerHost, "The host name only, never the path"),
            ("Country", d.Fields.Country, "Looked up from the IP address by a function of the application"),
            ("Device class", true, "Desktop, mobile or tablet, from the user agent; no browser versions"),
        ],
        PageViews: d =>
        [
            $"Server page views: {d.PageViews.Server switch
            {
                "html" => "responses that are HTML pages",
                "all" => "every request that matches a route",
                "none" => "none",
                _ => "requests the application selects",
            }}. Requests from known bots, recognised by their user agent, are not recorded as page views.",
            .. d.PageViews.ExcludedRoutes.Count > 0 ? [$"Never recorded: {List(d.PageViews.ExcludedRoutes)}."] : Array.Empty<string>(),
            d.PageViews.Collector.Enabled
                ? $"Page views from the browser: on, {CollectorRoutesText(d, "for routes the application accepts", "for any route template", "for no route", "only for these routes: ")}."
                : "Page views from the browser: off.",
        ],
        Events: d =>
        [
            .. d.Events.Declared.Count == 0
                ? ["No events are declared."]
                : d.Events.Declared.Select(n =>
                    $"Event {Code(n)}: {(NoPerson(d).Contains(n) ? "no person behind it, so recorded without a visitor; " : string.Empty)}{(PropsOf(d, n).Count > 0 ? $"properties {List(PropsOf(d, n))}" : "no properties")}."),
            "An event name the application sends that is not declared is recorded without properties.",
        ],
        Never: new()
        {
            ["full_urls"] = "Full addresses (URLs) of pages",
            ["query_strings"] = "Query strings",
            ["ip_addresses"] = "IP addresses",
            ["user_agents"] = "User agents (browser and system details)",
            ["visitor_user_ids"] = "User ids or names of visitors (a user id is only used for the daily hash)",
            ["cookies_or_device_storage"] = "Cookies or anything else stored on the device",
            ["referrer_host"] = "The referring site",
            ["utm_source"] = "Campaign parameters (UTM)",
            ["country"] = "Country",
        },
        HostValues: "Property values are passed by the application. The operator makes sure they contain no personal data. Any property not listed under 2 is dropped when it arrives.",
        WithoutPerson: "The operator declares which events have no person behind them (marked under 2) and makes sure that no person causes them. Such an event is recorded without reading the request: no IP address, user agent or user id.",
        Retention: d =>
        [
            d.Retention.RawEvents.IsDayClose
                ? "Single events with their visitor hash: until day close, shortly after midnight UTC. After that only daily figures remain."
                : $"Single events with their visitor hash: {Plural(d.Retention.RawEvents.Days, "day", "days")}.",
            "The daily salt: deleted at day close.",
            d.Retention.RollupHourMonths is { } h ? $"Hourly figures: {Plural(h, "month", "months")}." : "Hourly figures: not kept.",
            d.Retention.RollupDayMonths is { } m ? $"Daily figures: {Plural(m, "month", "months")}." : "Daily figures: not kept.",
            .. d.Access.LogEnabled
                ? ["Access log: Zählwerk deletes no entries; the operator decides how long it is kept."]
                : Array.Empty<string>(),
            $"Day close and deletion run as jobs. Until day close has run for a day, that day's salt{(d.Retention.RawEvents.IsDayClose ? " and single events are" : " is")} still stored. Day close counts as overdue two hours after midnight UTC; the next use of the analytics then starts it.",
            d.Retention.Jobs switch
            {
                "auto" => "Deletion runs automatically in the application.",
                "manual" => "The application runs deletion itself and must do so at least once a day; any later use of the analytics also starts a missed day close.",
                _ => "Deletion runs as workflows in the operator's job system; Zählwerk still starts them on time and checks for an overdue day close.",
            },
        ],
        Answers: d =>
        [
            $"Smallest time unit in any answer: one {Wire.Name(d.Answers.TimeResolution)}.",
            $"k = {N(d.Answers.K)} (the profile requires at least {N(d.Answers.KMin)}).",
            d.Answers.RowsBelowK == SuppressedRows.Hide
                ? "Rows for fewer than k visitors are left out entirely and neither shown nor counted. Where a hidden row could be worked out from the others, a further row is left out as well."
                : "Rows for fewer than k visitors are shown without numbers. Where such a row could be worked out from the others, a further row is shown without numbers as well.",
            .. NoPerson(d).Count > 0
                ? [$"Events with no person behind them ({List(NoPerson(d))}) are counted exactly, also below k. A row that also counts other events follows k."]
                : Array.Empty<string>(),
            "This holds within one evaluation. Comparing different evaluations of the same days (for example a total and a breakdown) can show the sum of hidden figures, and in some cases one hidden figure. k is the main protection; it can be raised.",
            "Visitors over several days are counted as visitor-days, because a person cannot be linked from one day to the next.",
            $"One question covers at most {N(d.Answers.MaxPeriodDays)} days.",
        ],
        Access: d =>
        [
            "Every request for data passes the authorisation check of the application before it is answered. The page and script of the dashboard hold no data and are served without it. Questions the application asks in its own code are its own responsibility.",
            d.Access.LogEnabled
                ? $"Every question that passes the authorisation check is logged, whether it is answered or refused{(d.Access.LogRequired ? "; the profile does not allow turning this off" : string.Empty)}. Requests the check refuses are not logged. An entry holds the time, the application, the id of the person asking as the application passes it (or `anonymous`), the kind of access (figures or access log), the question as asked, and whether it was answered; never the answer."
                : "No access log is kept. A hook of the application (`onAccess`), if it has one, still receives each question that passes the check.",
            .. d.Access.LogExportable
                ? ["The access log can be exported, for example for the works council."]
                : Array.Empty<string>(),
        ],
        Fingerprint: d =>
        [
            $"Zählwerk {d.SoftwareVersion}, profile {Code(d.Profile.Id)}, application {Code(d.App)}.",
            $"Fingerprint: {Code(d.Fingerprint)}. If the running configuration has a different fingerprint, this description no longer applies.",
            .. d.HostClock
                ? ["Times come from a clock the application provides, not from the system clock. This setting is meant for demonstration and test instances."]
                : Array.Empty<string>(),
        ]);

    private static readonly Words De = new(
        Title: "Nutzungsanalyse: Beschreibung der Verarbeitung",
        Intro: "Dieses Dokument beschreibt, wie sich die Software Zählwerk zur Nutzungsanalyse in der unter 7. genannten Konfiguration verhält. Es wird aus dieser Konfiguration erzeugt. Es beschreibt die Software, nicht die Rechtslage: Die rechtliche Bewertung bleibt bei den Parteien.",
        Headings:
        [
            "1. Zweck und Grenzen",
            "2. Erfasste Daten",
            "3. Nie erfasste Daten",
            "4. Aufbewahrung und Löschung",
            "5. Auswertung und k-Anonymität",
            "6. Zugriff und Protokollierung",
            "7. Konfiguration",
        ],
        Purpose: "_Zweck: vom Betreiber zu ergänzen._",
        Limits: d =>
        [
            $"Profil {Code(d.Profile.Id)} ({(d.Profile.Custom ? d.Profile.For : d.Profile.Id switch
            {
                "public-site" => "öffentliche Websites",
                "product" => "Anwendungen für Kunden",
                "workforce" or "internal-betrvg" => "von Beschäftigten genutzte Werkzeuge",
                _ => d.Profile.For,
            })}).{(d.Profile.Custom ? $" Der Betreiber hat dieses Profil festgelegt{(d.Profile.Extends is null ? string.Empty : $", auf Grundlage von {Code(d.Profile.Extends)}")}; seine Regeln stehen in diesem Dokument." : string.Empty)} Eine Einstellung, die es abschwächen würde, wird beim Start der Anwendung abgewiesen.",
            d.Answers.PerPersonViews
                ? "Einige Ansichten zeigen Daten zu einer einzelnen Person."
                : "Keine Ansicht zeigt Daten zu einer einzelnen Person.",
            d.Answers.K > 1
                ? $"Keine Auswertung zeigt eine Zahl für eine Gruppe von weniger als {N(d.Answers.K)} verschiedenen Besuchern (zu den Grenzen siehe 5.).{(NoPerson(d).Count > 0 ? " Ausgenommen sind Ereignisse ohne Person dahinter (siehe 2. und 5.)." : string.Empty)}"
                : "Zahlen werden unabhängig von der Größe der Gruppe angezeigt (k = 1).",
        ],
        PageViewsLabel: "**Seitenaufrufe**",
        EventsLabel: "**Ereignisse**",
        Yes: "erfasst",
        No: "nicht erfasst",
        Fields: d =>
        [
            ("Zeitpunkt", true, $"Auf {(d.Fields.Time == TimeResolution.Day ? "den Tag" : "die Stunde")} gekürzt (UTC)"),
            ("Seite oder Ereignis", true, "Die Routenvorlage einer Seite (zum Beispiel `/items/:id`) oder der Name eines Ereignisses"),
            ("Eigenschaften von Ereignissen", true, "Nur die unten genannten zugelassenen Schlüssel; Werte sind kurze Texte, Zahlen oder ja/nein"),
            ("Besucher", true, $"Ein Hashwert aus {VisitorText(d, "der von der Anwendung übergebenen Benutzerkennung", "IP-Adresse und User-Agent", ", sonst aus ")}, gesalzen mit einem Zufallswert, der täglich ersetzt wird; er kann eine Person nicht über Tage hinweg verknüpfen"),
            ("Verweisende Seite", d.Fields.ReferrerHost, "Nur der Hostname, nie der Pfad"),
            ("Land", d.Fields.Country, "Von einer Funktion der Anwendung aus der IP-Adresse ermittelt"),
            ("Geräteklasse", true, "Desktop, Mobilgerät oder Tablet, aus dem User-Agent; keine Browserversionen"),
        ],
        PageViews: d =>
        [
            $"Seitenaufrufe auf dem Server: {d.PageViews.Server switch
            {
                "html" => "Antworten, die HTML-Seiten sind",
                "all" => "jede Anfrage, die zu einer Route passt",
                "none" => "keine",
                _ => "Anfragen, die die Anwendung auswählt",
            }}. Anfragen bekannter Bots, erkannt am User-Agent, werden nicht als Seitenaufrufe erfasst.",
            .. d.PageViews.ExcludedRoutes.Count > 0 ? [$"Nie erfasst: {List(d.PageViews.ExcludedRoutes)}."] : Array.Empty<string>(),
            d.PageViews.Collector.Enabled
                ? $"Seitenaufrufe aus dem Browser: an, {CollectorRoutesText(d, "für Routen, die die Anwendung zulässt", "für jede Routenvorlage", "für keine Route", "nur für diese Routen: ")}."
                : "Seitenaufrufe aus dem Browser: aus.",
        ],
        Events: d =>
        [
            .. d.Events.Declared.Count == 0
                ? ["Es sind keine Ereignisse festgelegt."]
                : d.Events.Declared.Select(n =>
                    $"Ereignis {Code(n)}: {(NoPerson(d).Contains(n) ? "ohne Person dahinter, daher ohne Besucher erfasst; " : string.Empty)}{(PropsOf(d, n).Count > 0 ? $"Eigenschaften {List(PropsOf(d, n))}" : "keine Eigenschaften")}."),
            "Ein Ereignisname, den die Anwendung sendet, der aber nicht festgelegt ist, wird ohne Eigenschaften erfasst.",
        ],
        Never: new()
        {
            ["full_urls"] = "Vollständige Adressen (URLs) von Seiten",
            ["query_strings"] = "Abfrageparameter (Query-Strings)",
            ["ip_addresses"] = "IP-Adressen",
            ["user_agents"] = "User-Agents (Angaben zu Browser und System)",
            ["visitor_user_ids"] = "Benutzerkennungen oder Namen von Besuchern (eine Benutzerkennung dient nur dem täglichen Hashwert)",
            ["cookies_or_device_storage"] = "Cookies oder andere auf dem Gerät gespeicherte Daten",
            ["referrer_host"] = "Die verweisende Seite",
            ["utm_source"] = "Kampagnenparameter (UTM)",
            ["country"] = "Land",
        },
        HostValues: "Werte von Eigenschaften übergibt die Anwendung. Der Betreiber stellt sicher, dass sie keine personenbezogenen Daten enthalten. Jede Eigenschaft, die unter 2. nicht genannt ist, wird beim Eingang verworfen.",
        WithoutPerson: "Welche Ereignisse keine Person dahinter haben, legt der Betreiber fest (unter 2. gekennzeichnet); er stellt sicher, dass keine Person sie auslöst. Ein solches Ereignis wird erfasst, ohne die Anfrage zu lesen: ohne IP-Adresse, User-Agent und Benutzerkennung.",
        Retention: d =>
        [
            d.Retention.RawEvents.IsDayClose
                ? "Einzelne Ereignisse mit ihrem Besucher-Hashwert: bis zum Tagesabschluss kurz nach Mitternacht UTC. Danach bleiben nur Tageszahlen."
                : $"Einzelne Ereignisse mit ihrem Besucher-Hashwert: {Plural(d.Retention.RawEvents.Days, "Tag", "Tage")}.",
            "Das tägliche Salz: wird beim Tagesabschluss gelöscht.",
            d.Retention.RollupHourMonths is { } h ? $"Stundenzahlen: {Plural(h, "Monat", "Monate")}." : "Stundenzahlen: werden nicht aufbewahrt.",
            d.Retention.RollupDayMonths is { } m ? $"Tageszahlen: {Plural(m, "Monat", "Monate")}." : "Tageszahlen: werden nicht aufbewahrt.",
            .. d.Access.LogEnabled
                ? ["Zugriffsprotokoll: Zählwerk löscht keine Einträge; wie lange es aufbewahrt wird, entscheidet der Betreiber."]
                : Array.Empty<string>(),
            $"Tagesabschluss und Löschung laufen als Aufträge. Bis der Tagesabschluss für einen Tag gelaufen ist, {(d.Retention.RawEvents.IsDayClose ? "sind Salz und einzelne Ereignisse" : "ist das Salz")} dieses Tages noch gespeichert. Der Tagesabschluss gilt zwei Stunden nach Mitternacht UTC als überfällig; die nächste Nutzung der Analyse startet ihn dann.",
            d.Retention.Jobs switch
            {
                "auto" => "Die Löschung läuft automatisch in der Anwendung.",
                "manual" => "Die Anwendung führt die Löschung selbst aus und muss das mindestens einmal täglich tun; jede spätere Nutzung der Analyse startet einen versäumten Tagesabschluss ebenfalls.",
                _ => "Die Löschung läuft als Workflows im Auftragssystem des Betreibers; Zählwerk startet sie weiterhin rechtzeitig und prüft, ob ein Tagesabschluss überfällig ist.",
            },
        ],
        Answers: d =>
        [
            $"Kleinste Zeiteinheit einer Antwort: {(d.Answers.TimeResolution == TimeResolution.Day ? "ein Tag" : "eine Stunde")}.",
            $"k = {N(d.Answers.K)} (das Profil verlangt mindestens {N(d.Answers.KMin)}).",
            d.Answers.RowsBelowK == SuppressedRows.Hide
                ? "Zeilen mit weniger als k Besuchern werden ganz weggelassen und weder angezeigt noch mitgezählt. Ließe sich eine weggelassene Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls weggelassen."
                : "Zeilen mit weniger als k Besuchern werden ohne Zahlen angezeigt. Ließe sich eine solche Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls ohne Zahlen angezeigt.",
            .. NoPerson(d).Count > 0
                ? [$"Ereignisse ohne Person dahinter ({List(NoPerson(d))}) werden genau gezählt, auch unter k. Eine Zeile, die auch andere Ereignisse zählt, folgt k."]
                : Array.Empty<string>(),
            "Das gilt innerhalb einer Auswertung. Ein Vergleich verschiedener Auswertungen derselben Tage (zum Beispiel einer Summe und einer Aufschlüsselung) kann die Summe verborgener Zahlen zeigen, in manchen Fällen auch eine einzelne verborgene Zahl. k ist der wichtigste Schutz; es kann erhöht werden.",
            "Besucher über mehrere Tage werden als Besuchertage gezählt, weil eine Person nicht von einem Tag zum nächsten verknüpft werden kann.",
            $"Eine Abfrage umfasst höchstens {N(d.Answers.MaxPeriodDays)} Tage.",
        ],
        Access: d =>
        [
            "Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie beantwortet wird. Seite und Skript des Dashboards enthalten keine Daten und werden ohne sie ausgeliefert. Abfragen, die die Anwendung in ihrem eigenen Code stellt, verantwortet sie selbst.",
            d.Access.LogEnabled
                ? $"Jede Abfrage, die die Berechtigungsprüfung passiert, wird protokolliert, ob sie beantwortet oder abgelehnt wird{(d.Access.LogRequired ? "; das Profil erlaubt nicht, dies abzuschalten" : string.Empty)}. Anfragen, die die Prüfung ablehnt, werden nicht protokolliert. Ein Eintrag enthält den Zeitpunkt, die Anwendung, die Kennung der fragenden Person, wie die Anwendung sie übergibt (oder `anonymous`), die Art des Zugriffs (Zahlen oder Zugriffsprotokoll), die Abfrage wie gestellt und ob sie beantwortet wurde; nie die Antwort."
                : "Es wird kein Zugriffsprotokoll geführt. Eine Funktion der Anwendung (`onAccess`), falls vorhanden, erhält trotzdem jede Abfrage, die die Prüfung passiert.",
            .. d.Access.LogExportable
                ? ["Das Zugriffsprotokoll kann exportiert werden, zum Beispiel für den Betriebsrat."]
                : Array.Empty<string>(),
        ],
        Fingerprint: d =>
        [
            $"Zählwerk {d.SoftwareVersion}, Profil {Code(d.Profile.Id)}, Anwendung {Code(d.App)}.",
            $"Fingerprint: {Code(d.Fingerprint)}. Hat die laufende Konfiguration einen anderen Fingerprint, gilt diese Beschreibung nicht mehr.",
            .. d.HostClock
                ? ["Zeitangaben stammen aus einer Uhr, die die Anwendung vorgibt, nicht aus der Systemuhr. Diese Einstellung ist für Demonstrations- und Testinstanzen gedacht."]
                : Array.Empty<string>(),
        ]);

    private static string CollectorRoutesText(ComplianceDescription d, string hostRule, string any, string none, string only)
    {
        var routes = d.PageViews.Collector.Routes;
        return routes.Kind switch
        {
            CollectorRoutesKind.HostRule => hostRule,
            CollectorRoutesKind.Any => any,
            _ => routes.List.Count == 0 ? none : only + List(routes.List),
        };
    }

    private static string Bullets(IEnumerable<string> lines) => string.Join("\n", lines.Select(l => $"- {l}"));

    public static string Render(ComplianceDescription d, Locale locale)
    {
        var w = locale == Locale.De ? De : En;
        var rows = w.Fields(d).Select(f =>
            f.On ? $"**{f.Name}:** {w.Yes}. {f.Detail}." : $"**{f.Name}:** {w.No}.");
        var parts = new List<string>
        {
            $"# {w.Title}",
            w.Intro,
            $"## {w.Headings[0]}",
            $"{w.Purpose}\n\n{Bullets(w.Limits(d))}",
            $"## {w.Headings[1]}",
            Bullets(rows),
            $"{w.PageViewsLabel}\n\n{Bullets(w.PageViews(d))}",
            $"{w.EventsLabel}\n\n{Bullets(w.Events(d))}",
            $"## {w.Headings[2]}",
            Bullets(d.NeverRecorded.Select(n => w.Never.GetValueOrDefault(n, n))),
            w.HostValues,
        };
        if (NoPerson(d).Count > 0)
        {
            parts.Add(w.WithoutPerson);
        }
        parts.Add($"## {w.Headings[3]}");
        parts.Add(Bullets(w.Retention(d)));
        parts.Add($"## {w.Headings[4]}");
        parts.Add(Bullets(w.Answers(d)));
        parts.Add($"## {w.Headings[5]}");
        parts.Add(Bullets(w.Access(d)));
        parts.Add($"## {w.Headings[6]}");
        parts.Add(Bullets(w.Fingerprint(d)));
        return string.Join("\n\n", parts) + "\n";
    }
}

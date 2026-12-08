"""The compliance description as Markdown, in English and German.

Port of `ts/packages/zaehlwerk/src/compliance/render.ts`: the same text,
so the annex reads the same whichever SDK wrote it.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

__all__ = ["ComplianceLocale", "render_compliance"]

ComplianceLocale = Literal["en", "de"]

D = Mapping[str, Any]
Field = tuple[str, bool, str]


@dataclass(frozen=True)
class _Words:
    """Everything a locale says; each sentence reads one field of the description."""

    title: str
    intro: str
    headings: Sequence[str]
    purpose: str
    limits: Callable[[D], list[str]]
    page_views_label: str
    events_label: str
    yes: str
    no: str
    fields: Callable[[D], list[Field]]
    page_views: Callable[[D], list[str]]
    events: Callable[[D], list[str]]
    never: Mapping[str, str]
    host_values: str
    without_person: str
    retention: Callable[[D], list[str]]
    answers: Callable[[D], list[str]]
    access: Callable[[D], list[str]]
    fingerprint: Callable[[D], list[str]]


def _code(s: object) -> str:
    return f"`{s}`"


def _plural(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def _list(items: Sequence[str]) -> str:
    return ", ".join(_code(i) for i in items)


def _no_person(d: D) -> list[str]:
    return list(d["events"].get("without_person", []))


def _collector_routes(d: D) -> Any:
    return d["page_views"]["collector"]["routes"]


def _identity_text(d: D, user_id: str, ip_ua: str, joiner: str) -> str:
    return joiner.join(
        user_id if s == "user_id" else ip_ua for s in d["visitor"]["identity"]
    )


# ---------------------------------------------------------------- English


def _en_limits(d: D) -> list[str]:
    p, k = d["profile"], d["answers"]["k"]["value"]
    custom = ""
    if p.get("custom") is True:
        base = f", based on {_code(p['extends'])}" if "extends" in p else ""
        custom = f" The operator defined this profile{base}; its rules are listed in this document."
    exception = (
        " Events with no person behind them are the exception (see 2 and 5)."
        if _no_person(d)
        else ""
    )
    return [
        f"Profile {_code(p['id'])} ({p['for']}).{custom} "
        "A setting that would weaken it is refused when the application starts.",
        "Some views show data for one person."
        if d["answers"]["per_person_views"]
        else "No view shows data for one person.",
        f"No evaluation shows a figure for a group of fewer than {k} distinct visitors "
        f"(for the limits of this, see 5).{exception}"
        if k > 1
        else "Figures are shown whatever the size of the group (k = 1).",
    ]


def _en_fields(d: D) -> list[Field]:
    f = d["fields"]
    who = _identity_text(
        d,
        "the user id passed by the application",
        "IP address and user agent",
        ", or else ",
    )
    return [
        (
            "Time",
            True,
            f"Truncated to the {'day' if f['time'] == 'day' else 'hour'} (UTC)",
        ),
        (
            "Page or event",
            True,
            "The route template of a page (for example `/items/:id`), or the name of an event",
        ),
        (
            "Event properties",
            True,
            "Only the allowed keys listed below; values are short texts, numbers or yes/no",
        ),
        (
            "Visitor",
            True,
            f"A hash of {who}, salted with a random value that is replaced every day; "
            "it cannot link a person across days",
        ),
        ("Referrer", f["referrer_host"], "The host name only, never the path"),
        (
            "Country",
            f["country"],
            "Looked up from the IP address by a function of the application",
        ),
        (
            "Device class",
            f["device_class"],
            "Desktop, mobile or tablet, from the user agent; no browser versions",
        ),
    ]


_EN_SERVER = {
    "html": "responses that are HTML pages",
    "all": "every request that matches a route",
    "none": "none",
    "host_rule": "requests the application selects",
}


def _en_page_views(d: D) -> list[str]:
    pv, routes = d["page_views"], _collector_routes(d)
    if not pv["collector"]["enabled"]:
        browser = "Page views from the browser: off."
    else:
        if routes == "host_rule":
            where = "for routes the application accepts"
        elif routes == "any":
            where = "for any route template"
        elif not routes:
            where = "for no route"
        else:
            where = f"only for these routes: {_list(routes)}"
        browser = f"Page views from the browser: on, {where}."
    return [
        f"Server page views: {_EN_SERVER[pv['server']]}. Requests from known bots, "
        "recognised by their user agent, are not recorded as page views.",
        *(
            [f"Never recorded: {_list(pv['excluded_routes'])}."]
            if pv["excluded_routes"]
            else []
        ),
        browser,
    ]


def _en_events(d: D) -> list[str]:
    e, none = d["events"], _no_person(d)
    lines = ["No events are declared."] if not e["declared"] else []
    for n in e["declared"]:
        person = (
            "no person behind it, so recorded without a visitor; " if n in none else ""
        )
        props = e["props"].get(n, [])
        what = f"properties {_list(props)}" if props else "no properties"
        lines.append(f"Event {_code(n)}: {person}{what}.")
    lines.append(
        "An event name the application sends that is not declared is recorded without properties."
    )
    return lines


def _en_retention(d: D) -> list[str]:
    r = d["retention"]
    raw = r["raw_events"]
    hour, day = r["rollup_hour_months"], r["rollup_day_months"]
    log = d["access"]["access_log"]["enabled"]
    return [
        "Single events with their visitor hash: until day close, shortly after midnight UTC. "
        "After that only daily figures remain."
        if raw == "day_close"
        else f"Single events with their visitor hash: {_plural(raw['days'], 'day', 'days')}.",
        "The daily salt: deleted at day close.",
        "Hourly figures: not kept."
        if hour is False
        else f"Hourly figures: {_plural(hour, 'month', 'months')}.",
        "Daily figures: not kept."
        if day is False
        else f"Daily figures: {_plural(day, 'month', 'months')}.",
        *(
            [
                "Access log: Zählwerk deletes no entries; "
                "the operator decides how long it is kept."
            ]
            if log
            else []
        ),
        "Day close and deletion run as jobs. Until day close has run for a day, that day's salt"
        f"{' and single events are' if raw == 'day_close' else ' is'} still stored. "
        "Day close counts as overdue two hours after midnight UTC; "
        "the next use of the analytics then starts it.",
        {
            "auto": "Deletion runs automatically in the application.",
            "manual": "The application runs deletion itself and must do so at least once a day; "
            "any later use of the analytics also starts a missed day close.",
            "host_driver": "Deletion runs as workflows in the operator's job system; "
            "Zählwerk still starts them on time and checks for an overdue day close.",
        }[r["jobs"]],
    ]


def _en_answers(d: D) -> list[str]:
    a, none = d["answers"], _no_person(d)
    hidden = a["rows_below_k"] == "left_out"
    return [
        f"Smallest time unit in any answer: one {a['time_resolution']}.",
        f"k = {a['k']['value']} (the profile requires at least {a['k']['min']}).",
        "Rows for fewer than k visitors are left out entirely and neither shown nor counted. "
        "Where a hidden row could be worked out from the others, "
        "a further row is left out as well."
        if hidden
        else "Rows for fewer than k visitors are shown without numbers. "
        "Where such a row could be worked out from the others, "
        "a further row is shown without numbers as well.",
        *(
            [
                f"Events with no person behind them ({_list(none)}) are counted exactly, "
                "also below k. A row that also counts other events follows k."
            ]
            if none
            else []
        ),
        "This holds within one evaluation. Comparing different evaluations of the same days "
        "(for example a total and a breakdown) can show the sum of hidden figures, "
        "and in some cases one hidden figure. k is the main protection; it can be raised.",
        "Visitors over several days are counted as visitor-days, "
        "because a person cannot be linked from one day to the next.",
        f"One question covers at most {a['max_period_days']} days.",
    ]


def _en_access(d: D) -> list[str]:
    log = d["access"]["access_log"]
    if log["enabled"]:
        required = (
            "; the profile does not allow turning this off" if log["required"] else ""
        )
        logged = (
            "Every question that passes the authorisation check is logged, "
            f"whether it is answered or refused{required}. "
            "Requests the check refuses are not logged. An entry holds the time, "
            "the application, the id of the person asking as the application passes it "
            "(or `anonymous`), the kind of access (figures or access log), "
            "the question as asked, and whether it was answered; never the answer."
        )
    else:
        logged = (
            "No access log is kept. A hook of the application (`onAccess`), if it has one, "
            "still receives each question that passes the check."
        )
    return [
        "Every request for data passes the authorisation check of the application "
        "before it is answered. The page and script of the dashboard hold no data "
        "and are served without it. Questions the application asks in its own code "
        "are its own responsibility.",
        logged,
        *(
            ["The access log can be exported, for example for the works council."]
            if log["exportable"]
            else []
        ),
    ]


def _en_fingerprint(d: D) -> list[str]:
    return [
        f"Zählwerk {d['software']['version']}, profile {_code(d['profile']['id'])}, "
        f"application {_code(d['app'])}.",
        f"Fingerprint: {_code(d['fingerprint'])}. "
        "If the running configuration has a different fingerprint, "
        "this description no longer applies.",
        *(
            [
                "Times come from a clock the application provides, not from the system clock. "
                "This setting is meant for demonstration and test instances."
            ]
            if d.get("clock") == "host"
            else []
        ),
    ]


EN = _Words(
    title="Usage analytics: description of the processing",
    intro=(
        "This document describes how the usage analytics software Zählwerk behaves in the "
        "configuration named under 7. It is generated from that configuration. It describes "
        "the software, not the legal position: the legal assessment stays with the parties."
    ),
    headings=(
        "1. Purpose and limits",
        "2. Data recorded",
        "3. Data never recorded",
        "4. Retention and deletion",
        "5. Evaluation and k-anonymity",
        "6. Access and logging",
        "7. Configuration",
    ),
    purpose="_Purpose: to be filled in by the operator._",
    limits=_en_limits,
    page_views_label="**Page views**",
    events_label="**Events**",
    yes="recorded",
    no="not recorded",
    fields=_en_fields,
    page_views=_en_page_views,
    events=_en_events,
    never={
        "full_urls": "Full addresses (URLs) of pages",
        "query_strings": "Query strings",
        "ip_addresses": "IP addresses",
        "user_agents": "User agents (browser and system details)",
        "visitor_user_ids": (
            "User ids or names of visitors (a user id is only used for the daily hash)"
        ),
        "cookies_or_device_storage": "Cookies or anything else stored on the device",
        "referrer_host": "The referring site",
        "utm_source": "Campaign parameters (UTM)",
        "country": "Country",
    },
    host_values=(
        "Property values are passed by the application. The operator makes sure they contain "
        "no personal data. Any property not listed under 2 is dropped when it arrives."
    ),
    without_person=(
        "The operator declares which events have no person behind them (marked under 2) and "
        "makes sure that no person causes them. Such an event is recorded without reading the "
        "request: no IP address, user agent or user id."
    ),
    retention=_en_retention,
    answers=_en_answers,
    access=_en_access,
    fingerprint=_en_fingerprint,
)

# ----------------------------------------------------------------- German

_DE_PROFILE_FOR = {
    "public-site": "öffentliche Websites",
    "product": "Anwendungen für Kunden",
    "internal-betrvg": "von Beschäftigten genutzte Werkzeuge",
    "workforce": "von Beschäftigten genutzte Werkzeuge",
}


def _de_limits(d: D) -> list[str]:
    p, k = d["profile"], d["answers"]["k"]["value"]
    custom_p = p.get("custom") is True
    who = p["for"] if custom_p else _DE_PROFILE_FOR.get(p["id"], p["for"])
    custom = ""
    if custom_p:
        base = f", auf Grundlage von {_code(p['extends'])}" if "extends" in p else ""
        custom = f" Der Betreiber hat dieses Profil festgelegt{base}; seine Regeln stehen in diesem Dokument."
    exception = (
        " Ausgenommen sind Ereignisse ohne Person dahinter (siehe 2. und 5.)."
        if _no_person(d)
        else ""
    )
    return [
        f"Profil {_code(p['id'])} ({who}).{custom} "
        "Eine Einstellung, die es abschwächen würde, wird beim Start der Anwendung abgewiesen.",
        "Einige Ansichten zeigen Daten zu einer einzelnen Person."
        if d["answers"]["per_person_views"]
        else "Keine Ansicht zeigt Daten zu einer einzelnen Person.",
        f"Keine Auswertung zeigt eine Zahl für eine Gruppe von weniger als {k} verschiedenen "
        f"Besuchern (zu den Grenzen siehe 5.).{exception}"
        if k > 1
        else "Zahlen werden unabhängig von der Größe der Gruppe angezeigt (k = 1).",
    ]


def _de_fields(d: D) -> list[Field]:
    f = d["fields"]
    who = _identity_text(
        d,
        "der von der Anwendung übergebenen Benutzerkennung",
        "IP-Adresse und User-Agent",
        ", sonst aus ",
    )
    return [
        (
            "Zeitpunkt",
            True,
            f"Auf {'den Tag' if f['time'] == 'day' else 'die Stunde'} gekürzt (UTC)",
        ),
        (
            "Seite oder Ereignis",
            True,
            "Die Routenvorlage einer Seite (zum Beispiel `/items/:id`) oder der Name eines Ereignisses",
        ),
        (
            "Eigenschaften von Ereignissen",
            True,
            "Nur die unten genannten zugelassenen Schlüssel; Werte sind kurze Texte, Zahlen oder ja/nein",
        ),
        (
            "Besucher",
            True,
            f"Ein Hashwert aus {who}, gesalzen mit einem Zufallswert, der täglich ersetzt wird; "
            "er kann eine Person nicht über Tage hinweg verknüpfen",
        ),
        ("Verweisende Seite", f["referrer_host"], "Nur der Hostname, nie der Pfad"),
        (
            "Land",
            f["country"],
            "Von einer Funktion der Anwendung aus der IP-Adresse ermittelt",
        ),
        (
            "Geräteklasse",
            f["device_class"],
            "Desktop, Mobilgerät oder Tablet, aus dem User-Agent; keine Browserversionen",
        ),
    ]


_DE_SERVER = {
    "html": "Antworten, die HTML-Seiten sind",
    "all": "jede Anfrage, die zu einer Route passt",
    "none": "keine",
    "host_rule": "Anfragen, die die Anwendung auswählt",
}


def _de_page_views(d: D) -> list[str]:
    pv, routes = d["page_views"], _collector_routes(d)
    if not pv["collector"]["enabled"]:
        browser = "Seitenaufrufe aus dem Browser: aus."
    else:
        if routes == "host_rule":
            where = "für Routen, die die Anwendung zulässt"
        elif routes == "any":
            where = "für jede Routenvorlage"
        elif not routes:
            where = "für keine Route"
        else:
            where = f"nur für diese Routen: {_list(routes)}"
        browser = f"Seitenaufrufe aus dem Browser: an, {where}."
    return [
        f"Seitenaufrufe auf dem Server: {_DE_SERVER[pv['server']]}. Anfragen bekannter Bots, "
        "erkannt am User-Agent, werden nicht als Seitenaufrufe erfasst.",
        *(
            [f"Nie erfasst: {_list(pv['excluded_routes'])}."]
            if pv["excluded_routes"]
            else []
        ),
        browser,
    ]


def _de_events(d: D) -> list[str]:
    e, none = d["events"], _no_person(d)
    lines = ["Es sind keine Ereignisse festgelegt."] if not e["declared"] else []
    for n in e["declared"]:
        person = (
            "ohne Person dahinter, daher ohne Besucher erfasst; " if n in none else ""
        )
        props = e["props"].get(n, [])
        what = f"Eigenschaften {_list(props)}" if props else "keine Eigenschaften"
        lines.append(f"Ereignis {_code(n)}: {person}{what}.")
    lines.append(
        "Ein Ereignisname, den die Anwendung sendet, der aber nicht festgelegt ist, "
        "wird ohne Eigenschaften erfasst."
    )
    return lines


def _de_retention(d: D) -> list[str]:
    r = d["retention"]
    raw = r["raw_events"]
    hour, day = r["rollup_hour_months"], r["rollup_day_months"]
    log = d["access"]["access_log"]["enabled"]
    return [
        "Einzelne Ereignisse mit ihrem Besucher-Hashwert: bis zum Tagesabschluss kurz nach "
        "Mitternacht UTC. Danach bleiben nur Tageszahlen."
        if raw == "day_close"
        else f"Einzelne Ereignisse mit ihrem Besucher-Hashwert: {_plural(raw['days'], 'Tag', 'Tage')}.",
        "Das tägliche Salz: wird beim Tagesabschluss gelöscht.",
        "Stundenzahlen: werden nicht aufbewahrt."
        if hour is False
        else f"Stundenzahlen: {_plural(hour, 'Monat', 'Monate')}.",
        "Tageszahlen: werden nicht aufbewahrt."
        if day is False
        else f"Tageszahlen: {_plural(day, 'Monat', 'Monate')}.",
        *(
            [
                "Zugriffsprotokoll: Zählwerk löscht keine Einträge; "
                "wie lange es aufbewahrt wird, entscheidet der Betreiber."
            ]
            if log
            else []
        ),
        "Tagesabschluss und Löschung laufen als Aufträge. Bis der Tagesabschluss für einen Tag "
        f"gelaufen ist, {'sind Salz und einzelne Ereignisse' if raw == 'day_close' else 'ist das Salz'} "
        "dieses Tages noch gespeichert. Der Tagesabschluss gilt zwei Stunden nach Mitternacht UTC "
        "als überfällig; die nächste Nutzung der Analyse startet ihn dann.",
        {
            "auto": "Die Löschung läuft automatisch in der Anwendung.",
            "manual": "Die Anwendung führt die Löschung selbst aus und muss das mindestens "
            "einmal täglich tun; jede spätere Nutzung der Analyse startet einen versäumten "
            "Tagesabschluss ebenfalls.",
            "host_driver": "Die Löschung läuft als Workflows im Auftragssystem des Betreibers; "
            "Zählwerk startet sie weiterhin rechtzeitig und prüft, ob ein Tagesabschluss "
            "überfällig ist.",
        }[r["jobs"]],
    ]


def _de_answers(d: D) -> list[str]:
    a, none = d["answers"], _no_person(d)
    hidden = a["rows_below_k"] == "left_out"
    return [
        "Kleinste Zeiteinheit einer Antwort: "
        f"{'ein Tag' if a['time_resolution'] == 'day' else 'eine Stunde'}.",
        f"k = {a['k']['value']} (das Profil verlangt mindestens {a['k']['min']}).",
        "Zeilen mit weniger als k Besuchern werden ganz weggelassen und weder angezeigt noch "
        "mitgezählt. Ließe sich eine weggelassene Zeile aus den übrigen errechnen, wird eine "
        "weitere Zeile ebenfalls weggelassen."
        if hidden
        else "Zeilen mit weniger als k Besuchern werden ohne Zahlen angezeigt. Ließe sich eine "
        "solche Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls ohne Zahlen "
        "angezeigt.",
        *(
            [
                f"Ereignisse ohne Person dahinter ({_list(none)}) werden genau gezählt, "
                "auch unter k. Eine Zeile, die auch andere Ereignisse zählt, folgt k."
            ]
            if none
            else []
        ),
        "Das gilt innerhalb einer Auswertung. Ein Vergleich verschiedener Auswertungen "
        "derselben Tage (zum Beispiel einer Summe und einer Aufschlüsselung) kann die Summe "
        "verborgener Zahlen zeigen, in manchen Fällen auch eine einzelne verborgene Zahl. "
        "k ist der wichtigste Schutz; es kann erhöht werden.",
        "Besucher über mehrere Tage werden als Besuchertage gezählt, weil eine Person nicht von "
        "einem Tag zum nächsten verknüpft werden kann.",
        f"Eine Abfrage umfasst höchstens {a['max_period_days']} Tage.",
    ]


def _de_access(d: D) -> list[str]:
    log = d["access"]["access_log"]
    if log["enabled"]:
        required = (
            "; das Profil erlaubt nicht, dies abzuschalten" if log["required"] else ""
        )
        logged = (
            "Jede Abfrage, die die Berechtigungsprüfung passiert, wird protokolliert, "
            f"ob sie beantwortet oder abgelehnt wird{required}. "
            "Anfragen, die die Prüfung ablehnt, werden nicht protokolliert. "
            "Ein Eintrag enthält den Zeitpunkt, die Anwendung, die Kennung der fragenden Person, "
            "wie die Anwendung sie übergibt (oder `anonymous`), die Art des Zugriffs "
            "(Zahlen oder Zugriffsprotokoll), die Abfrage wie gestellt und ob sie beantwortet "
            "wurde; nie die Antwort."
        )
    else:
        logged = (
            "Es wird kein Zugriffsprotokoll geführt. Eine Funktion der Anwendung (`onAccess`), "
            "falls vorhanden, erhält trotzdem jede Abfrage, die die Prüfung passiert."
        )
    return [
        "Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie "
        "beantwortet wird. Seite und Skript des Dashboards enthalten keine Daten und werden "
        "ohne sie ausgeliefert. Abfragen, die die Anwendung in ihrem eigenen Code stellt, "
        "verantwortet sie selbst.",
        logged,
        *(
            [
                "Das Zugriffsprotokoll kann exportiert werden, zum Beispiel für den Betriebsrat."
            ]
            if log["exportable"]
            else []
        ),
    ]


def _de_fingerprint(d: D) -> list[str]:
    return [
        f"Zählwerk {d['software']['version']}, Profil {_code(d['profile']['id'])}, "
        f"Anwendung {_code(d['app'])}.",
        f"Fingerprint: {_code(d['fingerprint'])}. "
        "Hat die laufende Konfiguration einen anderen Fingerprint, "
        "gilt diese Beschreibung nicht mehr.",
        *(
            [
                "Zeitangaben stammen aus einer Uhr, die die Anwendung vorgibt, nicht aus der "
                "Systemuhr. Diese Einstellung ist für Demonstrations- und Testinstanzen gedacht."
            ]
            if d.get("clock") == "host"
            else []
        ),
    ]


DE = _Words(
    title="Nutzungsanalyse: Beschreibung der Verarbeitung",
    intro=(
        "Dieses Dokument beschreibt, wie sich die Software Zählwerk zur Nutzungsanalyse in der "
        "unter 7. genannten Konfiguration verhält. Es wird aus dieser Konfiguration erzeugt. "
        "Es beschreibt die Software, nicht die Rechtslage: "
        "Die rechtliche Bewertung bleibt bei den Parteien."
    ),
    headings=(
        "1. Zweck und Grenzen",
        "2. Erfasste Daten",
        "3. Nie erfasste Daten",
        "4. Aufbewahrung und Löschung",
        "5. Auswertung und k-Anonymität",
        "6. Zugriff und Protokollierung",
        "7. Konfiguration",
    ),
    purpose="_Zweck: vom Betreiber zu ergänzen._",
    limits=_de_limits,
    page_views_label="**Seitenaufrufe**",
    events_label="**Ereignisse**",
    yes="erfasst",
    no="nicht erfasst",
    fields=_de_fields,
    page_views=_de_page_views,
    events=_de_events,
    never={
        "full_urls": "Vollständige Adressen (URLs) von Seiten",
        "query_strings": "Abfrageparameter (Query-Strings)",
        "ip_addresses": "IP-Adressen",
        "user_agents": "User-Agents (Angaben zu Browser und System)",
        "visitor_user_ids": (
            "Benutzerkennungen oder Namen von Besuchern "
            "(eine Benutzerkennung dient nur dem täglichen Hashwert)"
        ),
        "cookies_or_device_storage": "Cookies oder andere auf dem Gerät gespeicherte Daten",
        "referrer_host": "Die verweisende Seite",
        "utm_source": "Kampagnenparameter (UTM)",
        "country": "Land",
    },
    host_values=(
        "Werte von Eigenschaften übergibt die Anwendung. Der Betreiber stellt sicher, dass sie "
        "keine personenbezogenen Daten enthalten. Jede Eigenschaft, die unter 2. nicht genannt "
        "ist, wird beim Eingang verworfen."
    ),
    without_person=(
        "Welche Ereignisse keine Person dahinter haben, legt der Betreiber fest (unter 2. "
        "gekennzeichnet); er stellt sicher, dass keine Person sie auslöst. Ein solches Ereignis "
        "wird erfasst, ohne die Anfrage zu lesen: ohne IP-Adresse, User-Agent und Benutzerkennung."
    ),
    retention=_de_retention,
    answers=_de_answers,
    access=_de_access,
    fingerprint=_de_fingerprint,
)

_WORDS: Mapping[str, _Words] = {"en": EN, "de": DE}


def _bullets(lines: Sequence[str]) -> str:
    return "\n".join(f"- {line}" for line in lines)


def render_compliance(description: D, *, locale: ComplianceLocale) -> str:
    """Renders a description as Markdown with fixed headings, for use as or in
    an annex to a works agreement. The operator fills in the purpose."""
    if locale not in _WORDS:
        raise ValueError(f"locale must be 'en' or 'de', not {locale!r}")
    w, d = _WORDS[locale], description
    h1, h2, h3, h4, h5, h6, h7 = w.headings
    rows = [
        f"**{name}:** {w.yes}. {detail}." if on else f"**{name}:** {w.no}."
        for name, on, detail in w.fields(d)
    ]
    parts = [
        f"# {w.title}",
        w.intro,
        f"## {h1}",
        f"{w.purpose}\n\n{_bullets(w.limits(d))}",
        f"## {h2}",
        _bullets(rows),
        f"{w.page_views_label}\n\n{_bullets(w.page_views(d))}",
        f"{w.events_label}\n\n{_bullets(w.events(d))}",
        f"## {h3}",
        _bullets([w.never.get(n, n) for n in d["never_recorded"]]),
        w.host_values,
        *([w.without_person] if _no_person(d) else []),
        f"## {h4}",
        _bullets(w.retention(d)),
        f"## {h5}",
        _bullets(w.answers(d)),
        f"## {h6}",
        _bullets(w.access(d)),
        f"## {h7}",
        _bullets(w.fingerprint(d)),
    ]
    return "\n\n".join(parts) + "\n"

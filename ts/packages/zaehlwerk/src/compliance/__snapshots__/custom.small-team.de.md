# Nutzungsanalyse: Beschreibung der Verarbeitung

Dieses Dokument beschreibt, wie sich die Software Zählwerk zur Nutzungsanalyse in der unter 7. genannten Konfiguration verhält. Es wird aus dieser Konfiguration erzeugt. Es beschreibt die Software, nicht die Rechtslage: Die rechtliche Bewertung bleibt bei den Parteien.

## 1. Zweck und Grenzen

_Zweck: vom Betreiber zu ergänzen._

- Profil `small-team` (Tools used by a team of eight). Der Betreiber hat dieses Profil festgelegt, auf Grundlage von `internal-betrvg`; seine Regeln stehen in diesem Dokument. Eine Einstellung, die es abschwächen würde, wird beim Start der Anwendung abgewiesen.
- Keine Ansicht zeigt Daten zu einer einzelnen Person.
- Keine Auswertung zeigt eine Zahl für eine Gruppe von weniger als 3 verschiedenen Besuchern (zu den Grenzen siehe 5.).

## 2. Erfasste Daten

- **Zeitpunkt:** erfasst. Auf den Tag gekürzt (UTC).
- **Seite oder Ereignis:** erfasst. Die Routenvorlage einer Seite (zum Beispiel `/items/:id`) oder der Name eines Ereignisses.
- **Eigenschaften von Ereignissen:** erfasst. Nur die unten genannten zugelassenen Schlüssel; Werte sind kurze Texte, Zahlen oder ja/nein.
- **Besucher:** erfasst. Ein Hashwert aus IP-Adresse und User-Agent, gesalzen mit einem Zufallswert, der täglich ersetzt wird; er kann eine Person nicht über Tage hinweg verknüpfen.
- **Verweisende Seite:** nicht erfasst.
- **Land:** nicht erfasst.
- **Geräteklasse:** erfasst. Desktop, Mobilgerät oder Tablet, aus dem User-Agent; keine Browserversionen.

**Seitenaufrufe**

- Seitenaufrufe auf dem Server: Antworten, die HTML-Seiten sind. Anfragen bekannter Bots, erkannt am User-Agent, werden nicht als Seitenaufrufe erfasst.
- Seitenaufrufe aus dem Browser: aus.

**Ereignisse**

- Es sind keine Ereignisse festgelegt.
- Ein Ereignisname, den die Anwendung sendet, der aber nicht festgelegt ist, wird ohne Eigenschaften erfasst.

## 3. Nie erfasste Daten

- Vollständige Adressen (URLs) von Seiten
- Abfrageparameter (Query-Strings)
- IP-Adressen
- User-Agents (Angaben zu Browser und System)
- Benutzerkennungen oder Namen von Besuchern (eine Benutzerkennung dient nur dem täglichen Hashwert)
- Cookies oder andere auf dem Gerät gespeicherte Daten
- Die verweisende Seite
- Kampagnenparameter (UTM)
- Land

Werte von Eigenschaften übergibt die Anwendung. Der Betreiber stellt sicher, dass sie keine personenbezogenen Daten enthalten. Jede Eigenschaft, die unter 2. nicht genannt ist, wird beim Eingang verworfen.

## 4. Aufbewahrung und Löschung

- Einzelne Ereignisse mit ihrem Besucher-Hashwert: bis zum Tagesabschluss kurz nach Mitternacht UTC. Danach bleiben nur Tageszahlen.
- Das tägliche Salz: wird beim Tagesabschluss gelöscht.
- Stundenzahlen: werden nicht aufbewahrt.
- Tageszahlen: 25 Monate.
- Zugriffsprotokoll: Zählwerk löscht keine Einträge; wie lange es aufbewahrt wird, entscheidet der Betreiber.
- Tagesabschluss und Löschung laufen als Aufträge. Bis der Tagesabschluss für einen Tag gelaufen ist, sind Salz und einzelne Ereignisse dieses Tages noch gespeichert. Der Tagesabschluss gilt zwei Stunden nach Mitternacht UTC als überfällig; die nächste Nutzung der Analyse startet ihn dann.
- Die Löschung läuft automatisch in der Anwendung.

## 5. Auswertung und k-Anonymität

- Kleinste Zeiteinheit einer Antwort: ein Tag.
- k = 3 (das Profil verlangt mindestens 3).
- Zeilen mit weniger als k Besuchern werden ohne Zahlen angezeigt. Ließe sich eine solche Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls ohne Zahlen angezeigt.
- Das gilt innerhalb einer Auswertung. Ein Vergleich verschiedener Auswertungen derselben Tage (zum Beispiel einer Summe und einer Aufschlüsselung) kann die Summe verborgener Zahlen zeigen, in manchen Fällen auch eine einzelne verborgene Zahl. k ist der wichtigste Schutz; es kann erhöht werden.
- Besucher über mehrere Tage werden als Besuchertage gezählt, weil eine Person nicht von einem Tag zum nächsten verknüpft werden kann.
- Eine Abfrage umfasst höchstens 366 Tage.

## 6. Zugriff und Protokollierung

- Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie beantwortet wird. Seite und Skript des Dashboards enthalten keine Daten und werden ohne sie ausgeliefert. Abfragen, die die Anwendung in ihrem eigenen Code stellt, verantwortet sie selbst.
- Jede Abfrage, die die Berechtigungsprüfung passiert, wird protokolliert, ob sie beantwortet oder abgelehnt wird; das Profil erlaubt nicht, dies abzuschalten. Anfragen, die die Prüfung ablehnt, werden nicht protokolliert. Ein Eintrag enthält den Zeitpunkt, die Anwendung, die Kennung der fragenden Person, wie die Anwendung sie übergibt (oder `anonymous`), die Art des Zugriffs (Zahlen oder Zugriffsprotokoll), die Abfrage wie gestellt und ob sie beantwortet wurde; nie die Antwort.
- Das Zugriffsprotokoll kann exportiert werden, zum Beispiel für den Betriebsrat.

## 7. Konfiguration

- Zählwerk 0.0.0-test, Profil `small-team`, Anwendung `default`.
- Fingerprint: `sha256:e721de23be883d1f2d36f6eab28602bed16849952b3e77a132f55622709a22e6`. Hat die laufende Konfiguration einen anderen Fingerprint, gilt diese Beschreibung nicht mehr.

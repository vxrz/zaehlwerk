# Nutzungsanalyse: Beschreibung der Verarbeitung

Dieses Dokument beschreibt, wie sich die Software Zählwerk zur Nutzungsanalyse in der unter 7. genannten Konfiguration verhält. Es wird aus dieser Konfiguration erzeugt. Es beschreibt die Software, nicht die Rechtslage: Die rechtliche Bewertung bleibt bei den Parteien.

## 1. Zweck und Grenzen

_Zweck: vom Betreiber zu ergänzen._

- Profil `internal-betrvg` (von Beschäftigten genutzte Werkzeuge). Eine Einstellung, die es abschwächen würde, wird beim Start der Anwendung abgewiesen.
- Keine Ansicht zeigt Daten zu einer einzelnen Person.
- Keine Auswertung zeigt eine Zahl für eine Gruppe von weniger als 5 verschiedenen Besuchern (zu den Grenzen siehe 5.). Ausgenommen sind Ereignisse ohne Person dahinter (siehe 2. und 5.).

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
- Seitenaufrufe aus dem Browser: an, nur für diese Routen: `/`, `/processes`, `/processes/:id`, `/system/analytics`.

**Ereignisse**

- Ereignis `monitor.check_ran`: ohne Person dahinter, daher ohne Besucher erfasst; keine Eigenschaften.
- Ereignis `process.run_started`: Eigenschaften `trigger`, `via`.
- Ereignis `setup.first_platform`: keine Eigenschaften.
- Ereignis `setup.first_process`: keine Eigenschaften.
- Ereignis `setup.sso_configured`: keine Eigenschaften.
- Ereignis `setup.vault_unlocked`: keine Eigenschaften.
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

Welche Ereignisse keine Person dahinter haben, legt der Betreiber fest (unter 2. gekennzeichnet); er stellt sicher, dass keine Person sie auslöst. Ein solches Ereignis wird erfasst, ohne die Anfrage zu lesen: ohne IP-Adresse, User-Agent und Benutzerkennung.

## 4. Aufbewahrung und Löschung

- Einzelne Ereignisse mit ihrem Besucher-Hashwert: bis zum Tagesabschluss kurz nach Mitternacht UTC. Danach bleiben nur Tageszahlen.
- Das tägliche Salz: wird beim Tagesabschluss gelöscht.
- Stundenzahlen: werden nicht aufbewahrt.
- Tageszahlen: 25 Monate.
- Zugriffsprotokoll: Zählwerk löscht keine Einträge; wie lange es aufbewahrt wird, entscheidet der Betreiber.
- Tagesabschluss und Löschung laufen als Aufträge. Bis der Tagesabschluss für einen Tag gelaufen ist, sind Salz und einzelne Ereignisse dieses Tages noch gespeichert. Der Tagesabschluss gilt zwei Stunden nach Mitternacht UTC als überfällig; die nächste Nutzung der Analyse startet ihn dann.
- Die Anwendung führt die Löschung selbst aus und muss das mindestens einmal täglich tun; jede spätere Nutzung der Analyse startet einen versäumten Tagesabschluss ebenfalls.

## 5. Auswertung und k-Anonymität

- Kleinste Zeiteinheit einer Antwort: ein Tag.
- k = 5 (das Profil verlangt mindestens 5).
- Zeilen mit weniger als k Besuchern werden ganz weggelassen und weder angezeigt noch mitgezählt. Ließe sich eine weggelassene Zeile aus den übrigen errechnen, wird eine weitere Zeile ebenfalls weggelassen.
- Ereignisse ohne Person dahinter (`monitor.check_ran`) werden genau gezählt, auch unter k. Eine Zeile, die auch andere Ereignisse zählt, folgt k.
- Das gilt innerhalb einer Auswertung. Ein Vergleich verschiedener Auswertungen derselben Tage (zum Beispiel einer Summe und einer Aufschlüsselung) kann die Summe verborgener Zahlen zeigen, in manchen Fällen auch eine einzelne verborgene Zahl. k ist der wichtigste Schutz; es kann erhöht werden.
- Besucher über mehrere Tage werden als Besuchertage gezählt, weil eine Person nicht von einem Tag zum nächsten verknüpft werden kann.
- Eine Abfrage umfasst höchstens 366 Tage.

## 6. Zugriff und Protokollierung

- Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie beantwortet wird. Seite und Skript des Dashboards enthalten keine Daten und werden ohne sie ausgeliefert. Abfragen, die die Anwendung in ihrem eigenen Code stellt, verantwortet sie selbst.
- Jede Abfrage, die die Berechtigungsprüfung passiert, wird protokolliert, ob sie beantwortet oder abgelehnt wird; das Profil erlaubt nicht, dies abzuschalten. Anfragen, die die Prüfung ablehnt, werden nicht protokolliert. Ein Eintrag enthält den Zeitpunkt, die Anwendung, die Kennung der fragenden Person, wie die Anwendung sie übergibt (oder `anonymous`), die Art des Zugriffs (Zahlen oder Zugriffsprotokoll), die Abfrage wie gestellt und ob sie beantwortet wurde; nie die Antwort.
- Das Zugriffsprotokoll kann exportiert werden, zum Beispiel für den Betriebsrat.

## 7. Konfiguration

- Zählwerk 0.0.0-test, Profil `internal-betrvg`, Anwendung `steward`.
- Fingerprint: `sha256:5cfde763fed6d481b4e7edd91879b9ceb2f261d3b0cbe69227b03197ef108ba7`. Hat die laufende Konfiguration einen anderen Fingerprint, gilt diese Beschreibung nicht mehr.

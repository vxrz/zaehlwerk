# Verzeichnis von Verarbeitungstätigkeiten: Nutzungsanalyse

Dieser Eintrag beschreibt die Verarbeitung durch die Software Zählwerk zur Nutzungsanalyse in der unter 8. genannten Konfiguration, gegliedert nach Art. 12 Abs. 2 des Datenschutzgesetzes (DSG). Er wird aus dieser Konfiguration erzeugt. Kursiv gesetzte Teile hängen vom Betreiber ab, der sie ausfüllt. Er beschreibt die Software, nicht die Rechtslage: Die rechtliche Bewertung bleibt bei den Parteien. Ob der Betreiber überhaupt ein Verzeichnis führen muss, beurteilt der Betreiber.

## 1. Verantwortlicher

_Name und Kontaktdaten des Verantwortlichen, gegebenenfalls des gemeinsam Verantwortlichen oder Vertreters, und des Datenschutzbeauftragten: vom Betreiber zu ergänzen._

## 2. Bearbeitungszweck

- _Zweck: vom Betreiber zu ergänzen._
- Nutzungsstatistik der Anwendung `steward`: Seitenaufrufe nach Routenvorlage und Ereignisse nach Name, als Zahlen. Abschnitt 7 beschreibt ihre Grenzen.
- Profil `internal-betrvg` (von Beschäftigten genutzte Werkzeuge). Eine Einstellung, die es abschwächen würde, wird beim Start der Anwendung abgewiesen.
- _Rechtsgrundlage, bei einem berechtigten Interesse auch dieses Interesse: vom Betreiber zu ergänzen._

## 3. Kategorien betroffener Personen und bearbeiteter Personendaten

- Betroffene Personen: Besucher, also die Personen, deren Seitenaufrufe und Ereignisse die Anwendung erfasst.
- Betroffene Personen: die Personen, die Zahlen abfragen, soweit das Zugriffsprotokoll sie erfasst.
- Gespeichert für jeden Seitenaufruf und jedes Ereignis: der Zeitpunkt, gekürzt auf den Tag (UTC); die Routenvorlage einer Seite (zum Beispiel `/items/:id`) oder der Name eines Ereignisses; die erlaubten Eigenschaften des Ereignisses; der Besucher-Hashwert; die Geräteklasse (Desktop, Mobilgerät oder Tablet).
- Ereignis `process.run_started`: Eigenschaften `trigger`, `via`.
- Ereignis `setup.first_platform`: keine Eigenschaften.
- Ereignis `setup.first_process`: keine Eigenschaften.
- Ereignis `setup.sso_configured`: keine Eigenschaften.
- Ereignis `setup.vault_unlocked`: keine Eigenschaften.
- Ein Ereignisname, den die Anwendung sendet, der aber nicht festgelegt ist, wird ohne Eigenschaften erfasst.
- Nur im Arbeitsspeicher gelesen, wenn eine Anfrage erfasst wird, nie gespeichert: die IP-Adresse und der User-Agent. Sie dienen dazu, den Besucher-Hashwert und die Geräteklasse zu bestimmen und Bots zu erkennen.
- Werte von Eigenschaften übergibt die Anwendung; der Betreiber stellt sicher, dass sie keine personenbezogenen Daten enthalten.
- Von den Personen, die Zahlen abfragen, enthält das Zugriffsprotokoll die Kennung, die die Anwendung übergibt (oder `anonymous`), den Zeitpunkt und die Abfrage wie gestellt, nie die Antwort.

## 4. Kategorien der Empfänger

- Zählwerk speichert die Daten nur in der eigenen Datenbank der Anwendung und übermittelt sie an niemanden.
- Zahlen sehen die Personen, die die Berechtigungsprüfung der Anwendung zulässt.
- _Weitere Empfänger, zum Beispiel ein Hosting-Anbieter oder andere Auftragsverarbeiter: vom Betreiber zu ergänzen._

## 5. Bekanntgabe ins Ausland

- Zählwerk selbst gibt keine Daten ins Ausland bekannt.
- _Staaten, in die Daten ins Ausland bekannt gegeben werden, und die Garantien nach Art. 16 Abs. 2 DSG oder die Ausnahme, auf die sich der Betreiber stützt: vom Betreiber zu ergänzen._

## 6. Aufbewahrungsdauer

- Einzelne Ereignisse mit ihrem Besucher-Hashwert: bis zum Tagesabschluss kurz nach Mitternacht UTC. Danach bleiben nur Tageszahlen.
- Das tägliche Salz: wird beim Tagesabschluss gelöscht.
- Stundenzahlen: werden nicht aufbewahrt.
- Tageszahlen: 25 Monate.
- Zugriffsprotokoll: Zählwerk löscht keine Einträge; wie lange es aufbewahrt wird, entscheidet der Betreiber.
- Tagesabschluss und Löschung laufen als Aufträge. Bis der Tagesabschluss für einen Tag gelaufen ist, sind Salz und einzelne Ereignisse dieses Tages noch gespeichert. Der Tagesabschluss gilt zwei Stunden nach Mitternacht UTC als überfällig; die nächste Nutzung der Analyse startet ihn dann.
- Die Anwendung führt die Löschung selbst aus und muss das mindestens einmal täglich tun; jede spätere Nutzung der Analyse startet einen versäumten Tagesabschluss ebenfalls.

## 7. Massnahmen zur Datensicherheit

- Pseudonymisierung: Der Besucher-Hashwert wird aus IP-Adresse und User-Agent berechnet, mit einem Zufallswert, der jeden Tag ersetzt wird. Der Zufallswert wird beim Tagesabschluss gelöscht, sodass eine Person nicht über Tage hinweg verknüpft werden kann.
- Datenminimierung: nie erfasst werden vollständige Adressen (URLs) von Seiten; Abfrageparameter (Query-Strings); IP-Adressen; User-Agents (Angaben zu Browser und System); Benutzerkennungen oder Namen von Besuchern (eine Benutzerkennung dient nur dem täglichen Hashwert); Cookies oder andere auf dem Gerät gespeicherte Daten; die verweisende Seite; Kampagnenparameter (UTM); Land.
- Auf dem Gerät der Besucher wird nichts gespeichert: keine Cookies und kein lokaler Speicher.
- Kleinste Zeiteinheit einer Antwort: ein Tag. Keine Ansicht zeigt Daten zu einer einzelnen Person.
- Zeilen mit weniger als 5 verschiedenen Besuchern werden weggelassen, ebenso eine weitere Zeile, wenn sich eine verborgene aus den übrigen derselben Auswertung errechnen liesse.
- Jede Anfrage nach Daten durchläuft die Berechtigungsprüfung der Anwendung, bevor sie beantwortet wird.
- Jede Abfrage, die die Prüfung passiert, wird protokolliert, ob sie beantwortet oder abgelehnt wird; das Profil erlaubt nicht, dies abzuschalten.
- _Weitere Massnahmen des Betreibers, zum Beispiel für Datenbank, Sicherungen und den Zugang zu den Servern: vom Betreiber zu ergänzen._

## 8. Konfiguration

- Zählwerk 0.0.0-test, Profil `internal-betrvg`, Anwendung `steward`.
- Fingerprint: `sha256:090bf880d8540081e37d8a7f304a93ba27f42a57862c7ae14796e7551f5a47b1`. Hat die laufende Konfiguration einen anderen Fingerprint, gilt diese Beschreibung nicht mehr.

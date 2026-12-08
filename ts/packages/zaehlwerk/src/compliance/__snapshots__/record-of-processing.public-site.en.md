# Record of processing activities: usage analytics

This entry describes the processing by the usage analytics software Zählwerk in the configuration named under 8, under the headings of Art. 30(1) GDPR. It is generated from that configuration. Parts in italics depend on the operator, who fills them in. It describes the software, not the legal position: the legal assessment stays with the parties.

## 1. Controller

_Name and contact details of the controller, of any joint controller or representative, and of the data protection officer: to be filled in by the operator._

## 2. Purposes of the processing

- _Purpose: to be filled in by the operator._
- Usage statistics of the application `default`: page views by route template and events by name, as figures. Section 7 describes their limits.
- Profile `public-site` (Public websites). A setting that would weaken it is refused when the application starts.
- _Legal basis, and for a legitimate interest the interest pursued: to be filled in by the operator._

## 3. Categories of data subjects and of personal data

- Data subjects: visitors, the people whose page views and events the application records.
- Stored for each page view or event: the time, truncated to the hour (UTC); the route template of a page (for example `/items/:id`) or the name of an event; the allowed event properties; the visitor hash; the host name of the referring site; the device class (desktop, mobile or tablet).
- No events are declared.
- An event name the application sends that is not declared is recorded without properties.
- Read only in memory when a request is recorded, never stored: the IP address and the user agent. They serve to compute the visitor hash and the device class, and to recognise bots.
- Property values are passed by the application; the operator makes sure they contain no personal data.

## 4. Recipients

- Zählwerk stores the data only in the application's own database and sends it to no one.
- Figures are shown to the people the application's authorisation check lets through.
- _Other recipients, for example a hosting provider or other processors: to be filled in by the operator._

## 5. Transfers to third countries

- Zählwerk transfers no data itself.
- _Transfers that follow from where the application and its database are hosted: to be filled in by the operator._

## 6. Time limits for erasure

- Single events with their visitor hash: 30 days.
- The daily salt: deleted at day close.
- Hourly figures: 13 months.
- Daily figures: 25 months.
- Day close and deletion run as jobs. Until day close has run for a day, that day's salt is still stored. Day close counts as overdue two hours after midnight UTC; the next use of the analytics then starts it.
- Deletion runs automatically in the application.

## 7. Technical and organisational measures

- Pseudonymisation: the visitor hash is computed from the IP address and user agent, salted with a random value that is replaced every day. The salt is deleted at day close, so a person cannot be linked across days.
- Data minimisation: never recorded are full addresses (URLs) of pages; query strings; IP addresses; user agents (browser and system details); user ids or names of visitors (a user id is only used for the daily hash); cookies or anything else stored on the device; campaign parameters (UTM); country.
- Nothing is stored on the visitor's device: no cookies and no local storage.
- Smallest time unit in any answer: one hour. No view shows data for one person.
- Figures are shown whatever the size of the group (k = 1).
- Every request for data passes the application's authorisation check before it is answered.
- No access log is kept.
- _Further measures of the operator, for example for the database, backups and access to the servers: to be filled in by the operator._

## 8. Configuration

- Zählwerk 0.0.0-test, profile `public-site`, application `default`.
- Fingerprint: `sha256:79157c735cfa62da9fe6f5fb115677b66a199a13701ce530d3f1fad8b74081fc`. If the running configuration has a different fingerprint, this description no longer applies.

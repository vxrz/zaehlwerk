# Record of processing activities: usage analytics

This entry describes the processing by the usage analytics software Zählwerk in the configuration named under 8, under the headings of Art. 12(2) of the Federal Act on Data Protection (revFADP). It is generated from that configuration. Parts in italics depend on the operator, who fills them in. It describes the software, not the legal position: the legal assessment stays with the parties. Whether the operator has to keep a record at all is for the operator to assess.

## 1. Controller

_Name and contact details of the controller, of any joint controller or representative, and of the data protection officer: to be filled in by the operator._

## 2. Purposes of the processing

- _Purpose: to be filled in by the operator._
- Usage statistics of the application `steward`: page views by route template and events by name, as figures. Section 7 describes their limits.
- Profile `internal-betrvg` (Tools used by employees). A setting that would weaken it is refused when the application starts.
- _Legal basis, and for a legitimate interest the interest pursued: to be filled in by the operator._

## 3. Categories of data subjects and of personal data

- Data subjects: visitors, the people whose page views and events the application records.
- Data subjects: the people who ask for figures, as far as the access log records them.
- Stored for each page view or event: the time, truncated to the day (UTC); the route template of a page (for example `/items/:id`) or the name of an event; the allowed event properties; the visitor hash; the device class (desktop, mobile or tablet).
- Event `process.run_started`: properties `trigger`, `via`.
- Event `setup.first_platform`: no properties.
- Event `setup.first_process`: no properties.
- Event `setup.sso_configured`: no properties.
- Event `setup.vault_unlocked`: no properties.
- An event name the application sends that is not declared is recorded without properties.
- Read only in memory when a request is recorded, never stored: the IP address and the user agent. They serve to compute the visitor hash and the device class, and to recognise bots.
- Property values are passed by the application; the operator makes sure they contain no personal data.
- Of the people who ask for figures, the access log holds the id the application passes (or `anonymous`), the time and the question as asked, never the answer.

## 4. Categories of recipients

- Zählwerk stores the data only in the application's own database and sends it to no one.
- Figures are shown to the people the application's authorisation check lets through.
- _Other recipients, for example a hosting provider or other processors: to be filled in by the operator._

## 5. Disclosure abroad

- Zählwerk itself discloses no data abroad.
- _States to which data are disclosed abroad, and the guarantees under Art. 16(2) revFADP or the exception relied on: to be filled in by the operator._

## 6. Retention

- Single events with their visitor hash: until day close, shortly after midnight UTC. After that only daily figures remain.
- The daily salt: deleted at day close.
- Hourly figures: not kept.
- Daily figures: 25 months.
- Access log: Zählwerk deletes no entries; the operator decides how long it is kept.
- Day close and deletion run as jobs. Until day close has run for a day, that day's salt and single events are still stored. Day close counts as overdue two hours after midnight UTC; the next use of the analytics then starts it.
- The application runs deletion itself and must do so at least once a day; any later use of the analytics also starts a missed day close.

## 7. Data security measures

- Pseudonymisation: the visitor hash is computed from the IP address and user agent, salted with a random value that is replaced every day. The salt is deleted at day close, so a person cannot be linked across days.
- Data minimisation: never recorded are full addresses (URLs) of pages; query strings; IP addresses; user agents (browser and system details); user ids or names of visitors (a user id is only used for the daily hash); cookies or anything else stored on the device; the referring site; campaign parameters (UTM); country.
- Nothing is stored on the visitor's device: no cookies and no local storage.
- Smallest time unit in any answer: one day. No view shows data for one person.
- Rows for fewer than 5 distinct visitors are left out, and so is a further row where a hidden one could be worked out from the others in the same evaluation.
- Every request for data passes the application's authorisation check before it is answered.
- Every question that passes the check is logged, whether it is answered or refused; the profile does not allow turning this off.
- _Further measures of the operator, for example for the database, backups and access to the servers: to be filled in by the operator._

## 8. Configuration

- Zählwerk 0.0.0-test, profile `internal-betrvg`, application `steward`.
- Fingerprint: `sha256:090bf880d8540081e37d8a7f304a93ba27f42a57862c7ae14796e7551f5a47b1`. If the running configuration has a different fingerprint, this description no longer applies.

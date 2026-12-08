# Audience measurement: check against the CNIL criteria

This document sets the configuration of Zählwerk, described under "Configuration", against the criteria the CNIL applies to audience measurement exempt from consent. It is generated from that configuration and says, for each criterion, what the description allows it to state. It describes the software, not the legal position: the legal assessment stays with the operator, including whether the exemption applies. It does not replace the CNIL's self-assessment tool.

## Result

- 1. Purpose limited to audience measurement: to be confirmed by the operator.
- 2. Aggregate statistics, no data on a single person: not met by the configuration.
- 3. No cross-referencing and no transmission: to be confirmed by the operator.
- 4. Information and objection of users: to be confirmed by the operator.

## 1. Purpose limited to audience measurement

- _Purpose of the measurement: to be filled in by the operator._
- Stored for each page view or event: the time (UTC), truncated to the hour; the route of a page as a template (for example `/items/:id`) or the name of the event; the allowed properties; the visitor code; the host name of the referring site; the device class (desktop, mobile or tablet).
- Never recorded: full addresses (URLs) of pages; query strings; IP addresses; user agents (browser and system details); user ids or names of visitors (a user id is only used for the daily hash); cookies or anything else stored on the device; campaign parameters (UTM); country.
- Nothing is stored on the visitor's device: no cookies and no local storage.
- Property values are passed by the application; the operator makes sure they contain no personal data.
- **Result:** to be confirmed by the operator.

## 2. Aggregate statistics, no data on a single person

- No view shows data for one person.
- Figures are shown whatever the size of the group (k = 1).
- Smallest time unit in any answer: one hour.
- The visitor code is pseudonymous: it is computed from the IP address and user agent, with a random value that is replaced every day. It recognises the same visitor within a day. This document does not call the statistics anonymous: that assessment stays with the operator.
- **Result:** not met by the configuration.

## 3. No cross-referencing and no transmission

- Zählwerk itself stores the data only in the application's own database and sends it to no one, including the provider of the software.
- The random value of the visitor code is deleted at day close: the code cannot follow a person from one day to the next.
- Zählwerk does not know whether the data is combined with other data of the application or of the operator: the description does not say.
- _No cross-referencing with other data: to be confirmed by the operator._
- **Result:** to be confirmed by the operator.

## 4. Information and objection of users

- The description holds neither information for visitors nor a way to object; the operator provides them.
- _Information for visitors and a way to object: to be filled in by the operator._
- The `privacy-policy` document of the `eu` pack describes the processing for the information section, in English and German.
- **Result:** to be confirmed by the operator.

## Configuration

- Zählwerk 0.0.0-test, profile `public-site`, application `default`.
- Fingerprint: `sha256:79157c735cfa62da9fe6f5fb115677b66a199a13701ce530d3f1fad8b74081fc`. If the running configuration has a different fingerprint, this description no longer applies.

# Usage analytics: description of the processing

This document describes how the usage analytics software Zählwerk behaves in the configuration named under 7. It is generated from that configuration. It describes the software, not the legal position: the legal assessment stays with the parties.

## 1. Purpose and limits

_Purpose: to be filled in by the operator._

- Profile `small-team` (Tools used by a team of eight). The operator defined this profile, based on `internal-betrvg`; its rules are listed in this document. A setting that would weaken it is refused when the application starts.
- No view shows data for one person.
- No evaluation shows a figure for a group of fewer than 3 distinct visitors (for the limits of this, see 5).

## 2. Data recorded

- **Time:** recorded. Truncated to the day (UTC).
- **Page or event:** recorded. The route template of a page (for example `/items/:id`), or the name of an event.
- **Event properties:** recorded. Only the allowed keys listed below; values are short texts, numbers or yes/no.
- **Visitor:** recorded. A hash of IP address and user agent, salted with a random value that is replaced every day; it cannot link a person across days.
- **Referrer:** not recorded.
- **Country:** not recorded.
- **Device class:** recorded. Desktop, mobile or tablet, from the user agent; no browser versions.

**Page views**

- Server page views: responses that are HTML pages. Requests from known bots, recognised by their user agent, are not recorded as page views.
- Page views from the browser: off.

**Events**

- No events are declared.
- An event name the application sends that is not declared is recorded without properties.

## 3. Data never recorded

- Full addresses (URLs) of pages
- Query strings
- IP addresses
- User agents (browser and system details)
- User ids or names of visitors (a user id is only used for the daily hash)
- Cookies or anything else stored on the device
- The referring site
- Campaign parameters (UTM)
- Country

Property values are passed by the application. The operator makes sure they contain no personal data. Any property not listed under 2 is dropped when it arrives.

## 4. Retention and deletion

- Single events with their visitor hash: until day close, shortly after midnight UTC. After that only daily figures remain.
- The daily salt: deleted at day close.
- Hourly figures: not kept.
- Daily figures: 25 months.
- Access log: Zählwerk deletes no entries; the operator decides how long it is kept.
- Day close and deletion run as jobs. Until day close has run for a day, that day's salt and single events are still stored. Day close counts as overdue two hours after midnight UTC; the next use of the analytics then starts it.
- Deletion runs automatically in the application.

## 5. Evaluation and k-anonymity

- Smallest time unit in any answer: one day.
- k = 3 (the profile requires at least 3).
- Rows for fewer than k visitors are shown without numbers. Where such a row could be worked out from the others, a further row is shown without numbers as well.
- This holds within one evaluation. Comparing different evaluations of the same days (for example a total and a breakdown) can show the sum of hidden figures, and in some cases one hidden figure. k is the main protection; it can be raised.
- Visitors over several days are counted as visitor-days, because a person cannot be linked from one day to the next.
- One question covers at most 366 days.

## 6. Access and logging

- Every request for data passes the authorisation check of the application before it is answered. The page and script of the dashboard hold no data and are served without it. Questions the application asks in its own code are its own responsibility.
- Every question that passes the authorisation check is logged, whether it is answered or refused; the profile does not allow turning this off. Requests the check refuses are not logged. An entry holds the time, the application, the id of the person asking as the application passes it (or `anonymous`), the kind of access (figures or access log), the question as asked, and whether it was answered; never the answer.
- The access log can be exported, for example for the works council.

## 7. Configuration

- Zählwerk 0.0.0-test, profile `small-team`, application `default`.
- Fingerprint: `sha256:e721de23be883d1f2d36f6eab28602bed16849952b3e77a132f55622709a22e6`. If the running configuration has a different fingerprint, this description no longer applies.

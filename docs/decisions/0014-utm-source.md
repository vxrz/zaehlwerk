# 14. The UTM source is an opt-in view field, stored in rollups under a reserved props key

- Date: 2026-12-07
- Issue: #112

## Context
`spec/profiles.yaml` has said since v0 which profiles may keep the
campaign source (`utm_source: true` for `public-site` and `product`,
`false` for `internal-betrvg`). The event model had no field for it, so
no SDK recorded it, and the compliance description said `utm_source:
false` whatever the profile allowed (spec open question "UTM source has
no event field").

Four constraints shape the design:
- **The value comes from the visitor.** Anyone can put any text into a
  link's `utm_source`, including a name or an email address. Under
  `public-site` (k of 1) any stored value would be shown.
- **The rollup keys cannot grow.** `rollup_hour` and `rollup_day` list
  every dimension column in their primary key. A new key column needs a
  table rebuild on SQLite and a key change on PostgreSQL, which is not an
  additive migration (the same problem as in decision 0008).
- **Fingerprints must not move.** A host that upgrades and changes
  nothing must keep its compliance description and fingerprint, and the
  annexes made from it.
- **Raw URLs are never stored.** The source has to be read from the URL
  before the URL is discarded, as the route template is.

## Decision
- **Opt-in per host, allowed per profile.** A new setting `utmSource`
  (`false` by default, `true`, or `{ allow: [...] }`) turns recording on.
  It is refused at startup where the profile's `utm_source` is `false`.
  The profile field keeps its meaning (may it be kept at all); the host
  decides whether it is. Off, nothing changes: no column is written, the
  dimension is not offered, and the description and its fingerprint stay
  as they were.
- **Views only.** Server views read the first `utm_source` query
  parameter of the request URL, which adapters now pass to `record` as
  `url` and which is not kept. The beacon sends `utm_source` only when the
  page's URL has the parameter; the collector accepts it as an optional
  field. `track()` never records it.
- **Normalised and bounded.** The value is trimmed, lower-cased, runs of
  white space become `-`, and the result must match
  `^[a-z0-9._-]{1,64}$`. Anything else is dropped (the view is recorded
  without a source). `@`, `/`, `%`, `:`, `+` and spaces therefore never
  reach the database, so email addresses and URLs cannot be stored. With
  `{ allow: [...] }` only the listed values (normalised the same way)
  are kept; this bounds the number of distinct values an outsider can
  create and keeps unexpected text out of the dashboard.
- **Free values only from k 5.** A campaign value can be made for one
  recipient (`mail-to-jane-doe`), and then its row counts that person.
  With k of 5 or more such a row is suppressed like any small group;
  below that it would be shown. So `utmSource: true` (or an object
  without `allow`) is refused at startup when the effective k is below 5,
  with a message that explains why and names `utmSource.allow`. With an
  allow-list the host chose every value, and any k is accepted. This is
  a refusal, not a warning: a warning would be logged once and the
  values stored anyway.
- **Storage.**
  - `events` gets a nullable column `utm_source` (migration
    `0003_zw_events_utm_source`, an `ADD COLUMN`).
  - In `rollup_hour` and `rollup_day` the source is stored inside the
    `props` column, as the key `$zw.utm_source` of its canonical JSON,
    and only while the setting is on. The primary keys stay as they are,
    so no table is rebuilt. Day rows group by the member `utm_source`
    like any other dimension.
  - The prefix `$zw.` is reserved for the library: host prop keys that
    start with it are refused in the `props` setting, so a host's prop
    can never be read as the source. Other keys, including ones that
    start with `$`, stay allowed. Later library dimensions that need the
    same treatment use the same prefix.
  - **Turned off later.** Rollup rows written while it was on keep their
    `$zw.utm_source` key; they are no longer asked for (the dimension is
    refused) and age out with rollup retention. New rollup rows have no
    such key. The `events` column keeps its values until the rows age out
    with raw retention.
- **Query.** `utm_source` is a dimension where the profile allows it and
  the host turned it on, with k, complementary suppression and `hide`
  applied as for every other dimension. It combines with every other
  dimension, including `referrer_host`.
- **Compliance.** `fields.utm_source` is `true` and `utm_source` leaves
  `never_recorded` only when recording is on. With an allow-list,
  `fields.utm_source_allow` lists its normalised values, sorted. The
  annex then lists the campaign source as a recorded field, with the
  allowed values where there is a list; the query strings themselves stay
  under "never recorded". Off, the description and its fingerprint are
  those of earlier versions.

Other tools were checked for case handling. Google's GA4 help states
that UTM values are case-sensitive, so `utm_source=google` and
`utm_source=Google` are different values, and lower case is the common
convention ([1], [2]). Plausible's documentation also describes UTM
values as case-sensitive ([3]), but Plausible now merges sources
regardless of capitalisation in its Top Sources report ([4]). Zählwerk
lower-cases and restricts the character set. This costs some fidelity
(`Google Ads` becomes `google-ads`), but keeps the dimension small and
keeps arbitrary visitor text out of the database.

[1]: https://support.google.com/analytics/answer/15593651
[2]: https://support.google.com/analytics/answer/10917952
[3]: https://docs.plausible.io/manual-link-tagging/
[4]: https://plausible.nolt.io/411

## Alternatives considered
- **A `utm_source` column in the rollup tables.** This is the cleanest
  schema, but it changes both primary keys, which is a rebuild on SQLite.
- **The `referrer_host` column, told apart by the grouping** (as
  decision 0008 does for `module` in `name`). Day rows could do that,
  but no row could then group by both referrer and source, and
  `rollup_hour` has no grouping column at all.
- **Recording whenever the profile allows it.** This would change the
  description and fingerprint of every `public-site` and `product` host
  on upgrade, and start storing visitor-supplied text without the host
  deciding to.
- **Keeping the value as sent, up to a length.** Then an email address
  or a URL in a link would be stored, and shown under a k of 1.
- **Other UTM parameters** (medium, campaign, term, content) are out of
  scope. With the reserved `$zw.` prefix they can be added the same way.
- **A warning instead of the k rule.** Logged once at startup and then
  ignored, it would not stop a value made for one recipient from being
  shown.
- **Reserving every key that starts with `$`.** Simpler, but it would
  break hosts that already use such keys for their own props.

## Consequences
- Each grouping member adds rows at day close. A host that turns the
  source on grows `rollup_day` by the groupings that include
  `utm_source`.
- A reader of the raw rollup tables has to read `$zw.utm_source` out of
  `props`. The schema README states the contract.
- Hosts with a prop key starting with `$zw.` must rename it before
  upgrading. This is refused at startup, not silently changed.
- A `public-site` host (k of 1 by default) that wants free values raises
  k to 5; otherwise it lists its campaign values.
- Every adapter passes the request URL to `record`. A host that calls
  `record` itself passes `url` to record sources.

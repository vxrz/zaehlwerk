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
- **Storage.**
  - `events` gets a nullable column `utm_source` (migration
    `0003_zw_events_utm_source`, an `ADD COLUMN`).
  - In `rollup_hour` and `rollup_day` the source is stored inside the
    `props` column, as the key `$utm_source` of its canonical JSON. The
    primary keys stay as they are, so no table is rebuilt. Day rows group
    by the member `utm_source` like any other dimension.
  - Prop keys starting with `$` are reserved for this and refused in the
    `props` setting, so a host's prop can never be read as the source.
- **Query.** `utm_source` is a dimension where the profile allows it and
  the host turned it on, with k, complementary suppression and `hide`
  applied as for every other dimension. It combines with every other
  dimension, including `referrer_host`.
- **Compliance.** `fields.utm_source` is `true` and `utm_source` leaves
  `never_recorded` only when recording is on. The annex then lists the
  campaign source as a recorded field; the query strings themselves stay
  under "never recorded".

Common practice was considered for normalisation. GA4 treats UTM values
as case-sensitive, so `Newsletter` and `newsletter` become two rows, and
its own guidance is to keep campaign values consistently lower-case.
Plausible and Umami store the parameter as it arrives. Zählwerk
lower-cases and restricts the character set instead. This costs some
fidelity (`Google Ads` becomes `google-ads`), but keeps the dimension
small and keeps arbitrary visitor text out of the database.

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
  scope. With the reserved `$` prefix they can be added the same way.

## Consequences
- Each grouping member adds rows at day close. A host that turns the
  source on grows `rollup_day` by the groupings that include
  `utm_source`.
- A reader of the raw rollup tables has to read `$utm_source` out of
  `props`. The schema README states the contract.
- Hosts with a prop key starting with `$` must rename it before
  upgrading. This is refused at startup, not silently changed.
- Every adapter passes the request URL to `record`. A host that calls
  `record` itself passes `url` to record sources.

# 18. Web Vitals per route as daily histograms

- Date: 2026-12-08
- Issue: #117 (the dashboard section: #222)

## Context
Operators want to know whether a page is slow: LCP (largest contentful
paint), INP (interaction to next paint) and CLS (cumulative layout
shift), at the 75th percentile, per route. These are measured only in
the browser, so they need the beacon and the collector.

A raw sample is a number about one page view of one person: how fast
that person's device and network were on that page at that time. Kept
per visitor, the samples would let a reader follow one device across
pages. A percentile over few samples is one of them. So the question is
how to store and answer them without keeping a per-visitor value and
without showing one person's value.

## Decision
**Collection (opt-in).** A host turns it on with `collector.vitals:
true`, where the profile allows it (`collector.web_vitals.allowed`).
The separate browser entry `zaehlwerk/vitals` measures the three values
with the browser's own `PerformanceObserver` and sends one sample per
hard page load to the collector, when the page is first hidden or left:
`{ route, vitals: { lcp, inp, cls } }`. A second call in the same
document does nothing, so a single-page app cannot replay the first
page's buffered entries for another route; LCP and CLS of soft
navigations are not measured. Values are integers: milliseconds for
LCP and INP, thousandths for CLS. The collector checks the route as for
a view (template, allow-list, exclusions, bots).

**Storage: histograms, no per-visitor value.** The sample is not stored
as a row. A value adds 1 to a fixed bucket of `{{prefix}}vitals`, keyed
by day, app, route, metric and the bucket's upper bound. The bounds are
fixed in the spec and are the same in every SDK. A value above the last
bound counts in the last bucket.

**One sample per visitor, route, metric and day.** k visitors must mean
k values: if one person's reloads counted, that person could make up
most of a percentile, or move it, alone. So the collector notes the
sample's daily visitor hash in `{{prefix}}vitals_seen`, keyed by day,
app, route and metric, without the value, and adds to the histogram
only when that row is new. Later samples of the same visitor in the
cell are dropped. The number of samples in a day-cell is therefore the
number of distinct visitors behind it.

- **Hash retention.** Day close deletes `vitals_seen` with the salt, so
  no hash outlives its day.
- **No late changes.** A sample for a closed day is not recorded, as
  for events: its salt is gone, and the write checks the day-close
  marker under the same lock as a new salt. So a closed day's
  histogram never changes again.

**A floor for k.** Performance values hint at a person's device and
connection: a slow phone on a mobile network stands out on a route with
few visitors, even in a bucket. So the profile sets a floor,
`collector.web_vitals.min_k` (5 in every built-in profile that allows
vitals), and the query layer applies max(k, min_k) to vitals answers.
The floor is data in `spec/profiles.yaml`, as for funnels and entry
pages, never a number in an SDK. A custom profile may raise it but not
lower it below that of the profile it extends.

**Answers.**
- **Metrics.** A question asks one metric of `lcp_p75`, `inp_p75` and
  `cls_p75`, alone, and only while `collector.vitals` is on, as `/meta`
  lists them.
- **Per route only.** It is answered per route only: the dimension
  `route`, or a filter on `route`, optionally per day. No other
  dimension or filter is stored, and no total across routes is
  answered, so no hidden route can be derived from a total.
- **What is answered.** A day-cell (day, route, metric) counts only
  when it has samples from at least max(k, min_k) visitors. A route's
  answer adds up the buckets of its counted days and answers the upper
  bound of the bucket that holds the 75th percentile. Uncounted days
  are left out (`partial`); if none count, the cell is suppressed
  `below_k`. Only closed days are answered.
- **Profiles.** `public-site` and `product` allow it.
  `internal-betrvg` does not (`collector.web_vitals.allowed: false`),
  and a custom profile may allow it.

**Buckets instead of exact values.**
- **Exact across days.** Histograms add up exactly across days and
  databases with integer arithmetic, so every SDK gives the same
  percentile on SQLite and PostgreSQL.
- **Coarse by design.** The answer is coarsened to a bucket bound,
  which is also a privacy measure: no exact value is ever shown.
- **Aligned with the thresholds.** The bounds include the common
  "good" and "poor" thresholds (2,500 and 4,000 ms for LCP, 200 and
  500 ms for INP, 0.1 and 0.25 for CLS), so a p75 reads against them
  without loss.

## Alternatives considered
- **Raw samples with the visitor hash until day close, aggregated
  then.** Rejected: it keeps a per-visitor value for up to a day,
  which the issue rules out.
- **Every sample counted, k checked on samples and on visitors.**
  Rejected: k visitors could stand behind a percentile that one of them
  made up with reloads. Keeping the first sample only makes the two
  counts the same.
- **The k of the profile alone.** Rejected: `public-site` has k 1, and
  one sample would then be shown per route and day.
- **Exact percentiles from stored values.** Rejected: it needs the
  values. Floating-point sums also differ between databases.
- **Allowing vitals under `internal-betrvg`.**
  - *For:* vitals measure the software, not the employee.
  - *Against, and decisive:* a sample is still collected from an
    employee's browser on a route, with the hash until day close. A
    works council should decide on that explicitly, so the profile
    refuses it and a custom profile can allow it, as for funnels.
- **A total across routes, or other dimensions (device, country).**
  Rejected for now. A total would need complementary suppression
  across routes. Each extra dimension multiplies the stored rows, and
  device class with route narrows the group.
- **One sample per soft navigation.** Rejected for now: the browser's
  LCP and layout-shift entries belong to the document, not to a route,
  so a second route would get the first page's values.

## Consequences
- **Tables.** Two new tables. Day close deletes `vitals_seen` along
  with the salt, and retention deletes `vitals` with the daily rollups.
- **Live writes.** The collector writes rollup-like rows at ingestion,
  not in a job. Every write takes the day-close marker's row lock, so
  vitals beacons serialise with new salts and day close.
- **Answer granularity.** A p75 is a bucket bound, not a value: "LCP
  p75 at most 2,500 ms".
- **First sample wins.** A visitor's later loads of the same route that
  day do not count, so a day's histogram reflects each visitor's first
  visit.
- **Known limit.** As for counts, a percentile over a group of at least
  k is still one sample's bucket. A reader who knows the values of the
  other visitors on that route and day can narrow the last one down.
  The k floor is the main protection; a host that needs more raises k.
- **Dashboard.** The Performance section on the Pages screen is #222.
- **Ports.** The SDK ports implement the same tables, buckets and
  rules, and pass Z25.

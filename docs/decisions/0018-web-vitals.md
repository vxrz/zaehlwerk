# 18. Web Vitals per route as daily histograms

- Date: 2026-12-08
- Issue: #117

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
true`, where the profile allows it (`collector.web_vitals`). The
separate browser entry `zaehlwerk/vitals` measures the three values
with the browser's own `PerformanceObserver` and sends one sample per
page view to the collector, when the page is hidden or left:
`{ route, vitals: { lcp, inp, cls } }`. Values are integers:
milliseconds for LCP and INP, thousandths for CLS. The collector checks
the route as for a view (template, allow-list, exclusions, bots).

**Storage: histograms, no per-visitor value.** The sample is not stored
as a row. Each value adds 1 to a fixed bucket of `{{prefix}}vitals`,
keyed by day, app, route, metric and the bucket's upper bound. The
bounds are fixed in the spec and are the same in every SDK. A value
above the last bound counts in the last bucket.

**Who contributed.** k must count people, not samples: one person
reloading a page k times must not make a cell visible. So the collector
also notes the sample's daily visitor hash in `{{prefix}}vitals_seen`,
keyed by day, app, route and metric, without the value. The first
sample of a visitor in a cell adds 1 to `{{prefix}}vitals_visitors`.

- **Hash retention.** Day close deletes `vitals_seen` with the salt, so
  no hash outlives its day.
- **No late changes.** A sample for a closed day is not recorded, as
  for events: its salt is gone, and the write checks the day-close
  marker under the same lock as a new salt. So a closed day's
  histogram never changes again.

**Answers.**
- **Metrics.** A question asks one metric of `lcp_p75`, `inp_p75` and
  `cls_p75`, alone.
- **Per route only.** It is answered per route only: the dimension
  `route`, or a filter on `route`, optionally per day. No other
  dimension or filter is stored, and no total across routes is
  answered, so no hidden route can be derived from a total.
- **What is answered.** A day-cell (day, route, metric) counts only
  when it has at least k samples from at least k visitors. A route's
  answer adds up the buckets of its counted days and answers the upper
  bound of the bucket that holds the 75th percentile. Uncounted days
  are left out (`partial`); if none count, the cell is suppressed
  `below_k`. Only closed days are answered.
- **Profiles.** `public-site` and `product` allow it.
  `internal-betrvg` does not (`collector.web_vitals: false`), and a
  custom profile may allow it.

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
- **k on samples only.** Rejected: one person can send k samples. Both
  counts are checked; samples ≥ k still holds, as the issue asks.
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

## Consequences
- **Tables.** Three new tables. Day close deletes `vitals_seen` along
  with the salt, and retention deletes `vitals` and `vitals_visitors`
  with the daily rollups.
- **Live writes.** The collector writes rollup-like rows at ingestion,
  not in a job. Every write takes the day-close marker's row lock, so
  vitals beacons serialise with new salts and day close.
- **Answer granularity.** A p75 is a bucket bound, not a value: "LCP
  p75 at most 2,500 ms".
- **Known limit.** As for counts, a percentile over a group of at least
  k is still one sample's bucket. A reader who knows the values of the
  other k − 1 visitors on that route and day can narrow the last one
  down. k is the main protection; a host that needs more raises it.
- **Ports.** The SDK ports implement the same tables, buckets and
  rules, and pass Z25.

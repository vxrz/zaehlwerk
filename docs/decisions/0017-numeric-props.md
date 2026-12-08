# 17. Numeric props: declared integers, summed per day-cell, shown with k contributors and no dominant one

- Date: 2026-12-08
- Issue: #116

## Context
Props are dimensions: a few allow-listed keys with low-cardinality
values, counted per value. A host also wants to know how long
something took or how many items it held, for example the duration of
an export. Such a value has too many distinct values to be a
dimension. Its sum and its average per group are what is useful.

A sum is not a count. A cell can count k people, but only one of them
may have sent the value, so the cell's sum would be that one person's
value. Even with k senders, one of them can send many events at the
upper bound and make up nearly all of a sum, which then shows roughly
that person's value. Within one breakdown, a hidden sum can be
recovered as the total minus the visible sums, as with counts. And raw
values may not outlive the raw events, nor may what is needed to judge
a value's composition: day close is the last moment the per-visitor
sums can be known.

## Decision
- **Declared, like props.**
  - `numericProps` maps an event name to its numeric keys, each with a
    `unit` and integer bounds `min` and `max`, for example
    `{ 'report.exported': { duration_ms: { unit: 'ms', min: 0, max: 3600000 } } }`.
  - A value is recorded only if it is an integer (a JavaScript safe
    integer). A value outside the bounds is clamped to them, so the
    bounds cap how much one event can move a sum. Any other value is
    dropped. Bounds lie within ±10⁹.
  - A key is numeric everywhere or nowhere: a key in `numericProps`
    may not also be a key in `props`, and a key declared for several
    events has the same unit and bounds for each, because a sum crosses
    event names.
  - Numeric props are never dimensions.
- **A profile field.**
  - `numeric_props.allowed`: `true` for `public-site` and `product`,
    `false` for `internal-betrvg`. Durations of what employees do are
    performance data in the sense of BetrVG § 87(1) No. 6.
  - A custom profile may allow them, as a matter for its works
    agreement. Configuring `numericProps` under a profile that does
    not allow them stops startup with `invalid_config`.
  - `numeric_props.max_share_pct` (p): the largest share one visitor
    may have in a shown value, an integer from 1 to 99; 50 in all three
    built-in profiles. A custom profile may only lower it (at most the
    value of the profile it extends, or 50), as every other way a
    setting could weaken a profile is refused.
  - The field is optional in a profile and defaults to
    `{ allowed: false, max_share_pct: 50 }`, so a custom profile
    written for 0.2 without `extends` stays valid and fails closed.
- **Storage.**
  - Ingestion writes the values to a new raw column, `events.nums`
    (JSON text), not into `props`. The hourly rollup reads `props` and
    never sees a value.
  - Day close writes `rollup_day_num`: per day-cell (the same
    groupings and values as `rollup_day`) and key, the integer `total`,
    the number of `events` that carried the key, the exact distinct
    `visitors` among them, and from the sums per visitor hash of that
    day the largest absolute one (`top`) and the sum of the absolute
    ones (`abs_total`). Events without a visitor add up as one sender.
    With `min` ≥ 0, `abs_total` equals `total`; with negative values a
    visitor's weight is the size of their net sum.
  - Sums are exact (BigInt in TypeScript). Where `abs_total` is above
    2⁵³ − 1, `total`, `top` and `abs_total` are stored as NULL, as no
    SDK could read them back exactly as a number.
  - Day close deletes the day's `rollup_day_num` rows before it writes
    them, so a rerun leaves no key of an earlier run behind.
  - There are no hourly numbers.
  - Retention deletes `rollup_day_num` with `rollup_day`. The raw
    values go with the raw events.
  - Migration `0005_zw_numeric_props` adds the column and the table.
    Nothing existing is changed.
- **Answers.**
  - The metrics `sum:<key>` and `avg:<key>`, for day buckets and whole
    periods; hour buckets refuse them.
  - On each day, a cell's value is suppressed when:
    - its cell is suppressed;
    - fewer than k distinct visitors carried the key (`below_k`);
    - its sum is NULL (`too_large`);
    - one visitor makes up more than p of it, that is
      `top × 100 > p × abs_total` in exact integer arithmetic
      (`dominated`, the (1, p) dominance rule); or
    - it is the smallest other value in a line of the breakdown that
      holds exactly one suppressed value (`complementary`).

    `below_k`, `too_large` and `dominated` start complementary
    suppression alike. A cell with no person behind it is exempt from
    `below_k` and `dominated`, as from k for counts.

    The rule runs over the cells that hold the key, so a hidden value
    is never the only one in its line that is not 0.
  - Across days, a value adds up its shown day-values, and the average
    is the sum of those day totals divided by the sum of their event
    counts, as an IEEE double. A sum above 2⁵³ − 1 in size is
    suppressed (`too_large`), not rounded.
  - Visitor hashes are daily, so the share rule runs per day. Each
    shown day passed it, so a person, even if linked across days, has
    at most p of the summed `abs_total` of the shown days: the
    multi-day sum is bounded too.
  - Values are suppressed one by one, so the counts of a question do
    not change when it also asks for a sum.
  - With `suppressed_rows: show`, the answer lists suppressed values in
    `values_suppressed` and values that leave out days in
    `values_partial`, each with the cell and the metric.
  - With `hide`, nothing is listed, and a value with no contributors
    is `null` like a hidden one, so `null` reads "none, or fewer than
    k".
- **Disclosure.**
  - The compliance description lists the declared keys with unit and
    bounds under `events.numeric`, and the rule under
    `answers.numeric_values` (`{ min_senders: "k", max_share_pct }`),
    both present only when there are any, so existing descriptions and
    their fingerprints stay as they were. The annex states the share
    rule and the limit below.
  - `/meta` adds `sum:<key>` and `avg:<key>` to `metrics` and lists
    the keys in `numeric`, only when there are any.

## Alternatives considered
- **Values in `props`.** Rejected: the hourly rollup groups by `props`,
  so it would store one row per value for 13 months.
- **k on the cell's visitors only.** Rejected: one person's value would
  show in a cell of k people.
- **Hiding the whole cell when its value is below k.** Rejected: the
  counts of a question would then depend on whether it asks for a sum,
  and comparing the two would tell which values are below k.
- **Floats, or `SUM()` in SQL.** Rejected: float sums differ between
  SQLite and PostgreSQL. Integers summed in the SDK are exact and the
  same on both.
- **Min, max and percentiles.** Rejected here: a minimum or maximum is
  one person's value. Percentiles are A7 (#117).
- **Dropping out-of-bounds values.** Rejected: an outlier would vanish
  without a trace. A clamped value still counts, within the bounds.
- **No dominance rule, only k and the bounds.** Rejected: a single
  sender at the bound with many events can make up nearly all of a sum.
  The data to judge it exists only until day close, so the rule cannot
  be added later for days already closed.
- **(n, p) with n > 1, or a p % rule on the second largest sender.**
  Not now: (1, p) is the common baseline and needs one stored figure;
  a stricter rule can be added with a new column.

## Consequences
- A host gets sums and averages per group under the same suppression
  as counts, and no raw value is kept past raw retention.
- **Known limits.**
  - Comparing groupings (a total against a breakdown, or a breakdown
    with a filter) can tell the sum of hidden values, as for counts.
    For numeric values that is a value, not only a count: where one
    hidden cell is the difference, its exact sum shows, also if one
    person sent it. The share rule narrows what such a difference can
    tell, as no shown value is mostly one person's, but does not
    remove it. A host that needs more raises k, lowers p, or narrows
    the bounds.
  - p bounds one visitor; two who together dominate a value are not
    caught.
  - The guarantee is about absolute per-visitor sums. With `min` < 0,
    values cancel, and a shown net sum can still equal one person's
    value: A +50, B +25 and C −25 give a sum of 50, A's value, while A
    has 50 % of an `abs_total` of 100 and passes at p = 50. A host that
    declares signed values should lower p or keep them non-negative.
  - Events without a visitor hash (a profile or request that yields
    none) all count as one sender of their cell. So, unless the cell
    has no person behind it, a value they make up more than p of is
    `dominated`, and one made only of them always is: the rule fails
    closed rather than treating them as many people.
- `internal-betrvg` refuses numeric props unless a custom profile
  allows them.
- **Port follow-ups.** The ports read the new profile field, the
  migration and `rollup_day_num`, and answer the new metrics. The
  dashboard shows them in a later task.

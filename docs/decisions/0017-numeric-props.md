# 17. Numeric props: declared integers, summed per day-cell, shown with k contributors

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
value. Within one breakdown, a hidden sum can be recovered as the total
minus the visible sums, as with counts. And raw values may not outlive
the raw events.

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
  - The field is optional in a profile and defaults to `false`, so a
    custom profile written for 0.2 without `extends` stays valid and
    fails closed.
- **Storage.**
  - Ingestion writes the values to a new raw column, `events.nums`
    (JSON text), not into `props`. The hourly rollup reads `props` and
    never sees a value.
  - Day close writes `rollup_day_num`: per day-cell (the same
    groupings and values as `rollup_day`) and key, the integer `total`,
    the number of `events` that carried the key, and the exact distinct
    `visitors` among them.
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
    - fewer than k distinct visitors carried the key (`below_k`); or
    - it is the smallest other value in a line of the breakdown that
      holds exactly one suppressed value (`complementary`).

    The rule runs over the cells that hold the key, so a hidden value
    is never the only one in its line that is not 0.
  - Across days, a value adds up its shown day-values, and the average
    is the sum of those day totals divided by the sum of their event
    counts, as an IEEE double.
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
    bounds under `events.numeric`, present only when there are any, so
    existing descriptions and their fingerprints stay as they were.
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

## Consequences
- A host gets sums and averages per group under the same suppression
  as counts, and no raw value is kept past raw retention.
- **Known limits.**
  - k counts the people behind a value, not their share. One of k
    people can still dominate a sum, within the bounds; a host that
    needs more narrows the bounds or raises k.
  - As for counts, comparing groupings (a total against a breakdown)
    can tell the sum of hidden values.
- `internal-betrvg` refuses numeric props unless a custom profile
  allows them.
- **Port follow-ups.** The ports read the new profile field, the
  migration and `rollup_day_num`, and answer the new metrics. The
  dashboard shows them in a later task.

# 13. Today is answered before day close, through the last whole bucket, with events only

- Date: 2026-12-08
- Issue: #110

## Context
Answers came from the rollups only: closed hours from `rollup_hour` and
closed days from `rollup_day`. The current day appeared after day close,
so the dashboard was empty for today until after midnight UTC, and
between midnight and day close yesterday was missing too. Hour buckets
of today failed closed (`below_k`), because the day-cell they are checked
against did not exist yet.

The raw events of a day that is not closed are still in the database
with their visitor hashes in every built-in profile (`hash_kept` is
`with_raw_events` or `until_day_close`), so its day-cells can be computed
exactly. The question is what this may reveal.

- **k.** A cell of the day so far must meet k on the day so far, exactly
  as a closed day's cell does.
- **Differencing over time.** A day that is not closed changes while it
  is asked. Two answers about the same cell at 10:00 and 10:05 differ by
  what happened in those five minutes. A single new visitor then shows up
  as "+1 visitor on /payroll between 10:00 and 10:05", which is finer than
  any bucket the profile allows (`time_resolution`), and under
  `internal-betrvg` it is exactly the sub-day view of an employee's work
  that the profile rules out.
- **Differencing visitors.** Whole buckets do not settle visitors. Take
  two answers an hour apart, both at least k, for one cell (a route, a
  filter, a combination of dimensions). Their difference is the number of
  new distinct visitors of that cell in that hour, for example "1".
  Hour cells carry events only, so this would be a new capability, finer
  than anything the profile answers. Complementary suppression works
  within one answer and does not apply to the difference of two.

## Decision
- **Which days.** Every day after the last closed day (the marker
  `job/day_close/last`) is answered from its raw events: today, and a day
  that has ended but is not closed yet. Closed days keep coming from
  `rollup_day`.
- **Through the last whole bucket.** The raw events are read up to
  *through*, the start of the bucket of the profile's `time_resolution`
  (hour under `hour`, day under `day`) that the current time minus the
  rollup grace (5 minutes) falls in. Within one bucket every answer is the
  same, and two answers differ by whole buckets. The grace is the one the
  hourly rollup and day close use, so the hours counted into the day so
  far are those the hourly rollup closes: hour buckets and day cells
  count the same hours, and there is no window in which the day cell
  holds an hour that the hour buckets do not.
- **Events only for the day being counted.** The day *through* falls in
  answers `events` only. Its `visitors` and `visitor_days` are `null` and
  each such row is listed in `suppressed` with the new reason
  `partial_day`; the row is not refused and not hidden, so a question
  over a period that ends today still answers the closed days in full,
  and the dashboard can say "visitors after day close". With what is left,
  two answers an hour apart show how many events a cell gained in that
  hour, which the hourly rollups of an `hour` profile already show.
  Visitors are still used for k and every other suppression rule. A cell
  over several days that counts today shows `events` only too, because
  its visitors would differ by today's new visitors. What remains is one
  bit: a cell that passes k between two answers shows that it reached k
  in that hour, as an hour bucket's suppression already does. Under
  `time_resolution: day` *through* is midnight, so today has no numbers
  until it has ended: the profile answers nothing finer than a day. This
  follows from `time_resolution` in `spec/profiles.yaml`, so a custom
  profile gets the matching behaviour without a new field.
- **Same cells as day close.** The query layer builds the question's
  grouping from the raw events with the function day close uses
  (`groupingRow`): the same members, values and exact distinct visitors.
  A day answered before its day close and after it gives the same numbers
  (tested for several groupings). All suppression rules apply unchanged:
  k, complementary and module lines, rows without a person, `hide`,
  filters and multi-day cells.
- **Hours.** Hour buckets of a day not closed yet are suppressed by its
  day-cell so far instead of failing closed, and only hours before
  *through* are answered.
- **Marking.** An answer whose period reaches the day being counted
  carries `partial_day: { day, through }`. `/meta` reports `today_through`, so the
  dashboard can say "today, until 10:00".
- **Concurrency.** The query reads the marker, the rollups and the raw
  events, then the marker again. If day close moved in between, it reads
  again, so a day is never counted twice (rollup plus raw events) or lost
  to a purge. After three reads it reads the marker and the rollups once
  more: if day close has closed every day the question needs, they answer
  it; otherwise the question is not answered and can be asked again
  (`QueryBusy` in TypeScript, `503` with `Retry-After` over HTTP). A day
  is never left out while `partial_day` claims to cover it. The access log
  records such a question with the outcome `unavailable`, not `answered`,
  so the audit record never claims an answer that was not given.
- **Unchanged.** `authorize`, the access log and `onAccess` see a
  question about today like any other. Ingestion, day close and the
  rollups are unchanged; nothing new is stored.

## Alternatives considered
- Answering up to the second: differencing gives minute-level activity
  per cell, finer than `time_resolution`.
- Fixed refresh windows (every 15 minutes) independent of the profile:
  still finer than an hour, and a second rule next to `time_resolution`.
- A new profile field (`today: answer | omit`): `time_resolution`
  already says how fine answers may be; a second field could contradict
  it.
- Noise on the day so far: the spec promises exact numbers above k, and
  noise that differs between asks can be averaged away.
- Visitors of the day so far, relying on k: the difference of two answers
  is not checked against k, so it can be a single person.
- Refusing questions whose period includes today when they ask for
  visitors: the dashboard's usual question (a period ending today) would
  lose its closed days too.
- Writing partial day rollups every hour: more writes, a second copy of
  day-close logic, and hashes would still have to be kept until day close.

## Consequences
- The dashboard can show today's events (A1b, #111), with visitors
  after day close. Under `internal-betrvg` it shows today only after the
  day has ended.
- A question about today reads raw events, so it costs more than one about
  closed days. The read is one grouped query over the open days of one
  app, using the `(app, ts)` index.
- The access log does not say whether an answer included today; the
  question's period does.
- Every SDK must implement the same read (spec "The day so far").

# 15. Goals are named cells, and funnels are same-day step cells with a gap rule

- Date: 2026-12-08
- Issue: #113

## Context
Hosts want to count conversions ("how many people signed up") and
funnels ("of those who opened pricing, how many started a trial, and how
many paid"). The spec's open question asked whether `product` should
allow same-day funnels that link steps through the daily visitor hash.

Two kinds of numbers are involved.
- **A goal** is one event name or route, optionally with one prop value.
  Day close already stores exactly that cell: `kind,name`, or
  `kind,name,prop.<key>`.
- **A funnel step** counts the people who reached every step up to it
  on one day. That is an intersection of sets of visitors. Only day
  close can compute it, while the day's hashes still exist.

Funnel steps are nested sets. Each step can be at least k while the
difference between two steps is 1. An answer that shows steps of 40 and
39 shows that exactly one person stopped after the first step. A reader
who knows who reached the first step learns what that person did not
do. The figures also have to be safe next to the answers that already
exist. Step 1 of a funnel is the same set of people as its first goal.

## Decision
- **Goals are named questions, not new cells.** The host configures
  `goals`. Each goal is `{ event, prop? }` or `{ route }`, where `prop`
  is one allow-listed key with one value.
  - A goal answer is the answer to the filter question the goal stands
    for: `kind` = `event` with `name`, plus the prop where one is given,
    or `route`. It reads the same day-cells with the same suppression.
  - A goal therefore never shows a figure that the breakdown hides. A
    separately counted goal cell, with suppression of its own, would show
    a cell that the `kind,name` breakdown hides as complementary. The
    total minus the visible rows would then give the cell below k.
- **Funnels are day-cells of their own.** The host configures `funnels`:
  2 to 6 distinct goal ids each.
  - On each day, step *i* counts the distinct visitors who reached
    steps 1 to *i* that day, linked only by the daily hash. Day close
    computes the cells before it deletes hashes or raw events, so
    profiles that keep the hash only until day close work too.
  - Steps are never linked across days: the salt changes daily.
  - The order of events within the day is not checked. Stored times are
    truncated to the profile's resolution (a whole day under
    `internal-betrvg`), so an order could not be told reliably. The
    steps' order only decides which sets are nested.
- **Storage stays in `rollup_day`.** Following decision 0008, a funnel
  row has the grouping `funnel`, the funnel id in `name`, and `props`
  `{"def":"<key>","step":"<n>"}`. `def` is a 16-hex key of the steps'
  goal definitions. A changed definition reads as a different funnel,
  and older days answer as empty. Only steps with at least one visitor
  are stored. No migration is needed.
- **Each funnel answer is checked on its own, step by step, each day:**
  1. A step whose goal day-cell is suppressed in its own breakdown is
     suppressed too, with the same reason. Step 1 is the goal's own
     set, so this step is required. For later steps, which are subsets
     of their goal's set, it is conservative.
  2. A step with fewer than k visitors is suppressed (`below_k`).
  3. **Gap rule.** Walking the steps in order, a step is suppressed
     (`complementary`) when its difference to the last shown step, or
     to the shown goal day-cell of any step up to it, is between 1 and
     k − 1.

  A step is a subset of each of these sets, so every difference between
  a shown step and a shown set that contains it is 0 or at least k.
  - The shown steps split the first shown step's people into groups,
    one between each pair of shown steps plus the last. Every group is
    empty or has at least k people. Hiding a step merges two adjacent
    groups, so the hidden value cannot be worked out from the shown
    ones.
  - The people who reached a goal but not every step before it are
    none, or at least k. Without this check, a funnel of 5 next to a
    goal of 7 would show that 2 people started a trial without seeing
    the pricing page.
- **Several days** follow the existing day-cell rule: only unsuppressed
  day values are added, which mark the bucket `partial`. So a multi-day
  answer adds nothing that one-day answers do not already show.
  `conversion` is step *i* divided by step 1, over the days where both
  are shown (a missing step counts 0). It is rounded to four decimals,
  and is `null` when there is no such day.
- **Low k.** What a profile allows is data in `spec/profiles.yaml`:
  `funnels: { allowed, min_k }`.
  - All three built-in profiles allow funnels with `min_k: 5`.
    `public-site` (default k 1) therefore needs `k` raised to 5 before
    funnels start.
  - At k 1 a step can be one person's actions on one day, which comes
    close to a per-person view. So `min_k` is at least 2 in every
    profile, as a consistency rule.
  - A funnel step whose goal is an event without a person is refused:
    such events have no hash to link.
- **Disclosure.** The compliance description gains `goals` and `funnels`
  only when they are configured. Existing fingerprints and annex texts
  stay as they are. The annex lists them and says that steps are linked
  within one UTC day only.

## Alternatives considered
- **Goal cells of their own.** A goal cell would be identical to a
  `kind,name` cell but suppressed on its own. That is a direct
  differencing attack on the breakdown.
- **Only k on each step.** Nested steps of 40 and 39 would show one
  person's drop-off.
- **Complementary suppression across the funnel line, as in a
  breakdown.** Steps are not a partition, and their differences are.
  The gap rule is the breakdown rule applied to those differences.
- **Checking time order within the day.** Times are truncated to the
  hour, or to the day under `internal-betrvg`. Order would be guessed
  for events in the same hour, and impossible per day.
- **Funnels across days.** The daily salt makes this impossible on
  purpose.
- **Funnels at any k.** At k 1 a funnel can show the path of one person
  through a day.
- **A `funnel` column or table.** That needs a migration. The grouping
  key already separates the rows (decision 0008).

## Consequences
- **Residual risk across funnels.** Each funnel answer is safe on its
  own, and the gap rule holds within it. Two funnels whose steps
  overlap, such as `[a, b, c]` and `[a, c]`, can still be compared. The
  difference of `a∩c` and `a∩b∩c` can be below k. This is the spec's
  known limit across groupings. Funnels are fixed by the host's
  configuration, which the annex lists, not chosen by the reader. A host
  that needs more raises k.
- **The gap rule hides more than k alone.** The hidden steps then have
  to be read as "hidden", not as a drop-off.
- **Changing a funnel or its goals** empties its answers for days closed
  before the change, as a changed module depth does.
- **Day close does more work:** one pass per funnel over the day's
  (visitor, event) groups, and at most six rows per funnel and day.

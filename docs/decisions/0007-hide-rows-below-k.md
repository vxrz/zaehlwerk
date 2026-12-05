# 7. internal-betrvg hides rows below k entirely

- Date: 2026-12-05
- Issue: #45

## Context
k-anonymity suppresses a cell with fewer than k distinct visitors.
Until now the answer still listed such a cell as a row without numbers:
- in `suppressed`, with its dimension values;
- and as `partial` when only some of its days were hidden.

A reader therefore learned that the cell exists, that is, that someone
used this page or event on that day. Under a works agreement that can
itself be a disclosure. For example, "/hr/termination-request was used
by fewer than five people on 3 March" in a team of twelve.

The rule must be a profile setting and never a per-SDK rule. It must
also keep the guarantee that no hidden value can be derived from the
same answer.

## Decision
A new profile field, `query.suppressed_rows`, takes `show` or `hide`.
`public-site` and `product` keep `show`, the behaviour so far.
`internal-betrvg` gets `hide`.

Under `hide`:

- **Suppression is unchanged.** The day-cells, `below_k`, complementary
  suppression and the tie-break all work exactly as with `show`.
- **Suppressed rows are left out.** A row that would be fully suppressed
  is left out of `rows`. That covers both `below_k` and `complementary`
  rows. Showing complementary rows would point to a hidden `below_k` row
  in the same line.
- **`suppressed` is always empty.** No count of hidden rows is given.
  Together with the known routes from `/meta`, a count would tell which
  unlisted routes were used.
- **`partial` is always empty.** A multi-day row adds up only its
  visible day-cells, as with `show`, but it is not marked. A marker would
  say that on some days the row had fewer than k people.
- **Every answer carries `suppressed_rows`.** The value is `show` or
  `hide`. It depends only on the profile, so it reveals nothing about
  the data. A consumer uses it to explain every number in one sentence:
  "Groups and days with fewer than k people are left out". Under `hide`
  it must read a missing row as "none, or fewer than k", never as 0.

Totals. Under `hide`, complementary suppression still leaves either no
row of a line hidden or at least two. So within one grouping, the total
of a separate, coarser question minus the visible rows of a breakdown is
the sum of at least two hidden rows, never one hidden row's value. The
spec's known limit across groupings stays as it is: comparing different
groupings can in some cases still give a hidden cell exactly.

What `hide` does not prevent:
- A total minus the visible rows that is above 0 shows that some hidden
  use existed on that day, and that sum bounds how many rows were hidden.
  Which rows they were stays unknown.
- A reader who has the list of known routes and only two unlisted
  routes can still learn that both were used.

k is the main protection; a host that needs more raises it.

Hour answers follow the same rule. `internal-betrvg` keeps no hourly
rollups, but the field is not tied to one profile.

## Alternatives considered
- **Keep showing suppressed rows and only merge "Unused" with "below k"
  in the dashboard.** The rows would still reveal use.
- **Hide rows and report the number of hidden rows.** That count leaks
  which known routes were used.
- **Hide `below_k` rows but show `complementary` ones.** A complementary
  row exists only because a `below_k` row exists in its line.
- **Keep `partial` under `hide`.** It says exactly that some day had
  fewer than k people for that row.
- **Drop complementary suppression under `hide`.** Without it, the total
  minus the visible rows would give one hidden row's value.

## Consequences
- Under `internal-betrvg`, the dashboard can no longer tell zero from
  hidden. Gaps in series and missing rows mean "none, or fewer than k".
  "Unused" becomes "not used, or used by fewer than k people". Tables
  carry one general note instead of per-row marks.
- Numbers of multi-day rows can be lower than the true count without a
  marker. The answer-level sentence covers this.
- The answer gains a field. Consumers that ignore it keep working, but
  under `hide` they may read missing rows as zero.

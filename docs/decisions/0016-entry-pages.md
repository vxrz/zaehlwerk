# 16. Entry pages come from a visitor's first time bucket, and single-page visitors are day-cells with a gap rule

- Date: 2026-12-08
- Issue: #115

## Context
Hosts want to know where visitors start ("entry pages") and how many
leave after one page ("bounce rate"). Both link a visitor's views to each
other, which the stored rollups cannot do: day-cells count distinct
visitors per route, not per visitor. Only day close sees the daily hash
next to the raw events, as it does for funnels (decision 0015).

Two things make the common definitions unsound here.

- Stored times are truncated to the profile's resolution (an hour, or a
  day under `internal-betrvg`). The order of a visitor's views within one
  bucket is not stored, so "the first view" is unknown whenever the first
  bucket holds views of more than one page.
- A bounce is usually a session with one view. Zählwerk has no sessions:
  the daily salt makes a visitor linkable within one UTC day only.

Like funnel steps, entry and single-page counts are new numbers that can
be compared with numbers already shown: an entry page against the route's
visitors, single-page visitors against the day's visitors.

## Decision
- **Entry page.** Per visitor and UTC day, the route of their views in
  their first time bucket of that day, when all of those views have the
  same route. When that bucket holds two or more routes, the entry page is
  unknown and the visitor counts under the entry route `''` ("several
  pages in the first hour"). Every visitor with a view has exactly one
  entry route, so a day's entry cells partition its visitors of
  `kind` = `view`. The rule uses only what is stored: no row order, no
  finer clock, no guess.
- **Single-page visitors** of a day are those with exactly one view that
  day; events of kind `event` play no part. `single_page_share` divides
  them by the visitors with a view. Both are per UTC day; there are no
  sessions and nothing links days.
- **Where they are counted.** Day close reads, for each app, visitor and
  route, the earliest stored time and the number of views, in the same
  transaction that writes the day's rollups and before it deletes salts,
  hashes or raw events, so profiles that keep the hash only until day
  close count them too. It writes `rollup_day` rows with the grouping
  `entry` (the entry route in `name`) and `single_page` (one row per app
  with a view, also when the count is 0). No migration is needed.
- **Profile field** `entry_pages: { allowed, min_k }`, like `funnels`:
  `public-site` and `product` allow them from k = 5; `internal-betrvg`
  refuses them. A custom profile may allow them, and the annex then says
  that the built-in profile does not. The host opts in with
  `entryPages: true`; startup refuses it where the profile does not allow
  it, where k is below `min_k`, where no visitor hash is kept, and under
  `time_resolution: day`, where every view of a day shares one bucket and
  no entry page could be told apart.
- **Query surface.** A dimension `entry_route`, alone and without
  filters, with `visitors` or `visitor_days`, per day or for the period;
  and the metrics `single_page_visitors` and `single_page_share` in a
  question without dimensions or filters. Hour buckets are refused: the
  counts exist per day only.
- **Suppression, per day.** Entry cells and the single-page count are
  checked against the day-cells they can be compared with, each kept in
  the state of its own question: the `view` cell *V* of `[kind]`, the
  route's cell *R(r)* of `[route]` and its module's cell *M(r)* of
  `[module]`.
  1. When *V* is suppressed or missing, every entry cell and *S* are
     suppressed: the entry cells add up to *V*.
  2. An entry cell below k is `below_k`. An entry cell of route *r* is
     `complementary` when *R(r)* or *M(r)* is shown and exceeds it by 1
     to k − 1; both contain it. Comparing with the route's views (its
     events) needs no rule of its own: views minus entries is at least
     visitors minus entries, and when that is 0, it equals views minus
     visitors, which the route's row already shows.
  3. Entry cells partition *V*. While exactly one is hidden, or the
     hidden ones add up to 1 to k − 1, the smallest shown one is hidden
     too. This is stronger than the complementary rule of a plain
     breakdown, which leaves the hidden sum learnable; here the sum of
     the hidden entry cells is never below k.
  4. *S* is `below_k` below k, and `complementary` when *V* − *S* or,
     with *E('')* shown, *V* − *E('')* − *S* is 1 to k − 1. Checking
     against *V* covers the day's total visitors too: total minus *S* is
     total minus *V*, which the `[kind]` and total cells already show,
     plus *V* − *S*. *S* = 0 is shown; it speaks about all *V* visitors.
  Several days add up only the days on which a cell is shown.
- **The share never reveals a hidden count.** `single_page_share` sums
  *S* and *V* over the same days: those on which *S* is shown. Its
  numerator is a shown number and its denominator a sum of `view` cells
  shown on their own days, so a shown share and a shown visitor count
  never give back an *S* that is hidden. There is no entry-page share in
  the answer; the dashboard computes shares only from shown numbers of
  the same days.
- **Brute force.** A test makes random populations view random routes
  over several days, answers every entry, route, module, `view` and
  single-page cell, and checks that every shown number is true, that no
  shown pair of which one contains the other differs by 1 to k − 1, that
  the hidden entry cells of a day add up to 0 or at least k, and that the
  share's denominator is a sum of shown days.

## Alternatives considered
- **The first view by insertion order** (row id). It would name an entry
  page for almost every visitor, but it reads an order within the
  profile's time bucket, which the truncation exists to hide. Rejected.
- **Attributing an unknown entry to the most viewed route of the first
  hour, or splitting it.** Invents precision and turns counts into
  estimates. Rejected; `''` says plainly that the entry is unknown.
- **A bounce rate per entry page.** Needs single-page counts per route,
  which are small cells next to the route's entry cell and invite
  differencing at every route. Left out; the share is a day total.
- **Single-page visitors under day resolution.** They need no order and
  could work under `internal-betrvg` resolution. Left out to keep one
  flag; a later change can split it if a works agreement asks.
- **Separate migration and tables.** Not needed: `rollup_day` groupings
  carry both counts, and retention deletes them with the day's rows.

## Consequences
- Under hour resolution, a visitor who views several pages within the
  first hour has no known entry page. `''` is therefore often a large
  entry route, and the dashboard labels it as such.
- Known limit, as in decision 0015: the rule compares two numbers at a
  time (plus *V* − *E('')* − *S*). Three or more shown numbers, such as
  the entry cells of a module's routes against the module's cell, can
  leave a number between 1 and k − 1. k is the main protection.
- The new required profile field changes every SDK's profile parser and
  the schema; ports must add `entry_pages` with `funnels`.
- Compliance descriptions change only when `entryPages` is set, so
  existing annexes and fingerprints stay byte for byte the same.

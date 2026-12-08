# 20. Goal and funnel numbers are suppressed by the regions a reader can derive

- Date: 2026-12-08
- Issue: #196

## Context
Decision 0015 suppresses goal and funnel numbers with a gap rule: no
two shown sets, one inside the other, differ by 1 to k − 1. It names a
residual risk. Three or more shown numbers combine by inclusion and
exclusion into counts the rule never compares. The day's visitors minus
goals `a` and `b` plus the step `[a, b]` gives the people who reached
neither goal. `a − [a, b] − [a, c] + [a, b, c]` gives the people who
reached `a` only. Either can be 1. The issue asks for a deterministic
rule that hides until no derivable count is between 1 and k − 1, with
its cost under the caps, and for an exact statement of what remains.

## Decision

### What a reader can derive
On one day, a person's *pattern* is the set of goals they reached. A
goal set S counts the people whose pattern contains S. The set of no
goals counts everyone: it is the day's total visitors. A reader knows
the count of a set when it is shown, and also when it is 0, because a
step or goal that no one reached is shown as absent. These sets are
*known*. The day's total is always taken as known.

A *region* is a set of patterns. A reader can work out its size exactly
when its indicator is a linear combination of the indicators of known
sets. The indicators of all goal sets are linearly independent, so this
holds exactly when the region's Möbius coefficients are zero outside the
known sets. Its size is then that combination of known counts.

- **Blocks.** Take a family D of known sets that is closed under union.
  For each S in D, its *block* is the people in S and in none of D's
  larger sets. Block sizes follow from the counts by Möbius inversion
  from the largest set down: block(S) = n(S) − Σ block(T) over the
  T ⊋ S in D. The blocks of D split the people of its smallest set. The
  issue's two examples are blocks: the people in no goal of
  {∅, a, b, ab}, and the people in `a` only of {a, ab, ac, abc}.
- **Maximal families suffice.** Adding to D a known set T ⊋ S with its
  unions splits the block of S into its block in the larger family and
  the block of T there (or nothing). So every block of a family is a
  disjoint union of blocks of maximal union-closed families of known
  sets. If every block of every maximal family is 0 or at least k, so
  is every disjoint union of blocks, whatever families the blocks come
  from.
- **Not every region is made of blocks.** Regions are closed under
  difference, and a difference of two blocks is a block union only for
  some families. A brute force over every family of known sets of up
  to four goals (all 32 768) and over 2 000 random funnel-shaped
  families of five goals found no region outside the block unions when
  all of these hold:
  - *meet*: the shared goals of two known sets are a known set;
  - *cycle*: removing, one at a time, a goal whose known sets form a
    chain under inclusion removes all goals (the family is β-acyclic);
  - *join*: no known set contains two known sets of two or more goals
    whose union is not known.

  This is shown by exhaustive search up to four goals and random
  search at five, and not proved beyond. Families that break meet or cycle
  usually have such regions: in two funnels `[x, s, t]` and
  `[y, s, t]`, without `{s, t}` known; in three funnels `[a, b]`,
  `[b, c]`, `[c, a]`; and when `{a, b}` is hidden between steps
  `[a, b, c]` and `[a, b, d]`.

### The rule
Per day, all goals and all steps of all funnels are checked together.
`suppressSets` gets every goal set with its count, the zero ones and the
day's total included. A goal's own set keeps its state. A set of two or
more goals with 1 to k − 1 visitors is `below_k`. Then the first of
these rules that finds something hides one set as `complementary`, and
the rules start over until none does:

1. **Gap** (decision 0015): a known strict subset differs from the set
   by 1 to k − 1. The day's total is a subset of every set.
2. **Meet**: two known sets share goals whose set is not known. Pairs
   are taken by their later set, then their earlier one; hidden is the
   later of the first pair that can be hidden, else its earlier one.
3. **Cycle**: goals are removed as under *cycle* above, the first in
   byte order each time. If goals remain and none can go, the last
   known set that still holds two or more of them is hidden.
4. **Block**: a block of a maximal union-closed family is 1 to k − 1.
   Hidden is the last of the set and the unions of its smallest larger
   sets in the family; these define the block.

A set that can be hidden has two or more goals and at least one
visitor. The day's total, a goal's own set and a set of no visitors are
never hidden by these rules. "First" and "last" are in canonical order:
fewer goals first, then the sorted ids in byte order. The arithmetic
is on integer counts. The result is the same in every SDK and for every
order of funnels and goals in the configuration.

**The search for maximal families.** A step of the search holds a
family F (empty at first), the candidates C (all known sets at first,
in canonical order) and the sets left out X. Each step counts against
the budget and then:

- ends without a family if C is empty and X is not;
- yields F if C and X are empty, unless it was yielded before;
- ends without a family if a set in X has its union with every set in
  C and X known (the bound of Bron and Kerbosch: every family below
  would miss it and not be maximal);
- otherwise takes the first candidate T and steps twice. First with T
  and its unions with the sets of F added to F, and C and X reduced to
  the sets not in the new F whose union with each of its sets is known.
  Then with T moved from C to X.

Every candidate's union with each set of F is known, and so is every
left-out set's. So each maximal family is reached by including exactly
its sets, and every yielded family is maximal.

**Budget.** One pass of the search may take 200 000 steps. Beyond
that, every set that can be hidden is hidden that day. Tests under the
caps never reach it.

### Cost under the caps
At most 50 goals and 20 funnels of up to 6 steps give at most 171 sets
per day, the total included. Rules 1 to 3 are polynomial. Rule 4 is
exponential in the worst case, which is why it has a budget. The
budget is per pass of the search, and a pass runs after every hidden
set, so one day can take several passes. A day under the caps, with 20
funnels that share many goals and 40 to 4 000 people, took 5 to 70 ms
in TypeScript, restarts included.

The rules run for every funnel question and every day of its period,
with no cache: a question over 366 days at the caps can take 20 s or
more. The query yields to the event loop between days, so other
requests are served meanwhile, and a test asks for a year. A cache per
day would remove the repeat cost; that is left for a later change.

### How much it hides
Measured on seeded populations of 400 and 4 000 people a day, where
goals are reached independently:

- **Funnels that share only prefixes** (a tree: `[e, m, x, …]` and
  `[e, m, y, …]`): no set is hidden by meet or cycle. Blocks hide only
  where a derived count is small.
- **Converging funnels** `[x, s, t]`, `[y, s, t]`, `[z, s, t]`: the
  later funnels lose the steps from `t` on, every day. A funnel
  `[s, t]`, which shows the shared goals, removes that cost entirely.
- **The brute-force test's seven deliberately overlapping funnels**:
  5 to 7 of their 11 multi-goal sets are hidden on most days.

Hiding is per day and is shown as `complementary`, as for the gap rule.

### What remains
- **Told by what cannot be hidden.** The day's total, the goals' own
  cells and steps that no one reached are never hidden by this rule. A
  region they tell on their own, such as the day's visitors minus two
  goals that no one reached together, can be 1 to k − 1. This is the
  known limit across groupings in the spec's "Day-cells". A region
  whose small part is such a region and whose rest is empty adds
  nothing to it.
- **Regions not made of blocks.** These need a known set that contains
  two known sets of two or more goals whose union is not known (a join
  gap). With four goals, every such family after rules 2 and 3 (48 of
  the 32 768; 12 when all four goals are known) has three goal pairs
  that form a path, inside a known set of all four, and no set of three
  goals known. A four-goal step always comes with its three-goal step,
  so this needs that step hidden on the day. Up to four goals this is
  exhaustive; at five, random search found no other shape; beyond that
  it is not proved.
  Enforcing *join* would close this too. But it would hide a step every
  day in common configurations, such as `[a, b, c, d]` next to
  `[b, d]`, that have no such region.

`regions.brute.test.ts` enumerates every derivable region, in exact
integers:
- for every family of up to three goals;
- for every family of four goals (32 768), where it pins the 48
  families and their shape;
- for 2 000 random funnel-shaped families of five goals that pass rules
  2 and 3, where every one without a join gap is made of blocks;
- for 1 000 random populations and funnel sets of four goals, where
  every small region is told by what cannot be hidden, or is a join
  gap.

`spec/conformance/goal-sets.json` holds cases for every rule with their
expected result, which every SDK runs; the Z30 scenarios check the
rules end to end, including that the order of the configuration does
not matter.

## Alternatives considered
- **Enumerating every derivable region exactly.** The 0/1 vectors in
  the span are found by trying 2^|known sets| combinations per
  component. Under the caps that is up to 2^170.
- **An integer or SAT solver.** It is a dependency, not portable to
  four SDKs, and its results can change between versions.
- **Noise or rounding.** Shown numbers would no longer be true counts,
  which the spec requires.
- **Enforcing the join condition as well.** It would close the last
  residual, but would hide a step daily in shortcut configurations that
  have no residual (see above).
- **Hiding every step that overlaps another funnel.** It is simple, but
  it hides tree-shaped configurations, which are safe without it.

## Consequences
- Decision 0015's residual risk narrows to the two cases above, and
  the spec, the guides and the annex say so.
- Overlapping funnels hide more, also on days with many people. The
  fix is to configure a funnel for the goals they share.
- The day's total is read for every funnel question: one more
  `rollup_day` read per question.
- SDKs implement the four rules, the canonical order, the search and
  its budget as the spec states them. The shared cases, the Z30
  scenarios and the brute-force tests check them.
- Which of two overlapping funnels loses a step depends on the byte
  order of the goal ids, not on the order of the configuration.

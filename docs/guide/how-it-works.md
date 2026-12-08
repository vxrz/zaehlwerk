# How it works

This page explains what Zählwerk stores, what it computes and what a
reader can see. It is written for developers and for works councils and
data-protection officers who need to check the claims. The behaviour is
defined in [`spec/SPEC.md`](../../spec/SPEC.md); this page follows it and
names its known limits. For the status of each component see the
[README](../../README.md).

Contents: [ingestion](#ingestion) · [visitor hash](#the-visitor-hash-and-the-daily-salt) ·
[profiles](#the-three-profiles) · [storage](#storage-tables) ·
[rollups](#rollups-and-day-cells) · [k-anonymity](#k-anonymity-with-complementary-suppression) ·
[multi-day cells](#cells-spanning-several-days) · [hours](#hour-buckets) ·
[filters](#filters-pick-cells-after-suppression) · [access log](#the-access-log-and-the-onaccess-hook) ·
[known limits](#known-limits)

```mermaid
flowchart TB
    subgraph ingestion["Ingestion (one function)"]
        direction TB
        inp["ip, user agent, user id,<br/>raw path, referrer, props, time"] --> keep["kept: route template, device class,<br/>allow-listed props, referrer host,<br/>daily visitor hash, truncated time"]
        inp --> drop["dropped: ip, user agent, user id,<br/>raw path, other props"]
    end
    keep --> ev[("zw_events")]
    ev -->|"hourly rollup"| rh[("zw_rollup_hour")]
    ev -->|"day close"| rd[("zw_rollup_day<br/>events and distinct visitors")]
    rd --> q["Query layer"]
    rh --> q
    q -->|"every question"| al[("zw_access_log")]
    q -->|"every question"| hook["onAccess hook"]
    q --> out["Answer: values, suppressed cells, profile, k"]
```

## Ingestion

Ingestion is one function, `ingest`. It is the only place that reads the
IP address, the user agent, the user id and the raw path. What it returns
carries none of them.

| Input | What happens |
|---|---|
| Route template (`/processes/:id`) | Stored as the event `name`. A request with no matched route (`null` or empty) is not recorded at all. The raw path is not an input to ingestion, so it cannot be stored. Views carry no props. |
| Event name (`track`) | Stored as `name`, kind `event`. |
| Props | Only keys on the host's allow-list for that event name are kept, and only string (up to 64 characters), finite number or boolean values. Everything else is dropped. An event name with no allow-list keeps no props. |
| IP address, user agent, user id | Used once to compute the visitor hash. The user agent is also reduced to a device class (`desktop`, `mobile`, `tablet`). None of the three is stored. |
| Referrer | Reduced to the lowercase host, no port, path or query. Kept only for `view` events and only if the profile keeps referrers. |
| Country | Looked up from the IP address, only if the profile allows it **and** the host enabled it and supplied a lookup function. Off by default. |
| Time | Truncated to the start of the hour or day, depending on the profile. |

`utm_source` appears in the profiles but nothing reads or stores it yet:
the event model has no field for it (open question in the spec).

## The visitor hash and the daily salt

A visitor is a hash, not a person:

```
visitor = first 16 bytes of sha256(salt ‖ app ‖ 0x00 ‖ identity), as 32 hex characters
identity = "u:<user id>"   or   "a:<ip>" 0x00 "<user agent>"
```

- The salt is 32 random bytes, one per UTC day, so the same person gets
  a different hash on each day. The design goal is that nobody, not even
  the operator, can link those hashes across days: that holds once the
  day-close job deletes each day's salt. **Until `dayClose()` has run
  for a day, its salt is kept** (the job runner calls it after midnight
  UTC; `createZaehlwerk` creates it), so anyone
  with database access who knows a user id, or an IP address and user
  agent, can recompute that person's hash for that day.
- The profile says which identity is used, in order of preference.
  `public-site` uses IP and user agent only. `product` and
  `internal-betrvg` use the host's user id when one is passed and fall
  back to IP and user agent. If neither is available the visitor is
  `null`.
- The identity itself is never stored in any profile.
- The store keeps the day's salt in `zw_salt`, so several processes on one
  database compute the same hash. `dayClose()` deletes it, together with
  the day's raw events or visitor hashes where the profile says so.

## The three profiles

A host picks one profile per app. The values below come from
[`spec/profiles.yaml`](../../spec/profiles.yaml); the code reads that
file and never hard-codes them.

| Setting | `public-site` | `product` | `internal-betrvg` |
|---|---|---|---|
| For | Public websites | Customer-facing apps | Tools used by employees |
| Cookies, local storage | None | None | None |
| Visitor identity | IP and user agent | User id, else IP and user agent | User id, else IP and user agent |
| Visitor hash kept | With the raw event | With the raw event | Until day close |
| Referrer host | Yes | Yes | No |
| Country | Optional, off by default | Optional, off by default | Never |
| Time resolution | Hour | Hour | Day |
| Raw events kept | 30 days | 30 days | Until day close, then aggregates only |
| Hourly rollups | Yes, 13 months | Yes, 13 months | None |
| Daily rollups | Yes, 25 months | Yes, 25 months | Yes, 25 months |
| k (smallest group shown) | Default 1, minimum 1 | Default 5, minimum 1 | Default 5, **minimum 5** |
| Per-person views | Never | Never | Never |
| Access log | Optional, off by default | On, required | On, required, exportable |
| Same-day funnels | From k = 5 | From k = 5 | No; a custom profile may allow them |
| Entry pages and single-page visitors | From k = 5 | From k = 5 | No; a custom profile with hour resolution may allow them |

A host may raise k in every profile. For `internal-betrvg` it can never
go below 5; the query layer refuses to start with a lower value. The
`internal-betrvg` profile is designed so that a works agreement can say
that per-person evaluation is technically impossible: no user id is
stored, nothing under five users is shown, answers are per day, and
visitor hashes and salts are deleted at day close.

> **Only once day close runs.** `dayClose()` deletes hashes, raw
> events and salts. The job runner calls it after midnight UTC, or
> when a request finds it overdue; you create the runner yourself
> unless `createZaehlwerk` does, and with `jobs: 'manual'` you
> must call `runJobs()`. Until it has run for a day, `zw_events` keeps
> each event's visitor hash with its route and device, so one
> visitor's actions within that day can be read from the table by
> anyone with database access, and the salt allows recomputing hashes
> (see [Known limits](#known-limits)).

The retention times in the table are the profile defaults. `retention()`
applies them (Z06); it deletes raw events only once day close
has closed their day.

## Storage tables

All tables share a configurable prefix (default `zw_`). Times are integer
milliseconds in UTC. The SQL is portable between SQLite and PostgreSQL.
Column details are in [`spec/schema/README.md`](../../spec/schema/README.md).

| Table | Holds | Written by |
|---|---|---|
| `zw_events` | One row per raw event: time, app, kind, name, props, visitor hash, referrer host, country, device | `store.insertEvent`, with a row from `ingest` |
| `zw_salt` | One salt per UTC day | The store, on first use of a day |
| `zw_rollup_hour` | Event counts per hour, per combination of dimensions | `rollup()` (Z06) |
| `zw_rollup_day` | Event counts and exact distinct visitors per day, per grouping | `dayClose()` (#27) |
| `zw_access_log` | Who asked which question, and when | The query layer |
| `zw_meta` | Applied migrations, job markers | Migrations, `rollup()`, `dayClose()` |

`zw_events` and `zw_salt` grow without bound unless the host calls
`dayClose()` and `retention()`; the job runner does this, and
`createZaehlwerk` creates it.

Hosts that also run Laufzettel must give the two libraries different
prefixes ([decision 0003](../decisions/0003-storage-and-laufzettel-dependency.md)).

## Rollups and day-cells

Raw events are short-lived. What stays are aggregates, written by
idempotent jobs: the hourly rollup, day close and retention exist
(Z06, #27) as functions, and the job runner (Z13, #28) schedules them.
They run in-process by default, from the host's
own cron, or as Laufzettel workflows (decision 0004):

1. `zw.rollup` every hour: counts events per closed hour.
2. `zw.day-close` after midnight UTC: writes the daily rollup with exact
   distinct visitors, deletes the day's salt and, where the profile says
   so, the raw events.
3. `zw.retention` daily: deletes rollups older than their lifetime.

**Why day-cells.** Distinct visitors can only be counted exactly within
one UTC day, because the salt changes. So the privacy check, k, is made
per **day-cell**: one day and one combination of the values of the
dimensions a question groups by. Those are the question's dimensions plus
every filtered dimension, where `route` stands for kind `view` plus
`name`; at most four in all.

`zw_rollup_day` has a `grouping` column that names the dimensions a row
groups by (`''` for the day's total, `kind,name` for views by route,
`device,kind,name` for views by route and device). The day-close job
writes one set of rows per grouping of up to four dimensions the profile
allows, so the query layer always reads an exact visitor count for the
cells it needs. A question that needs more than four grouped dimensions
is refused with `invalid_question`, and so is a filter with more than one
value.

Across days there is no exact count. The metric `visitors` is answered
only for one-day buckets (granularity `day`, or a one-day period). Over
several days use `visitor_days`: the sum of the daily distinct counts. It
is labelled that way because the same person on two days counts twice.

## k-anonymity with complementary suppression

A day-cell with fewer than k distinct visitors is hidden: the answer
gives no value for it and lists it as suppressed (`below_k`). Hiding only
that cell is not enough. A reader who also sees the total could subtract
the visible cells and get the hidden one. So when exactly one cell in a
line of the breakdown is hidden, the smallest other cell in that line is
hidden too (`complementary`). With one dimension, the line is the whole
breakdown. With two dimensions, every row and every column is a line too.
This repeats until no line has exactly one hidden cell.

"Smallest" means fewest visitors, then fewest events, then lowest values
(compared as UTF-8 bytes, member by member), so every SDK picks the same cell.

**Worked example** (scenario Z05, k = 5, one day, one view per user):

| Route | Visitors | Fewer than k? | Then | Shown |
|---|---|---|---|---|
| `/processes` | 20 | no | | 20 |
| `/monitors` | 12 | no | | 12 |
| `/settings` | 8 | no | one cell is hidden, so the smallest other cell is hidden too (`complementary`) | hidden |
| `/audit` | 3 | yes, hidden (`below_k`) | | hidden |

```mermaid
flowchart LR
    a["Day-cells<br/>processes 20<br/>monitors 12<br/>settings 8<br/>audit 3"] --> b["k = 5<br/>audit 3 is below k<br/>hide it: below_k"]
    b --> c["One hidden cell in the line<br/>hide the smallest other:<br/>settings 8: complementary"]
    c --> d["Shown:<br/>processes 20, monitors 12<br/>Hidden: settings, audit"]
```

If only `/audit` were hidden, `total - 20 - 12 - 8` would give 3. With
`/settings` hidden as well, the reader can learn only that the two
together hold 11. The answer looks like this (rows are sorted by value):

```json
{
  "profile": "product",
  "suppressed_rows": "show",
  "k": 5,
  "rows": [
    { "route": "/audit", "events": null, "visitors": null },
    { "route": "/monitors", "events": 12, "visitors": 12 },
    { "route": "/processes", "events": 20, "visitors": 20 },
    { "route": "/settings", "events": null, "visitors": null }
  ],
  "suppressed": [
    { "cell": { "route": "/audit" }, "reason": "below_k" },
    { "cell": { "route": "/settings" }, "reason": "complementary" }
  ],
  "partial": []
}
```

### Rows below k under `internal-betrvg`

Under `product` the answer above lists the hidden rows without numbers.
Under `internal-betrvg` the rows themselves are left out (profile field
`query.suppressed_rows: hide`, decision 0007), because a row would say
that someone used `/audit` that day:

```json
{
  "profile": "internal-betrvg",
  "suppressed_rows": "hide",
  "k": 5,
  "rows": [
    { "route": "/monitors", "events": 12, "visitors": 12 },
    { "route": "/processes", "events": 20, "visitors": 20 }
  ],
  "suppressed": [],
  "partial": []
}
```

Suppression is the same; only the hidden rows, and the lists that name
them, are gone. A missing row means "none, or fewer than k people", never
0. A reader who compares the day's total (43) with these rows can still
tell that 11 visits are hidden, spread over at least two rows.

## Cells spanning several days

When a question covers several days and no day granularity, each cell is
the sum of its day-cells, and the check is made on each day on its own. A
day that was hidden is left out of the sum.

| Day-cells of the cell that were hidden | Result |
|---|---|
| All of them, at least one for `below_k` | The cell is suppressed, `below_k` |
| All of them, all for `complementary` | The cell is suppressed, `complementary` |
| Some of them | The cell is shown **and listed under `partial`**, because its numbers leave those days out |
| None | The cell is shown |

A consumer should therefore treat a `partial` cell as "at least this
much", not as a total. Under `suppressed_rows: hide` the same rows are
summed but not marked, and fully hidden ones are left out.

## Hour buckets

Hour buckets (granularity `hour`) exist only where the profile keeps
hourly rollups (`public-site` and `product`). Under `internal-betrvg` an
hourly question is refused with `not_allowed_by_profile`. Hour buckets
answer `events` only; asking for `visitors` is `invalid_question`.

An hour cell is hidden when its day-cell is hidden, and complementary
suppression is applied again within each hour. Where k is 1 nothing is
hidden.

## Modules

A module is the leading segments of a route template, at the depth set
in `modules.depth` (default 1), up to the first parameter or wildcard:
`/processes/:id/runs` is `/processes`. Day close stores a day-cell for
each module with its exact distinct visitors, so k is checked on the
module itself. Adding up route rows would undercount (hidden routes are
missing, and people do not add up across routes).

A module answer next to a route answer could reveal a hidden route: the
module total minus the visible routes. So in a route breakdown the routes
of one module form a line of their own for complementary suppression.
When one route of a module is hidden, a second route of that module is
hidden too, and the subtraction gives only the sum of at least two. A
deeper module setting can therefore hide more routes (decision 0008).

The depth is part of what is stored. After you change `modules.depth`,
days closed before have no modules at the new depth: grouped by module
they answer as empty, and asked by hour they are hidden.

## Goals and same-day funnels

A goal names a filter question: an event (optionally with one
allow-listed prop value) or a route. It reads the same day-cells as that
question, with the same suppression, so it never shows a number its
breakdown hides. A separately counted goal would: it would equal a cell
the breakdown hides as complementary, and the total minus the visible
rows would give the hidden cell below k.

A funnel lists 2 to 6 goals. On each day, step *i* counts the visitors
who reached steps 1 to *i* that day. Day close links the steps through
the daily visitor hash before it deletes the hashes, then stores one
day-cell per step. Nothing links a person across days, and the order of
the events within a day is not checked: stored times are truncated to
the hour, or the day under `internal-betrvg`.

Steps are nested, so two steps can each have at least k people while
they differ by one: steps of 40 and 39 would show that one person
stopped. So, on each day, every goal and every step of every funnel is
treated as a set of goals, a step being its goal and the goals before
it. A set of one goal is hidden when the goal's own cell is hidden
(step 1 is that very set). A larger set is hidden when it has fewer
than k visitors, or when its difference to any shown smaller set it
contains, from any funnel or goal, is between 1 and k − 1. Sets are
checked smaller first, so the result does not depend on the order of
the configuration. No two shown numbers of which one contains the other
then differ by 1 to k − 1, also across funnels such as `[a, b, c]` and
`[a, c]`. Funnels need k of at least the profile's `funnels.min_k`
(5 in `product` and `public-site`), because at k = 1 a step can be one
person's path through a day (decision 0015).

`internal-betrvg` refuses funnels: a funnel links the steps one
employee takes within a day, and whether that is acceptable is for the
works agreement to decide. A host whose agreement covers it uses a
custom profile that extends `internal-betrvg` with
`funnels: { allowed: true }`; the compliance annex then states that the
built-in profile refuses funnels and that the linking is a matter for
the works agreement. Goals need no permission under any profile.

## Entry pages and single-page visitors

With `entryPages: true`, day close counts, per UTC day, the page each
visitor started on and how many visitors viewed one page only. It reads
the daily visitor hash next to the raw events before it deletes them, and
stores day-cells. Nothing links a person across days.

Stored times are truncated to the hour, so the order of views within an
hour is not known and is not guessed. A visitor's entry page is the route
of their views in their first hour of the day, when all of those views
are of one route. When that hour holds two or more routes, the visitor
counts under the entry route `''`, shown as "several pages in the first
hour". A day's entry cells therefore add up to its visitors with a view.
A single-page visitor viewed exactly one page that day;
`single_page_share` divides them by the visitors with a view.

An entry cell is compared with the cells that contain it: the visitors
of its route, of its module and of all views. It is hidden below k, and
when one of those shown cells exceeds it by 1 to k - 1. Because the
entry cells add up to the day's visitors, hiding one cell would let a
reader subtract the rest; so while exactly one is hidden, or the hidden
ones add up to 1 to k - 1, the smallest shown one is hidden too. The
single-page count is hidden below k (0 is shown) and when it differs from
the visitors with a view, or from them minus the unknown entries, by 1 to
k - 1. A period of several days adds up only the days on which a number
is shown, and the share uses the same days (decision 0016).

Entry pages need k of at least the profile's `entry_pages.min_k` (5 in
`product` and `public-site`) and hour resolution. `internal-betrvg`
refuses them, because they link the pages one employee views within a
day; a works agreement that covers it uses a custom profile that extends
`internal-betrvg` with `time_resolution: hour` and
`entry_pages: { allowed: true }`, and the compliance annex then says that
the built-in profile refuses entry pages.

## Filters pick cells after suppression

A filter does not shrink the data before k is checked. Suppression runs
on the breakdown by all grouped dimensions **including the filtered
ones**, and the filter then picks cells from that result. A question for
`route` filtered on `device = mobile` gets the `mobile` slice of the
`route` by `device` table, which can differ from the plain `route` table.
This way a filter cannot reveal a cell that its breakdown hides. For
example, filtering on a hidden route returns a hidden cell, not its
number.

## The access log and the onAccess hook

Every question is recorded before it is answered: who asked (`actor`,
a string the host supplies), when, and the question's shape, not its
answer. Refused questions are recorded too.

- `zw_access_log` gets one row per question: time, app, actor, action
  (`stats`), the question as JSON and the **outcome** (`answered` or the
  refusal code; `null` for rows written before migration 0002).
- The host's `onAccess(entry)` hook is called with the same entry plus
  the **outcome**: `answered`, `not_allowed_by_profile` or
  `invalid_question`. Steward uses it to write the entry into its own
  audit chain.
- If writing the log or the hook throws, the error propagates and the
  question is not answered.
- The log is on by default where the profile enables it, required in
  `product` and `internal-betrvg`, and cannot be switched off there.
  `internal-betrvg` marks it exportable for works-council review; the
  export itself is not built yet.

## Known limits

- **Suppression is consistent within one grouping only.** If a reader
  combines a total, a breakdown and its margins, or a breakdown and the
  same breakdown with a filter, they can still learn the sum of the
  hidden cells and in some cases a hidden cell exactly. k is the main
  protection; a host that needs more raises it.
- **Goals and funnels are checked two numbers at a time.** Sums and
  differences of three or more shown numbers can still be below k: the
  day's visitors minus goals `a` and `b` plus the step `[a, b]` gives
  the people who reached neither, and `a` minus `[a, b]` minus `[a, c]`
  plus `[a, b, c]` gives those who reached `a` only. This is the same
  kind of limit as above. The host fixes goals and funnels, and the
  compliance documents list them.
- **Entry pages and single-page visitors are checked two numbers at a
  time.** Besides the day's visitors minus the single-page count, the
  rule also checks it minus the unknown entry route. The entry cells of a
  module's routes against the module's cell, or a route's visitors minus
  its entry cell against its other cells, can leave a number between 1
  and k − 1. Many visitors who view several pages do so within their
  first hour, so the entry route `''` is often large.
- **Distinct visitors are exact per day only.** The daily salt makes
  people unlinkable on purpose, so there is no multi-day distinct count,
  only visitor-days.
- **Period length is capped only in the HTTP API.** `GET /stats`
  refuses a period longer than `maxPeriodDays` (default 366); `ask()`
  called from host code has no cap.
- **Closed hours of a day that has not closed yet are reported as
  `below_k`.** The hour cell has no day-cell to check, so it is hidden
  until day close has run.
- **Hashes and salts are deleted only when day close runs (privacy).**
  The job runner calls `dayClose()`; `createZaehlwerk` creates it. Until day close has run for a day,
  `zw_events` keeps that day's events with their daily visitor hash, and
  `zw_salt` keeps its salt. Anyone with database access can follow one
  visitor's events within such a day, and recompute a known person's
  hash for it. The profile promises (hash deleted at day close, no
  linking across days, raw retention) hold for every day `dayClose()`
  has closed.
- `utm_source` is not stored; the access log has no retention job. Of
  the generated documents, only the works-agreement annex is built
  (`renderCompliance`).

# Dashboard design

This is the design that `<zaehlwerk-dashboard>` (Z08, #8) is built to. It
covers the screens, their states, accessibility, layout, theming, wording
and how charts are drawn. It answers the spec's section "Consumers" and
issue #36. The chart decision is
[decision 0006](../decisions/0006-dashboard-charts.md).

Contents:
1. [Principles](#principles)
2. [Who uses it](#who-uses-it)
3. [Structure](#structure)
4. [Screens](#screens)
5. [States](#states)
6. [Charts and tables](#charts-and-tables)
7. [Accessibility](#accessibility)
8. [Responsive layout](#responsive-layout)
9. [Theming, light and dark](#theming-light-and-dark)
10. [Wording and languages](#wording-and-languages)
11. [Component interface](#component-interface)
12. [Data the dashboard needs](#data-the-dashboard-needs)
13. [Budget](#budget)

## Principles

- **Honest numbers.** Every number on screen comes from the query layer
  as an answer to a question. The dashboard never computes new counts
  from visible rows, because hidden rows would silently drop out. A hidden
  number is never shown as zero or interpolated, and it always says why it
  is hidden. Under `suppressed_rows: hide` (decision 0007) the answer
  leaves rows out and nothing says why, so a missing row or day is never
  shown as 0 either: it is "none, or fewer than k people", said once per
  card.
- **The profile is visible.** The active profile and k are always on
  screen. One click explains them in plain language, also for a works
  council.
- **Only offer what can be answered.** Controls are built from the meta
  endpoint. A dimension, granularity or section that the profile or the
  person's rights do not allow is not offered, so a refusal is rare and
  always explained.
- **Neutral change.** Zählwerk cannot know whether more is better, so
  changes against the previous period are shown with an arrow, a sign and
  words, never in good or bad colours.
- **Quiet chrome, loud data.** Thin marks, hairline grids, and the host's
  font and colours.
- **Fits the host.** Themed through CSS variables, it looks like a page of
  the host application, not like an embedded third-party tool.

## Who uses it

| Person | Wants to | Rights |
| --- | --- | --- |
| Maintainer or product owner | See which parts are used, how set-up goes, what is never used | `view` |
| Administrator | The same, and check that day close runs | `view`, `admin` |
| Works council, data protection officer | Check what can be seen and who asked what | `audit` |

The dashboard learns the caller's rights from the meta endpoint (see
[Data the dashboard needs](#data-the-dashboard-needs)). The access log
needs `audit`, as the spec's HTTP API says. `admin` adds the link to the
jobs documentation when day close is overdue.

Steward's four acceptance questions map to screens:
- **Modules:** Pages grouped by module, once module grouping exists (see
  below). Until then, by route.
- **How runs start:** Events, `process.run_started` broken down by its
  `trigger` prop.
- **How far set-up gets:** Events, the getting-started names as a funnel.
- **Never used:** Unused.

## Structure

```mermaid
flowchart TD
    H["Header: title · profile badge · day-close status"] --> F["Filter row: period · compare · filters"]
    F --> N["Sections"]
    N --> O[Overview]
    N --> P["Pages (routes)"]
    N --> E[Events]
    N --> S["Sources (referrers)*"]
    N --> D["Devices, countries*"]
    N --> U["Unused***"]
    N --> A["Access log**"]
    P --> PD["Route detail: trend, devices"]
    E --> ED["Event detail: trend, props, funnel"]
```

\* Only where the profile allows the dimension. \*\* Only where the
profile keeps an access log and the person has `audit`. \*\*\* Only once
meta lists the known names (open question in the spec).

- **One filter row scopes everything below it.** Period, comparison and
  filters apply to every tile, chart and table in every section. Unused
  and the access log are the exceptions: they take no filters, so the
  filters part of the row is not shown there (Unused follows the period;
  the access log has its own actor and outcome filters).
- **Totals can differ from the sum of the rows**, because hidden rows are
  part of the total. A filtered slice can also hide different cells than
  the unfiltered table (see "Known limit" in the spec). Every table with
  hidden rows therefore says "The total includes hidden rows" under it,
  and the dashboard never adds rows up itself. Under `suppressed_rows:
  hide` there are no hidden rows to point at: each card that shows
  numbers says once "Groups and days with fewer than 5 people are left
  out." instead, and no row carries a mark.
- **Detail is a filter.** Opening a route or an event adds the filter
  `route = …` or `name = …` and shows its detail view. Back (the browser,
  or `Esc`) removes the filter. A filter chip holds one value, because the
  spec allows one value per filtered dimension.
- **Adding a filter:** "+ Filter" opens a menu of the dimensions the
  profile allows. Choosing one opens a combobox of that dimension's visible
  values in the current period. Hidden values cannot be picked, so a
  filter never names something the person was not shown.
- **State is addressable.** When the dashboard is served standalone,
  section, period, comparison and filters are kept in the URL fragment, so
  a view can be bookmarked and shared. Embedded, it keeps them in memory
  unless the host sets `sync-url`.

## Screens

The wireframes show about 1200 px width unless they say otherwise. Numbers
are formatted for the locale; the examples use English. Symbols:
- `▮` is a bar;
- `· ·` is the comparison line;
- `░` is the hatch for hidden values;
- `◐` marks a partial value.

### Overview

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Steward analytics          [ internal-betrvg · k 5 · days ⓘ ]   ✓ Closed 3 Dec │
├────────────────────────────────────────────────────────────────────────────┤
│ [ Last 30 days ▾ ]  [✓] Compare with previous 30 days   [ + Filter ]       │
│ 3 Nov – 2 Dec 2026 · days in UTC                                            │
├────────────────────────────────────────────────────────────────────────────┤
│  Overview   Pages   Events   Devices   Unused   Access log                  │
│  ‾‾‾‾‾‾‾‾                                                                   │
│ ┌───────────────────────┐ ┌───────────────────────┐ ┌───────────────────────┐│
│ │ Views                 │ │ Events                │ │ Visitor-days          ││
│ │ 4,210                 │ │ 1,893                 │ │ 612                   ││
│ │ ↑ 12 % vs previous    │ │ ↓ 3 % vs previous     │ │ ↑ 5 % vs previous     ││
│ │ 30 days               │ │ 30 days               │ │ 30 days               ││
│ │ ╱╲_╱‾╲_╱‾╲__╱‾        │ │ _╱‾╲__╱‾╲_╱‾╲         │ │ ╱‾╲_╱‾╲_╱‾╲_          ││
│ └───────────────────────┘ └───────────────────────┘ └───────────────────────┘│
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ Views per day                       ( Views | Events | Visitors )      │ │
│ │ 300 ┤          ╱╲            ╱╲                                         │ │
│ │     ┤ · · · ╱╲╱· ╲· · ╱╲ · ·╱· ╲· · · ·      ── This period            │ │
│ │ 150 ┤ ╱╲  ╱      ╲  ╱  ╲  ╱    ╲   ╱╲        - - Previous period        │ │
│ │     ┤╱  ╲╱        ╲╱    ╲╱      ╲_╱  ░╲                                 │ │
│ │   0 ┼───────────────────────────────────── 1 day hidden (< 5) ░         │ │
│ │      3 Nov            17 Nov            1 Dec      [ Show as table ]   │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
│ ┌───────────────────────────────────┐ ┌──────────────────────────────────┐ │
│ │ Top pages               All pages→│ │ Top events             All events→│ │
│ │ /processes          ▮▮▮▮▮▮▮▮ 1,204│ │ process.run_started  ▮▮▮▮▮▮▮ 702 │ │
│ │ /processes/:id      ▮▮▮▮▮▮    911 │ │ settings.saved       ▮▮▮     233 │ │
│ │ /monitors           ▮▮▮▮      602 │ │ platform.added       ▮▮      118 │ │
│ │ /settings/sso       ░        < 5 ⓘ│ │ sso.configured       ░      < 5 ⓘ│ │
│ └───────────────────────────────────┘ └──────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────┘
```

- **KPI row:** three tiles: views, events, and visitors (for a one-day
  period) or visitor-days (for longer periods). Each total is its own
  question.
  - Each tile shows the value, the change with an arrow, a sign and the
    words "vs previous 30 days", and a sparkline without axes.
  - A tile whose total is hidden shows `< 5` and the explanation link
    instead of the value and sparkline.
- **Trend chart:** one metric at a time, chosen with a segmented control.
  There is never a second y-axis.
  - The current period is a solid line in the accent colour with a 10 %
    area wash.
  - The previous period is a dashed gray line, aligned day by day. The
    dash is its non-colour cue, and the legend names both lines.
- **Top pages and top events:** ranked bar tables of five rows each, with
  links to their sections.

### Pages

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ … header and filter row as above …                                         │
│  Overview  [Pages]  Events  Devices  Unused  Access log                    │
│ Group by: ( Route | Module )            Search routes [            ]       │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ Route ▾                  Views         Visitor-days   Change           │ │
│ │ /processes               ▮▮▮▮▮▮▮▮ 1,204   402         ↑ 18 %           │ │
│ │ /processes/:id           ▮▮▮▮▮▮   911     355         ↑ 4 %            │ │
│ │ /monitors                ▮▮▮▮     ◐ 602   ◐ 190       –                │ │
│ │ /settings/sso            ░       < 5 ⓘ   < 5          –                │ │
│ │ /audit                   ░   hidden ⓘ   hidden        –                │ │
│ │ 32 more routes                                       [ Show all ]      │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
│ The total includes hidden rows. ◐ partial: some days hidden in this number.│
│ ⓘ Why are numbers hidden?                                                  │
└────────────────────────────────────────────────────────────────────────────┘
```

- **Group by module** joins routes by their leading segments
  (`/processes` and `/processes/:id` both become `/processes/*`).
  - It must be a question of its own with its own k check, never a sum of
    the visible rows.
  - Module depth must be fixed in configuration, because day close stores
    the day-cells it is answered from.
  - Both depend on the open question "module grouping" in the spec. Until
    the query layer supports it, the "Group by" control is not shown, and
    Pages lists routes only.
- **Rows** can be sorted by every column, and `aria-sort` marks the sorted
  column. Hidden rows sort last in either direction, because their values
  are unknown.
- **Change** is shown only when both periods' values are visible and
  neither is partial. Otherwise it reads "–", and its tooltip and table
  cell say why ("This period has hidden days").
- **A row opens the route detail:** a trend for that route, with a filter
  chip `Route: /monitors ✕`, and devices for that route where the profile
  allows the combination.

### Events

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Event: process.run_started ✕                                               │
│ ┌──────────────────────────────────────┐ ┌───────────────────────────────┐ │
│ │ Per day                              │ │ By trigger                    │ │
│ │  ╱╲_╱‾╲__╱‾╲_╱‾╲                     │ │ schedule   ▮▮▮▮▮▮▮▮   412     │ │
│ │                                      │ │ manual     ▮▮▮▮       201     │ │
│ │                                      │ │ webhook    ▮▮          84     │ │
│ │                                      │ │ mcp        ░         < 5 ⓘ    │ │
│ └──────────────────────────────────────┘ └───────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────┘
```

- **The list** has the same layout as Pages, by event name.
- **The event detail** adds a breakdown by each allow-listed prop of that
  event, as a ranked bar table.
- **Funnel:** a host can name an ordered list of events in the `funnel`
  attribute, for example Steward's getting-started steps.
  - The detail then shows those events in that order as ordinal bars in
    one hue, getting darker with each step.
  - It is labelled "events per step", not conversion, because people are
    not linked across days, and no step-to-step ratio is shown.
  - A hidden step shows `< 5` or "hidden" like any other cell.

**Decisions for Overview, Pages and Events**
- **One question per number.** Each tile, each series, each table and each
  total is its own question, sent in parallel; the same question is asked
  once. Views are `events` with `kind` = `view`, events are `events` with
  `kind` = `event`. A route filter already means views, and a question with
  both `route` and `kind` is refused, so with a route filter the questions
  about views drop `kind`, and there are no questions about events (the
  Events tile and list are left out, and Events says "Events have no
  route").
- **Cost.** Opening Overview sends about 16 `/stats` questions, each in
  parallel and each written to the access log. Each tile, series and list
  loads and fails on its own.
- **Limits on filters.** A question may group by at most four members (the
  core's rule; `route` counts as two). The screen tells the filter row how
  many more fit; at zero "+ Filter" is disabled and says why. A card whose
  own question would not fit (devices of a route, the props of an event) is
  not asked and shows a note. The screens own `kind`: it is never offered
  as a filter, and one in the URL is ignored.
- **Focus.** Opening a row moves focus to the detail heading; `Esc` (also
  from the filter row, unless a menu or the combobox is open) and the back
  button remove the filter and put focus back on the row.
- **People.** The tile asks `visitors` for a one-day period and
  `visitor_days` for a longer one. The "Visitors per day" series asks
  `visitors` with `granularity=day`, which is always one day per bucket.
- **No row is not hidden.** A day or total with no row had no events and
  reads 0. A hidden cell always has a row (with `null`) and is listed as
  suppressed, so it is never read as 0.
- **Top five.** Hidden rows come after the visible ones; the table's total
  is the total question, never the sum of the rows.
- **Change.** The Change column shows only when comparison is on. It asks
  the previous period's list as one more question. A row missing there had
  none, which reads "–" with the reason "The previous period had none".
- **Cards load on their own.** A refused question (for example route by
  device) shows its message in its own card, with a button that clears the
  filters.
- **Detail.** The route and event details show the trend and the
  breakdowns. A route's devices need `device` in meta and no device filter.
  An event's props are every `prop.*` dimension in meta; a prop the event
  does not have (its only row has no value) gets no card.
- **"+ Filter".** The menu has the dimensions in meta except `module`. The
  values are one question per dimension and period (events by that
  dimension, `kind` = `event` for event names); only values with a visible
  number are listed, at most 100 at a time.
- **Links** use the text colour with an underline: the accent does not meet
  4.5:1 on the surface.

### Sources and devices

```text
┌──────────────────────────────────────┐ ┌───────────────────────────────────┐
│ Sources                              │ │ Devices                           │
│ Direct or unknown  ▮▮▮▮▮▮▮▮  2,110   │ │ ▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇ ▆▆▆▆▆▆ ▅▅        │
│ google.com         ▮▮▮▮▮     1,320   │ │ 68 %             26 %   6 %       │
│ github.com         ▮▮          402   │ │ ■ Desktop  ■ Mobile  ■ Tablet     │
│ news.ycombinator…  ░          < 5 ⓘ  │ │ Desktop  2,863   ↑ 4 %            │
└──────────────────────────────────────┘ │ Mobile   1,095   ↑ 31 %           │
                                         │ Tablet     252   ↓ 2 %            │
                                         └───────────────────────────────────┘
```

- **Sources:** a ranked bar table of referrer hosts, with "Direct or
  unknown" as its own row. It is hidden under `internal-betrvg`.
- **Devices:** desktop, mobile and tablet.
  - They are shown as one tall segmented bar with shares and a legend,
    plus a table of views, visitor-days and change.
  - They use the three categorical colours (see Theming), with 2 px
    surface gaps between the segments.
  - If any device is hidden, the segmented bar is not drawn; only the
    table is shown, because the shares would not add up.
- **Countries:** a ranked bar table, shown only where the profile allows
  country and the host enabled it. There is no map: a map draws attention
  to area, not count.
- **Counts and totals:** each card asks two questions, the breakdown
  and the same question without the dimension, and the bar table's total
  is the second answer. Both carry the filter `kind` = `view`, so every
  number counts views (events of other kinds are left out). No share or
  sum is computed from visible rows, so the devices bar and table show
  counts only, no percentages and no change column.
- **Direct or unknown** is the `referrer_host` value `''`: views with no
  referrer, or one the profile does not keep.
- **Devices bar:** it is also left out when a row is none of the three
  devices (for example no device at all), because the three would then
  not be the whole.

### Unused

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Unused in the last 90 days                         ( Pages | Events )      │
│ Known pages with no views at all. Rarely used pages are not listed here:   │
│ they were used, by fewer than 5 people on each day they were used.         │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ /settings/legacy-import          known since 2 Sep 2026                │ │
│ │ /reports/:id/export              known since 2 Sep 2026                │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────┘
```

This answers Steward's question "which features are never used".
- **Data:** it needs the list of known routes and event names, which the
  query layer does not have yet (see
  [Data the dashboard needs](#data-the-dashboard-needs)). Until it does,
  the section is not shown.
- **Period:** the last 90 days by default; otherwise it follows the
  filter row.
- **Zero versus hidden:** a name is listed only when it has no events at
  all, hidden or not. A name with a hidden count was used, so it is not
  listed.
- **Under `suppressed_rows: hide`** a missing row is no longer a true 0:
  the name is unused, or used by fewer than k people on each day. The
  screen is then titled "Not listed in the last 90 days", the help text
  reads "Known pages with no row: unused, or used by fewer than 5 people
  on each day.", and the general "left out" note shows. It never says
  "unused" or "never happened" on its own.
- **Questions:** one breakdown by `route` and one by `name`, only for the
  lists meta has. "Known since" dates are not shown: nothing is stored
  for the names, so there is no date to show.
- **Period:** the screen looks back 90 days while the period is still the
  host's default one (the `period` attribute, 30 days unless set). Once
  the person picks another period, it follows the filter row. The title
  always names the days it used.
- **No routes:** when meta lists no routes (the collector's `routes` is a
  function, or the collector is off), the Pages list says pages cannot be
  listed and the Events list still works.

### Access log

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Access log                       Actor [ all ▾ ]  Outcome [ all ▾ ]  ⤓ CSV │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ When (UTC)          Actor        Question                   Outcome    │ │
│ │ 3 Dec, 09:14        a.berger     Views by route, 30 days     Answered  │ │
│ │ 3 Dec, 09:13        a.berger     Views by hour, 1 day        ⊘ Refused │ │
│ │ 2 Dec, 16:02        mcp:digest   Events by name, 7 days      Answered  │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
│ Shows who asked which question, never the answer.        [ Load more ]     │
└────────────────────────────────────────────────────────────────────────────┘
```

- **Shown** only where the profile keeps an access log (meta) and the
  person has `audit`.
- **Question:** each question is written out in plain words from its
  shape. The raw JSON is in a disclosure on the row.
- **Outcome:** an icon and a word, never colour alone.
- **Filters:** actor (an exact name, typed) and outcome are sent to the
  API. A change of either restarts paging from the newest entry. The
  outcome column is always shown; an entry from before the column existed
  reads "– Unknown".
- **CSV export** of the filtered log, only where the profile marks the log
  exportable (`internal-betrvg`). Cells that start with `=`, `+`, `-`, `@`,
  a tab or a carriage return get a leading `'`, so spreadsheet programs
  do not run them as formulas. The server writes the CSV and that guard;
  the screen passes the same filters, follows the pages until `next` ends
  and downloads one file through the host's `fetch`, so the file matches
  what is shown. The filters are taken when the export starts, it stops at 50 pages
  (50 000 entries) with an error, and each page it fetches is itself an
  access-log read and is logged.

### Today

"Today" is the first preset of the period menu. It is the one period that
ends today, so it is read before day close (decision 0013, spec "The day
so far"). It is a view of the screens that follow the period (Overview,
Pages, Events, Sources, Devices, Countries); Unused and the access log
ignore it (Unused keeps its own 90 days).

```text
Today ▾   ☐ Compare with the previous day   + Filter        Dec 3, 2026 · Days in UTC
Today so far: counted through 10:00 AM UTC. Read at 10:07 AM UTC.   [ Refresh ]
┌ Views ──────────┐ ┌ Events ─────────┐ ┌ Visitors ───────────────┐
│ 1,420           │ │ 3,880           │ │ after day end ⓘ         │
└─────────────────┘ └─────────────────┘ └─────────────────────────┘
```

- **So far.** A status line under the filter row says through when the
  day is counted (`today_through` from meta, a whole hour under an hourly
  profile) and when it was read. The numbers are partial and grow.
- **Events only.** The API withholds the people of a day that is not over
  (`partial_day`). A visitor number of today is a hidden number like any
  other: "after day end" with the ⓘ, which opens the one explanation,
  and under `hide`, where the answer lists nothing, the same words. It is
  never read as 0, and never as "fewer than k". The explanation gets one
  more paragraph while the period is today.
- **No trend.** One partial day has no line to draw, so the Overview has
  no trend card and the questions for it are not asked. The change
  against a previous period is off: part of a day is not set against a
  whole one ("Not available: today is not a whole day yet.").
- **Refresh.** A button reads everything again (meta, then every card's
  questions, with the previous numbers kept on screen meanwhile), and the
  view reads again by itself every 5 minutes while it is on screen and the
  page is visible. Neither happens within a minute of the last read: the
  button is disabled with the note "Refresh is possible once a minute."
  "Read at" is when the last answer arrived, not when the button was pressed.
- **Before today has numbers.** While the last whole bucket the server
  reads through still lies before today (the first hour of a day, and the
  whole day under a profile that answers whole days only, such as
  `internal-betrvg`), the screens are replaced by one note, and nothing is
  asked, so no 0 is shown that the API did not give: "Today has no numbers
  yet. They appear after the first full hour has been read, from 01:05
  AM UTC." or "This profile shows whole days only, so today has no numbers. A
  day appears once it has ended."
- **Custom range.** It still stops at yesterday: Today is only the
  preset.

## States

| State | When | What the person sees |
| --- | --- | --- |
| Loading, first time | No data yet in this view | Cards keep their final size with a quiet "Loading…" line, and the region has `aria-busy`. No skeleton shimmer |
| Loading, refetch | The period or a filter changed | The previous render stays at full contrast. A 2 px progress line runs along the top of the card, and "Updating…" appears in the card's header after 1 s. The layout does not jump |
| Empty, new install | No day has been closed yet | "No numbers yet. They appear after the first day close, shortly after midnight UTC." Plus the time of the next day close |
| Empty, period | Closed days exist, but the answer has no cells at all in the period | "No views in this period." Plus a button to the last period with data |
| Empty, `hide` | `suppressed_rows` is `hide` and the answer has no rows (no use, or fewer than k people everywhere) | "No groups with at least 5 people in this period." One state for "Empty, period" and "All hidden", which cannot be told apart. Never "No views", no explanation link |
| All hidden | The answer has cells, but all of them are suppressed | "All numbers in this period are hidden: fewer than 5 people on each day." Plus the explanation link. Never "No views" |
| Today | The period is Today | The status line, the refresh button and the numbers of the day so far; see "Today" above |
| Today, no numbers yet | `today_through` still lies before today | One note instead of the screens: "Today has no numbers yet…" or, for a whole-days profile, "…shows whole days only…". No question is asked |
| Suppressed, `below_k` | Fewer than k people on a day | `< 5` in secondary ink, the hatch in charts, and an ⓘ that explains |
| Suppressed, `complementary` | Hidden so another hidden value cannot be worked out | "hidden" in secondary ink, the hatch, and an ⓘ that explains |
| Left out, `hide` | `suppressed_rows` is `hide` and a day or row has no entry | A gap in the line, no hatch, no `0`; a table has no row. Where a number is shown for it, "–" with the text "none, or fewer than 5 people". Its change reads "–". The card says "Groups and days with fewer than 5 people are left out." once. Rows carry no partial mark, and no segmented bar is drawn for devices |
| Suppressed, `partial_day` | A visitor number of the day so far | "after day end" in secondary ink, the hatch, and an ⓘ that explains. Its events are shown. Under `hide` the answer lists nothing; a kept row with no visitors on that day reads the same |
| Partial | Some days of a multi-day cell were hidden | The value with a ◐ mark and the text "2 of 30 days hidden in this number". Its change reads "–" |
| Refused | `not_allowed_by_profile` or `invalid_question`, for example from an old link | An inline message in the card, such as "This profile does not answer questions by hour", and a button that resets to the nearest allowed question |
| Day close overdue | Meta reports `day_close_overdue` | A banner under the header with a warning icon and text: "Day close is overdue. Last run: 1 Dec, 00:14 UTC." With `admin`, a link to the jobs docs. The header's status chip reads "⚠ Day close overdue" |
| No rights | The API answers 401 or 403 | "You do not have access to analytics." Nothing else is rendered |
| Unavailable | The API answers 503 `unavailable`: day close kept moving while the question read (decision 0013) | "The numbers could not be read just now. Please try again in a moment." A retry button in the card, which asks again; the rest of the dashboard stays usable |
| Error | A network error or any other server error | "Could not load the numbers." A retry button; the rest of the dashboard stays usable |

The explanation behind every ⓘ and behind the profile badge is one
panel, opened as a dialog:

> **Why some numbers are hidden.** This dashboard uses the profile
> *internal-betrvg*. It never shows a group of fewer than 5 people on a
> day, so no single person can be picked out. When one number is hidden,
> a second may be hidden too, so the first cannot be worked out from the
> total. Numbers are counted per day, and people are not recognised from
> one day to the next, so "visitor-days" adds up each day's people.
> Totals include the hidden numbers. What this profile collects: … (from
> meta). While the period is Today: Today is counted up to the last full
> hour and keeps growing, so its numbers are partial. Visitors are not
> shown for today: two readings an hour apart would show how many new
> people came in that hour. They appear once the day has ended. What it
> never collects: names, IP addresses, the full addresses of pages.

## Charts and tables

Four forms cover every screen. The job the data has to do picks the form:

| Job | Form | Used for |
| --- | --- | --- |
| A headline number and its change | Stat tile with sparkline | KPI row |
| Change over time | Line, with an area wash for a single series | Trend chart, route and event detail |
| Compare ranked magnitudes | Bar table: a real `<table>` with a bar inside the value cell | Pages, events, sources, countries, props, top lists, funnel |
| One whole in up to three parts | Tall segmented bar plus a table | Devices |

**Marks**
- **Lines:** 2 px with round joins. The comparison line is 2 px gray,
  dashed 6/4.
- **Dots:** end points and focused points are 8 px dots with a 2 px ring
  in the surface colour.
- **Bars:** at most 16 px thick, with a 4 px rounded end, square at the
  baseline, and 2 px surface gaps between bars and between segments.
- **Grid and axes:** gridlines are 1 px solid hairlines. Axis text is in
  secondary ink with tabular figures.
- Value text is never drawn in a series colour.

**Hidden values in charts**
- **Lines:** a hidden day is a gap in the line, never zero and never
  bridged. A hatched band (45° lines in `--zw-hatch`) covers that day.
- **Bar tables:** a hidden row has no bar. A short hatched stub and
  `< 5` or "hidden" take its place.
- **Counted in text:** a line under each chart says what is hidden ("1 day
  hidden (< 5)"), so the gap is never the only signal.

**Comparison**
- **Which period:** the previous period has the same length and ends the
  day before the current one starts.
- **Month presets** compare with the previous calendar month. The two are
  aligned by day of the month, and the label names the month ("vs
  October").
- **Change** is computed only when both values are visible and neither is
  partial; otherwise it reads "–".
- **Missing data:** where the previous period lies beyond the retention of
  the rollups, or has no closed days, the comparison is turned off with
  the note "No data for the previous period". It is off for Today too
  ("Not available: today is not a whole day yet.").

**Interaction**
- **Line charts:** a crosshair snaps to the nearest day. One tooltip lists
  the date, this period's value and the previous period's value with its
  date.
- **Bar tables:** the row is the target, and a hover wash marks it.
- **Tooltips:**
  - They only repeat values that are also in the table view.
  - They meet 1.4.13: the pointer can move onto them without closing them,
    `Esc` dismisses them, and they stay until the pointer or focus leaves.
  - On a line chart the tooltip sits directly below the plot, centred on
    the crosshair, so the pointer reaches it by moving straight down without
    crossing other days. `Esc` dismisses it, also when only the pointer is
    on the chart; it stays hidden until the pointer leaves or an arrow key
    moves the cursor. On touch it stays until `Esc` or a press elsewhere.
    While it is shown it covers what lies under the chart.

**Line chart summary and gaps**
- **Summary label:** it names the chart, the first and last day, and what
  is hidden. It has no total and no "highest" value: a total would add up
  visible days only, and a highest value would be wrong when a hidden day
  was higher. Every value is read from the table or the cursor.
- **Previous period:** a hidden day in the comparison breaks the dashed
  line and has no hatched band. A second line under the chart says so
  ("1 day of the previous period hidden"; "hours" for an hourly series),
  and the summary label repeats it.
- **Hourly axis:** a label is the time in UTC, with the date added to the
  first label and wherever the day changes.

## Accessibility

Target: WCAG 2.2 AA. It is checked with axe in the component tests, and by
hand with NVDA in Firefox and VoiceOver in Safari before release.

**Structure and keyboard**
- **Headings:** one `h2` for the dashboard title and an `h3` for each
  card. With `no-heading` there is no `h2`; the landmark is named by the
  host's `aria-labelledby` or `aria-label`, else the localised default.
- **Sections:** at 600 px and wider they are a `tablist` that wraps onto a
  second line rather than scrolling, with arrow-key movement, `Home`,
  `End` and one tab stop. Narrower, they become a native `select`
  labelled "Section".
- **Focus order** follows reading order: header, filter row, sections,
  then cards from left to right and top to bottom.
- **Controls:** every control is a native element or follows the ARIA
  pattern for its role. The period is a menu button, the explanation and
  the custom range are dialogs, and filter values use a combobox.
- **Focus** is always visible: a 2 px ring with a 2 px offset in
  `--zw-focus`, at least 3:1 against the surface. It is never hidden under
  a sticky element (2.4.11).
- **`Esc`** closes dialogs, menus and tooltips and returns focus to where
  it came from; in a detail view it goes back.

**Charts**
- **The chart container** is a focusable element with `role="group"`,
  `aria-roledescription="chart"` and an `aria-label` that gives the summary.
  For example: "Views per day, 3 Nov to 2 Dec: 4,210 in total, highest 312
  on 14 Nov, 1 day hidden." The SVG inside is `aria-hidden`.
- **Keyboard on a focused line chart:**
  - `←` and `→` move the crosshair one day; `Home` and `End` jump to the
    first and last day.
  - A polite live region announces each position, for example "14 Nov:
    312 views. Previous period, 15 Oct: 280."
  - On a hidden day it says "15 Nov: hidden, fewer than 5 people", or "15
    Nov: hidden so another number cannot be worked out".
- **Show as table** switches the chart to a data table with the same
  numbers, including hidden cells as `< 5` and "hidden". Screen readers
  reach the table without switching, because it is in the DOM as
  visually hidden content after the chart.
- **Sparklines** are decorative (`aria-hidden`). Their tile states the
  value and the change in text.

**Colour and contrast**
- **Contrast:** text has at least 4.5:1. Lines, bars, segments, icons that
  carry meaning, and focus rings have at least 3:1 against the surface
  (1.4.3, 1.4.11). Segments touch only the surface, through 2 px gaps,
  never each other. The default colours below meet all of this in both
  modes; a host that overrides them must keep it.
- **Never colour alone:**
  - change has an arrow and a sign;
  - outcomes and warnings have an icon and a word;
  - the comparison line is dashed;
  - series have a legend, and up to three also have direct labels;
  - hidden values have text as well as the hatch.
- **`forced-colors: active`:** marks use system colours (`CanvasText`,
  `Highlight`), and the hatch is kept.

**Other**
- **Targets** are at least 24 × 24 px (2.5.8); on touch screens, rows are
  44 px.
- **`prefers-reduced-motion`:** no transitions at all. Otherwise only
  opacity fades of at most 150 ms.
- **Reflow** at 320 px width and 400 % zoom works without horizontal
  scrolling (1.4.10). Wide data tables scroll inside themselves, which
  1.4.10 allows for tables.
- **Formats:** numbers and dates are formatted with `Intl` for the
  locale, and the component sets `lang` on its root.

## Responsive layout

The component is often embedded in a host's layout, so it responds to its
own width with container queries, not to the viewport.

| Width of the component | Layout |
| --- | --- |
| ≥ 960 px | KPI row in three columns; cards side by side in two columns |
| 600–959 px | KPI row in three columns; cards in one column |
| < 600 px | One column. The filter row collapses to two buttons, "Last 30 days ▾" and "Filters (1)", which open a sheet. Sections are a select. Bar tables keep the name and the main value; the other columns move into a row that expands |

Phone (about 375 px):

```text
┌───────────────────────────────┐
│ Steward analytics             │
│ [internal-betrvg · k 5 ⓘ]     │
│ ✓ Closed 3 Dec                │
│ [ Last 30 days ▾ ][ Filters ] │
│ Section [ Overview        ▾ ] │
│ ┌───────────────────────────┐ │
│ │ Views          4,210      │ │
│ │ ↑ 12 % vs prev. 30 days   │ │
│ ├───────────────────────────┤ │
│ │ Events         1,893      │ │
│ │ ↓ 3 % vs prev. 30 days    │ │
│ ├───────────────────────────┤ │
│ │ Visitor-days   612        │ │
│ │ ↑ 5 % vs prev. 30 days    │ │
│ └───────────────────────────┘ │
│ Views per day                 │
│ ╱╲_╱‾╲_╱‾╲__╱‾╲_░_╱           │
│ 3 Nov          2 Dec          │
│ Top pages                     │
│ /processes        ▮▮▮▮ 1,204 ›│
│ /processes/:id    ▮▮▮   911  ›│
└───────────────────────────────┘
```

## Theming, light and dark

The component draws everything from CSS custom properties, which reach
inside its shadow root. Each has a default; a host overrides the ones it
needs.

| Variable | Light default | Dark default | Use |
| --- | --- | --- | --- |
| `--zw-font` | `system-ui, sans-serif` | same | All text |
| `--zw-surface` | `#ffffff` | `#242424` | Cards, charts |
| `--zw-page` | `#f8f9fa` | `#1a1a1a` | Behind the cards |
| `--zw-text` | `#191919` | `#efefef` | Primary text and values |
| `--zw-text-muted` | `#666666` | `#a3a3a3` | Labels, axes, hidden values |
| `--zw-border` | `#e7e7e7` | `#383838` | Card borders, gridlines |
| `--zw-accent` | `#257de0` | `#338ced` | Current period, bars |
| `--zw-focus` | `var(--zw-accent)` | same | Focus ring |
| `--zw-compare` | `#8a8a8a` | `#7a7a7a` | Previous period |
| `--zw-hatch` | `#666666` at 30 % | `#a3a3a3` at 30 % | Hatch for hidden values |
| `--zw-series-1..3` | `#257de0`, `#c9531a`, `#008a6e` | `#338ced`, `#e76624`, `#00a888` | Devices |
| `--zw-warning` | `#9a6700` | `#fbb315` | Icon of the overdue banner (always with text) |
| `--zw-radius` | `8px` | same | Cards and controls |

Contrast of the defaults against the surface:

| Colour | Light (on `#ffffff`) | Dark (on `#242424`) |
| --- | --- | --- |
| Muted text | 5.7:1 | 6.2:1 |
| Accent | 4.1:1 | 4.5:1 |
| Comparison | 3.5:1 | 3.6:1 |
| Warning | 4.9:1 | 8.6:1 |
| Devices | 4.1, 4.0 and 4.5:1 | all above 3:1 |

The device colours were checked for colour-vision deficiency with a
palette validator (CVD simulation, OKLab ΔE), and all pairs pass in both
modes. The worst pair has ΔE 11.3 in light mode and 12.8 in dark mode,
against a target of 8.

**Parts.** For finer styling the component exposes these parts:
`header`, `profile`, `status`, `filters`, `sections`, `card`, `tile`,
`chart`, `table`, `banner` and `dialog`.

**Light or dark.** The `theme` attribute is `auto` (follows
`prefers-color-scheme`), `light` or `dark`. A host with its own toggle
sets the attribute, or maps the variables to its own, which then switch
with it.

**Steward (Mantine 7 or later).** Steward maps the variables per colour
scheme, so the dashboard follows Steward's admin theme and its toggle
without any attribute. Mantine's own `--mantine-color-dimmed` is too light
for 4.5:1 text, so muted text uses a darker gray step.

```css
zaehlwerk-dashboard {
  --zw-font: var(--mantine-font-family);
  --zw-surface: var(--mantine-color-body);
  --zw-text: var(--mantine-color-text);
  --zw-border: var(--mantine-color-default-border);
  --zw-accent: var(--mantine-primary-color-filled);
  --zw-radius: var(--mantine-radius-md);
}
[data-mantine-color-scheme='light'] zaehlwerk-dashboard {
  --zw-page: var(--mantine-color-gray-0);
  --zw-text-muted: var(--mantine-color-gray-7);
}
[data-mantine-color-scheme='dark'] zaehlwerk-dashboard {
  --zw-page: var(--mantine-color-dark-8);
  --zw-text-muted: var(--mantine-color-dark-1);
}
```

Steward's admins choose its theme, and Steward keeps filled colours at
WCAG AA. Its primary colour still has to reach 3:1 as a chart line, so
the Steward integration checks it and falls back to the default accent if
it does not.

## Wording and languages

The wording is short and plain, and the same everywhere. The dashboard has
six languages: English, German, French, Spanish, Italian and Dutch. Each has
its own catalog in `ts/packages/dashboard/src/i18n.ts`, with the same keys in
the same order; a test fails when a language misses a key, has an extra one,
or a placeholder differs from English. German uses neutral forms
("Personen", not "Nutzer"). The other languages address the reader formally
(vous, usted, Lei, u). The texts are machine-assisted drafts that need a
native speaker's review before release. Messages use ICU plural rules, so
"1 day" and "2 days" are both correct. Numbers and dates are formatted with
`Intl` for the active locale, never by hand.

| Key | English | German |
| --- | --- | --- |
| views | Views | Aufrufe |
| events | Events | Ereignisse |
| visitors | Visitors | Personen |
| visitor_days | Visitor-days | Personentage |
| pages | Pages | Seiten |
| sources | Sources | Herkunft |
| devices | Devices | Geräte |
| unused | Unused | Ungenutzt |
| access_log | Access log | Zugriffsprotokoll |
| compare | Compare with {n, plural, one {the previous day} other {the previous # days}} | Mit {n, plural, one {dem Vortag} other {den # Tagen davor}} vergleichen |
| change | {arrow} {pct} vs {n, plural, one {previous day} other {previous # days}} | {arrow} {pct} gegenüber {n, plural, one {dem Vortag} other {den # Tagen davor}} |
| change_none | – | – |
| below_k | < {k} | < {k} |
| below_k_help | Fewer than {k} people on a day. Hidden so no single person can be picked out. | Weniger als {k} Personen an einem Tag. Ausgeblendet, damit keine Einzelperson erkennbar ist. |
| complementary | hidden | ausgeblendet |
| complementary_help | Hidden so another hidden number cannot be worked out from the total. | Ausgeblendet, damit sich eine andere verborgene Zahl nicht aus der Summe errechnen lässt. |
| partial | {h} of {n} days hidden in this number | {h} von {n} Tagen in dieser Zahl ausgeblendet |
| totals_include_hidden | The total includes hidden rows. | Die Summe enthält ausgeblendete Zeilen. |
| left_out | Groups and days with fewer than {k} people are left out. | Gruppen und Tage mit weniger als {k} Personen werden ausgelassen. |
| empty_hide | No groups with at least {k} people in this period. | Keine Gruppen mit mindestens {k} Personen in diesem Zeitraum. |
| missing_long | none, or fewer than {k} people | keine oder weniger als {k} Personen |
| change_missing | No number for one period: none, or too few people | Für einen Zeitraum fehlt die Zahl: keine oder zu wenige Personen |
| all_hidden | All numbers in this period are hidden: fewer than {k} people on each day. | Alle Zahlen in diesem Zeitraum sind ausgeblendet: weniger als {k} Personen an jedem Tag. |
| utc_days | Days in UTC | Tage in UTC |
| period_today | Today | Heute |
| partial_day | after day end | nach Tagesende |
| today_status | Today so far: counted through {through} UTC. Read at {read} UTC. | Heute bisher: gezählt bis {through} UTC. Gelesen um {read} UTC. |
| refresh | Refresh | Aktualisieren |
| unavailable_now | The numbers could not be read just now. Please try again in a moment. | Die Zahlen konnten gerade nicht gelesen werden. Bitte versuchen Sie es gleich noch einmal. |
| empty_install | No numbers yet. They appear after the first day close, shortly after midnight UTC. | Noch keine Zahlen. Sie erscheinen nach dem ersten Tagesabschluss, kurz nach Mitternacht UTC. |
| empty_period | No views in this period. | Keine Aufrufe in diesem Zeitraum. |
| refused_hour | This profile does not answer questions by hour. | Dieses Profil beantwortet keine Fragen nach Stunden. |
| day_close_ok | Closed {date} | Abgeschlossen {date} |
| day_close_overdue | Day close is overdue. Last run: {time}. | Tagesabschluss überfällig. Zuletzt: {time}. |
| no_access | You do not have access to analytics. | Sie haben keinen Zugriff auf die Auswertung. |
| show_table | Show as table | Als Tabelle zeigen |
| why_hidden | Why are numbers hidden? | Warum sind Zahlen ausgeblendet? |
| unused_help | Known pages with no views at all. Rarely used pages are not listed: they were used, by fewer than {k} people on each day. | Bekannte Seiten ganz ohne Aufrufe. Selten genutzte Seiten fehlen hier: Sie wurden genutzt, nur von weniger als {k} Personen pro Tag. |
| unused_title_hide | Not listed in the last {n} days | Nicht aufgeführt in den letzten {n} Tagen |
| unused_help_hide | Known pages with no row: unused, or used by fewer than {k} people on each day. | Bekannte Seiten ohne Zeile: ungenutzt oder an jedem Tag von weniger als {k} Personen genutzt. |
| outcome_answered | Answered | Beantwortet |
| outcome_refused | Refused | Abgelehnt |
| access_log_help | Shows who asked which question, never the answer. | Zeigt, wer welche Frage gestellt hat, nie die Antwort. |

The explanation dialog is translated as a whole, not assembled from keys:

> **Warum manche Zahlen ausgeblendet sind.** Diese Auswertung nutzt das
> Profil *internal-betrvg*. Sie zeigt nie eine Gruppe von weniger als 5
> Personen an einem Tag, damit keine Einzelperson erkennbar ist. Wird
> eine Zahl ausgeblendet, kann eine zweite mit ausgeblendet werden, damit
> sich die erste nicht aus der Summe errechnen lässt. Gezählt wird pro
> Tag, und Personen werden von einem Tag zum nächsten nicht
> wiedererkannt; „Personentage" zählt deshalb die Personen jedes Tages
> zusammen. Summen enthalten die ausgeblendeten Zahlen. Was dieses Profil
> erfasst: … (aus meta). Was es nie erfasst: Namen, IP-Adressen, die
> vollständigen Adressen von Seiten.

Profile names stay as they are (`internal-betrvg`), with a translated
one-line description next to them. Event names and routes belong to the
host and are never translated.

## Component interface

```html
<zaehlwerk-dashboard
  api="/zw/api/v1"
  locale="de"
  theme="auto"
  heading="Steward analytics"
  sections="overview pages events devices unused access-log"
  period="30d"
  funnel="setup.unlocked setup.sso_configured setup.platform_added process.created"
  sync-url
></zaehlwerk-dashboard>
```

| Attribute | Default | Notes |
| --- | --- | --- |
| `api` | `<basePath>/api/v1` when served by Zählwerk | Where the HTTP API is |
| `locale` | the page's `lang`, else `en` | `de`, `en`, `fr`, `es`, `it` or `nl` (a region tag such as `fr-BE` gives its language) |
| `theme` | `auto` | `auto`, `light` or `dark` |
| `heading` | "Analytics" | Title in the header |
| `no-heading` | off | Draw no title, for a host page that has its own. The component's landmark is named from the host's `aria-labelledby` (the text of the elements it names) or `aria-label`, else the localised default ("Analytics", "Analyse"). The standalone page keeps its `dashboard.title` |
| `sections` | everything the profile, the data and the rights allow | Order and choice of `overview`, `pages`, `events`, `sources`, `devices`, `countries`, `unused`, `access-log`; a section that is not allowed is left out even if listed |
| `period` | `30d` | Initial period: `today`, `7d`, `30d`, `90d`, `month`, `last-month` |
| `funnel` | none | Ordered event names for the funnel view |
| `sync-url` | off when embedded, on when standalone | Keep the view in the URL fragment |

**Period menu.** Presets as rows: Today, Last 7 days, Last 30 days, Last 90
days, This month, Last month. A "Custom range…" row opens a dialog with two
native date inputs, limited to the days the rollups keep. The menu
footer says "Days in UTC".

**Requests and authentication**
- By default the component calls the API with `fetch` and `credentials:
  'same-origin'`. Session cookies therefore work when the dashboard is
  served by the host.
- A host that needs headers (a bearer token, a CSRF header) sets the
  `fetch` property to its own function with the signature of `fetch`.
- The API only reads, so it needs no CSRF token unless the host's
  middleware demands one.

**Events.** It fires `zw-error` (with the error) and `zw-view` (with the
section and filters) as DOM events, so a host can log them or react.

**Storage.** It never stores anything in the browser beyond the URL
fragment.

## Data the dashboard needs

Most of this comes from the API that exists or is planned. Three
additions are needed; the spec decided all three (#29): known names
come from configuration and nothing is stored, module grouping is the
`module` dimension (#44), and meta reports the caller's rights (#7):

1. **Known routes and event names for "Unused."** Rollups only hold what
   happened, so a route nobody visited does not appear in them.
   - The meta endpoint should list the known names. Routes come from the
     server adapter's route table and `collector.routes`. Event names come
     from `props` and a new optional `events` list.
   - The dashboard then asks for the period's names and shows the known
     ones that have no events at all.
   - A zero says nobody used the name, which reveals no one. A name with
     a hidden count is not listed, because it was used.
2. **Module grouping as a question.** The query layer should accept a
   route-prefix dimension. Its depth is set in configuration, and day
   close stores it like any other dimension, so it is checked for k.
   Without it, the dashboard shows routes only.
3. **The caller's rights and the profile's access-log settings in meta.**
   This means `rights` (`view`, `admin`, `audit`), `access_log`, and
   `access_log_exportable`, so the dashboard offers only what the person
   may open.

## Budget

- **Size:** the bundle is under 70 kB gzip, including Lit, the charts,
  all six locales and the styles. Each added language costs about 3 kB
  gzipped; once 70 kB no longer holds, the catalogs move to separately
  loaded files.
- **Requests:** one per card and period, so two for a card with
  comparison. They run in parallel and are cached per question for the
  life of a client. Meta is fetched once per client. The client lives as
  long as the page, except that Today's refresh replaces it, so the next
  read is new (never more often than once a minute).
- **Charts:** the largest is a daily series over 25 months, about 760
  points, times two series. They are drawn as SVG paths, so no canvas is
  needed.
- **Speed:** the first meaningful render takes under 1 s on a mid-range
  phone with a warm API.

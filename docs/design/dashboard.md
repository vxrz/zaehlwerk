# Dashboard design

The design that `<zaehlwerk-dashboard>` (Z08, #8) is built to. It covers
screens, states, accessibility, layout, theming, wording and the chart
approach. It answers the spec's section "Consumers" and issue #36; the
chart decision is [decision 0006](../decisions/0006-dashboard-charts.md).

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
10. [Wording, German and English](#wording-german-and-english)
11. [Component interface](#component-interface)
12. [Data the dashboard needs](#data-the-dashboard-needs)
13. [Budget](#budget)

## Principles

- **Honest numbers.** Every number on screen comes from the query layer.
  A hidden number is never shown as zero, never interpolated, and always
  says why it is hidden.
- **The profile is visible.** The active profile and k are always on
  screen, and one click explains them in plain language, also for a works
  council.
- **Offer only what can be answered.** Controls are built from the meta
  endpoint: a dimension or granularity the profile forbids is not offered,
  so a refusal is rare and always explained.
- **Neutral change.** Zählwerk cannot know whether more is better, so
  changes against the previous period are shown with an arrow, a sign and
  words, never in good or bad colours.
- **Quiet chrome, the data is loud.** Thin marks, hairline grids, the
  host's font and colours.
- **Fits the host.** Themed through CSS variables, it looks like a page of
  the host application, not an embedded third-party tool.

## Who uses it

| Person | Wants to | Rights |
| --- | --- | --- |
| Maintainer or product owner | See which parts are used, how set-up goes, what is never used | `view` |
| Administrator | The same, plus check that day close runs and see the access log | `view`, `admin` |
| Works council, data protection officer | Check what can be seen and who asked what | `audit` |

Steward's four acceptance questions map to screens: modules (Pages,
grouped by module prefix), how runs start (Events, broken down by the
`trigger` prop), set-up progress (Events, the getting-started names),
never used (Unused).

## Structure

```mermaid
flowchart TD
    H["Header: title · profile badge · day-close status"] --> F["Filter row: period · compare · filters"]
    F --> N["Section tabs"]
    N --> O[Overview]
    N --> P["Pages (routes)"]
    N --> E[Events]
    N --> S["Sources (referrers)*"]
    N --> D["Devices (and countries*)"]
    N --> U[Unused]
    N --> A["Access log**"]
    P --> PD["Route detail: trend, devices"]
    E --> ED["Event detail: trend, prop breakdown"]
```

\* Only where the profile allows the dimension. \*\* Only with `audit`
or `admin` rights.

- **One filter row scopes everything below it.** Period, comparison and
  filters apply to every tile, chart and table of every section, so the
  numbers always agree.
- **Detail is a filter.** Opening a route or an event adds the filter
  `route = …` or `name = …` and shows its detail view. Back (browser or
  `Esc`) removes it. The spec allows one value per filtered dimension, so
  a filter chip holds one value.
- **State is addressable.** Section, period, comparison and filters are
  kept in the URL fragment when the dashboard is served standalone, so a
  view can be bookmarked and shared. Embedded, it keeps them in memory
  unless the host sets `sync-url`.

## Screens

The wireframes are at about 1200 px wide unless they say otherwise. `▮`
is a bar, `· ·` a comparison line, `░` the hatch of hidden values.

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
│ ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────┐        │
│ │ Views        │ │ Events       │ │ Visitor-days │ │ Active pages │        │
│ │ 4 210        │ │ 1 893        │ │ 612          │ │ 37           │        │
│ │ ↑ 12 % vs    │ │ ↓ 3 % vs     │ │ ↑ 5 % vs     │ │ ± 0 vs       │        │
│ │ prev. 30 days│ │ prev. 30 days│ │ prev. 30 days│ │ prev. 30 days│        │
│ │ ╱╲_╱‾╲_╱‾    │ │ _╱‾╲__╱‾╲    │ │ ╱‾╲_╱‾╲_╱    │ │              │        │
│ └──────────────┘ └──────────────┘ └──────────────┘ └──────────────┘        │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ Views per day                       ( Views | Events | Visitors )      │ │
│ │ 300 ┤          ╱╲            ╱╲                                         │ │
│ │     ┤ · · · ╱╲╱· ╲· · ╱╲ · ·╱· ╲· · · ·      ── This period            │ │
│ │ 150 ┤ ╱╲  ╱      ╲  ╱  ╲  ╱    ╲   ╱╲        · · Previous period        │ │
│ │     ┤╱  ╲╱        ╲╱    ╲╱      ╲_╱  ░╲                                 │ │
│ │   0 ┼───────────────────────────────────── 1 day hidden (< 5) ░         │ │
│ │      3 Nov            17 Nov            1 Dec      [ Show as table ]   │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
│ ┌───────────────────────────────────┐ ┌──────────────────────────────────┐ │
│ │ Top pages               All pages→│ │ Top events             All events→│ │
│ │ /processes          ▮▮▮▮▮▮▮▮ 1 204│ │ process.run_started  ▮▮▮▮▮▮▮ 702 │ │
│ │ /processes/:id      ▮▮▮▮▮▮    911 │ │ settings.saved       ▮▮▮     233 │ │
│ │ /monitors           ▮▮▮▮      602 │ │ platform.added       ▮▮      118 │ │
│ │ /settings/sso       ░        < 5 ⓘ│ │ sso.configured       ░      < 5 ⓘ│ │
│ └───────────────────────────────────┘ └──────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────┘
```

- **KPI row:** views, events, visitors (one-day period) or visitor-days
  (longer periods), active pages.
  - Each tile shows its value, the change with an arrow, a sign and the
    words "vs previous 30 days", and a sparkline without axes.
  - A tile whose total is hidden shows `< 5` and the explanation link
    instead of a value and sparkline.
- **Trend chart:** one metric at a time, chosen with a segmented control.
  There is never a second y-axis.
  - The current period is a line in the accent colour with a 10 % area wash.
  - The previous period is a gray line, aligned day by day.
- **Top pages and top events:** ranked bar tables, five rows each, linking
  to their sections.

### Pages

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ … header and filter row as above …                                         │
│  Overview  [Pages]  Events  Devices  Unused  Access log                    │
│ Group by: ( Route | Module )            Search routes [            ]       │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ Route ▾                  Views         Visitor-days   Change           │ │
│ │ /processes               ▮▮▮▮▮▮▮▮ 1 204   402         ↑ 18 %           │ │
│ │ /processes/:id           ▮▮▮▮▮▮   911     355         ↑ 4 %            │ │
│ │ /monitors                ▮▮▮▮     602     ◐ 190       ↓ 9 %            │ │
│ │ /settings/sso            ░       < 5 ⓘ   < 5          –                │ │
│ │ /audit                   ░   hidden ⓘ   hidden        –                │ │
│ │ 32 more routes                                       [ Show all ]      │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
│ ◐ partial: 2 of 30 days hidden in this number.  ⓘ why numbers are hidden    │
└────────────────────────────────────────────────────────────────────────────┘
```

- **Group by module** joins routes by their first segment (`/processes`,
  `/processes/:id` become `/processes/*`). It is a separate question with
  its own k check, not a sum of the visible rows.
- **Rows** are sortable by every column; `aria-sort` marks the sorted one.
  Hidden rows sort last whatever the direction, because their values are
  unknown.
- **A row opens the route detail:**
  - a trend for that route (with a filter chip `Route: /monitors ✕`);
  - devices for that route;
  - its events, where the profile allows the combination.

### Events

The Events section has the same layout as Pages, with the event name instead of the route.

- **Event detail** adds a breakdown by each allow-listed prop of that event,
  for example `process.run_started` by `trigger` (manual, schedule,
  webhook, MCP), as a ranked bar table.
- **Funnel:** a host can name an ordered list of events in the `funnel`
  attribute, for example Steward's getting-started steps. The detail then
  shows the events in that order as ordinal bars, one hue that gets
  darker with each step.
  - The view is labelled "events per step", not conversion, because
    people are not linked across days.

### Sources and devices

- **Sources:** ranked bar table of referrer hosts, with "Direct or
  unknown" as its own row. The section is hidden under `internal-betrvg`.
- **Devices:** desktop, mobile and tablet, as one tall segmented bar with
  its legend, plus a table with views, visitor-days and change. These are
  the three categorical colours (see Theming).
- **Countries:** a ranked bar table, shown only where the profile allows
  country and the host enabled it. There is no map: a map draws attention
  to area, not count.

### Unused

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Unused in the last 90 days                         ( Pages | Events )      │
│ Known routes with no views at all. Rarely used routes (< 5) are not       │
│ listed here: they were used, by fewer than 5 people.                       │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │ /settings/legacy-import          known since 2 Sep 2026                │ │
│ │ /reports/:id/export              known since 2 Sep 2026                │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────┘
```

This answers Steward's question "which features are never used". It
needs a list of the known routes and event names, which the query layer
does not have yet. See [Data the dashboard needs](#data-the-dashboard-needs).
The period is fixed to the last 90 days by default and follows the
filter row otherwise.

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

- **Question column:** each question is written out in plain words from its
  shape. The raw JSON is in a disclosure on the row.
- **Outcome:** shown with an icon and a word, never colour alone.
- **Export:** CSV of the filtered log, for the works council's review.

## States

| State | When | What the person sees |
| --- | --- | --- |
| Loading, first time | No data yet in this view | Cards keep their final size with a quiet "Loading…" line; `aria-busy` on the region. No skeleton shimmer |
| Loading, refetch | Period or filter changed | The previous render stays at 60 % opacity until the new one is ready, so the layout does not jump |
| Empty, new install | No closed day yet | "No numbers yet. Zählwerk counts whole days: the first numbers appear after the first day close, shortly after midnight UTC." The time of the next day close |
| Empty, period | Closed days exist, none in the period | "No views in this period." Plus a button to the last period with data |
| Today | The period includes the current day | The current day is not in the chart. A footnote says "Today appears after day close" |
| Suppressed, `below_k` | Fewer than k people | `< 5` in secondary ink, the hatch in the chart, and an ⓘ that explains |
| Suppressed, `complementary` | Hidden so another hidden value cannot be worked out | "hidden" in secondary ink, the hatch, and an ⓘ that explains |
| Partial | Some days of a multi-day cell were hidden | The value, a ◐ mark, and the text "2 of 30 days hidden in this number" |
| Refused | `not_allowed_by_profile` or `invalid_question`, for example from an old link | An inline message in the card: "This profile does not answer questions by hour." A button resets to the nearest allowed question |
| Day close overdue | Meta reports `day_close_overdue` | A warning banner under the header with icon and text: "Day close is overdue. Last run: 1 Dec, 00:14 UTC." For `admin`, a link to the jobs docs. The status chip in the header changes to "⚠ Day close overdue" |
| No rights | The API answers 401 or 403 | "You do not have access to analytics." Nothing else is rendered |
| Error | Network or server error | "Could not load the numbers." A retry button; the rest of the dashboard stays usable |

The explanation behind every ⓘ and behind the profile badge is one
panel, opened as a dialog:

> **Why some numbers are hidden.** This dashboard uses the profile
> *internal-betrvg*. It never shows a group of fewer than 5 people, so no
> one can be singled out. When one number is hidden, a second one may be
> hidden too, so the first cannot be worked out from the total. Numbers
> are counted per day and people are not recognised from one day to the
> next, so "visitor-days" adds up each day's people. What this profile
> collects: … (from meta). What it never collects: names, IP addresses,
> raw addresses of pages.

## Charts and tables

Four forms cover every screen, following "the data's job picks the form":

| Job | Form | Used for |
| --- | --- | --- |
| A headline number and its change | Stat tile with sparkline | KPI row |
| Change over time | Line, area wash for a single series | Trend chart, route and event detail |
| Compare magnitudes, ranked | Bar table: a real `<table>` with a bar inside the value cell | Pages, events, sources, countries, props, top lists |
| One whole in up to three parts | Tall segmented bar plus table | Devices |

**Marks.**
- Lines are 2 px with round joins; the comparison line is 2 px gray.
- End points and focused points are 8 px dots with a 2 px ring in the
  surface colour.
- Bars are at most 16 px thick, with a 4 px rounded end, square at the
  baseline, and a 2 px surface gap between bars.
- Gridlines are 1 px hairlines, never dashed.
- Axis text is in secondary ink with tabular figures.
- Value text is never drawn in a series colour.

**Hidden values in charts.**
- **Lines:** a day that is hidden is a gap in the line, never zero and never
  bridged. A hatched band (45° lines in secondary ink at 30 %) covers the
  gap's day.
- **Bar tables:** a hidden row has no bar; a short hatched stub and
  `< 5` or "hidden" stand in its place.
- **Below the chart:** a line under each chart counts what is hidden ("1 day
  hidden (< 5)"), so the gap is never the only signal.

**Comparison.** The previous period is drawn in gray on the same axis,
shifted so its first day lies on the current first day. The tooltip
names both dates. Change is computed only when both values are visible;
otherwise it reads "–".

**Interaction.**
- **Line charts:** a crosshair snaps to the nearest day, and one tooltip lists
  the date, this period's value and the previous period's value.
- **Bar tables:** the row is the target; a hover wash marks it.
- Tooltips only repeat values that are also in the table view; they never
  hold information of their own.

## Accessibility

Target: WCAG 2.2 AA, checked with axe in the component tests and by hand
with a screen reader (NVDA with Firefox, VoiceOver with Safari) before
release.

**Structure and keyboard**
- One `h2` for the dashboard title and `h3` per card; the section tabs are
  a `tablist` with arrow-key movement, `Home` and `End`, and one tab stop.
- Focus order follows reading order: header, filter row, tabs, cards from
  left to right and top to bottom.
- Every control is a native element or follows the ARIA pattern for its
  role: menu button for the period, dialog for the explanation and custom
  range, combobox for filter values.
- Focus is always visible: a 2 px ring with 2 px offset in the accent
  colour, at least 3:1 against the surface. It is never hidden under a
  sticky element (2.4.11).
- `Esc` closes dialogs and menus and returns focus to the opener; in a
  detail view it goes back.

**Charts**
- Each chart is an `svg` with `role="img"` and an `aria-label` that states
  the summary: "Views per day, 3 Nov to 2 Dec: 4,210 in total, highest 312
  on 14 Nov, 1 day hidden."
- "Show as table" switches the chart to a data table with the same
  numbers, including hidden cells as `< 5` and "hidden". Screen readers can
  reach the table without switching: it is in the DOM as visually hidden
  content.
- **Keyboard on a focused line chart:**
  - `←` and `→` move the crosshair one day; `Home` and `End` jump to the
    first and last day.
  - The tooltip text is announced through a polite live region.

**Colour and contrast**
- Text has at least 4.5:1, chart lines, bars and focus rings 3:1 against
  the surface (1.4.3, 1.4.11). The default colours below meet this in
  both modes.
- Never colour alone:
  - change has an arrow and a sign;
  - outcomes and warnings have an icon and a word;
  - series have a legend, and up to three series also have direct labels;
  - hidden values have text as well as the hatch.
- `forced-colors: active`: marks use system colours (`CanvasText`,
  `Highlight`), and the hatch is kept.

**Other**
- Targets are at least 24 × 24 px (2.5.8); on touch, 44 px rows.
- `prefers-reduced-motion`: no transitions at all. Otherwise only opacity
  fades of at most 150 ms.
- Reflow at 320 px width and 400 % zoom without horizontal scrolling,
  except inside wide tables, which scroll on their own (1.4.10).
- Number and date formats come from `Intl` for the locale; the component
  sets `lang` on its root.

## Responsive layout

The component is often embedded in a host's layout, so it responds to its
own width with container queries, not to the viewport.

| Width of the component | Layout |
| --- | --- |
| ≥ 960 px | KPI row in four columns; cards side by side in two columns |
| 600–959 px | KPI row in two columns; cards in one column |
| < 600 px | One column. The filter row collapses to two buttons, "Last 30 days ▾" and "Filters (1)", which open a sheet. The tabs scroll sideways. Bar tables keep the name and the main value; other columns move into an expandable row |

Phone (about 375 px):

```text
┌───────────────────────────────┐
│ Steward analytics             │
│ [internal-betrvg · k 5 ⓘ]     │
│ ✓ Closed 3 Dec                │
│ [ Last 30 days ▾ ][ Filters ] │
│ Overview Pages Events Devic…→ │
│ ┌───────────┐ ┌───────────┐   │
│ │ Views     │ │ Events    │   │
│ │ 4 210     │ │ 1 893     │   │
│ │ ↑ 12 %    │ │ ↓ 3 %     │   │
│ └───────────┘ └───────────┘   │
│ ┌───────────┐ ┌───────────┐   │
│ │ Visitor-d.│ │ Pages     │   │
│ │ 612       │ │ 37        │   │
│ └───────────┘ └───────────┘   │
│ Views per day                 │
│ ╱╲_╱‾╲_╱‾╲__╱‾╲_░_╱           │
│ 3 Nov          2 Dec          │
│ Top pages                     │
│ /processes        ▮▮▮▮ 1 204 ›│
│ /processes/:id    ▮▮▮   911  ›│
└───────────────────────────────┘
```

## Theming, light and dark

The component draws everything from CSS custom properties, which reach
inside its shadow root. Each has a default; a host overrides the ones it
needs. Parts are also exposed with `::part()` for finer styling.

| Variable | Light default | Dark default | Use |
| --- | --- | --- | --- |
| `--zw-font` | `system-ui, sans-serif` | same | All text |
| `--zw-surface` | `#ffffff` | `#242424` | Cards, charts |
| `--zw-page` | `#f8f9fa` | `#1a1a1a` | Behind the cards |
| `--zw-text` | `#191919` | `#efefef` | Primary text and values |
| `--zw-text-muted` | `#666666` | `#a3a3a3` | Labels, axes, hidden values |
| `--zw-border` | `#e7e7e7` | `#383838` | Card borders, gridlines |
| `--zw-accent` | `#257de0` | `#338ced` | Current period, bars, focus ring |
| `--zw-compare` | `#8a8a8a` | `#7a7a7a` | Previous period |
| `--zw-series-1..3` | `#257de0`, `#f47230`, `#00b894` | `#338ced`, `#e76624`, `#00a888` | Devices |
| `--zw-warning` | `#fbb315` | `#fbb315` | Overdue banner icon (always with text) |
| `--zw-radius` | `8px` | same | Cards and controls |

The defaults were checked with the data-viz palette validator. The three
device colours pass every categorical check in both modes (worst CVD
ΔE 12.6 light and 12.8 dark, all pairs). In light mode, orange and aqua are below 3:1 on
white. The devices view therefore always has visible labels and a table.
The accent reaches 4.1:1 on white and 4.5:1 on `#242424`. The comparison
gray reaches 3.5:1 and 3.6:1. A host that overrides series colours should
check them again with the same validator.

**Light or dark.** The `theme` attribute is `auto` (follows
`prefers-color-scheme`), `light` or `dark`. A host with its own toggle
sets the attribute, or maps the variables to its own, which then switch
with it.

**Steward (Mantine).** Steward maps the variables to Mantine's, so the
dashboard follows Steward's admin theme and its colour-scheme toggle
without any attribute:

```css
zaehlwerk-dashboard {
  --zw-font: var(--mantine-font-family);
  --zw-surface: var(--mantine-color-body);
  --zw-page: var(--mantine-color-default);
  --zw-text: var(--mantine-color-text);
  --zw-text-muted: var(--mantine-color-dimmed);
  --zw-border: var(--mantine-color-default-border);
  --zw-accent: var(--mantine-primary-color-filled);
  --zw-radius: var(--mantine-radius-md);
}
```

Steward's own theme is chosen by its admins and already keeps filled
colours at WCAG AA. Its primary colour still has to reach 3:1 as a chart
line, so the Steward integration checks that and falls back to the
default accent if it does not.

## Wording, German and English

Short, plain and the same everywhere. German uses neutral forms
("Personen", not "Nutzer").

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
| compare | Compare with previous {n} days | Mit den {n} Tagen davor vergleichen |
| change | ↑ 12 % vs previous {n} days | ↑ 12 % ggü. den {n} Tagen davor |
| below_k | < {k} | < {k} |
| below_k_help | Fewer than {k} people. Hidden so no one can be singled out. | Weniger als {k} Personen. Ausgeblendet, damit niemand herausgelesen werden kann. |
| complementary | hidden | ausgeblendet |
| complementary_help | Hidden so another hidden number cannot be worked out from the total. | Ausgeblendet, damit sich eine andere verborgene Zahl nicht aus der Summe errechnen lässt. |
| partial | {h} of {n} days hidden in this number | {h} von {n} Tagen in dieser Zahl ausgeblendet |
| utc_days | Days in UTC | Tage in UTC |
| today_later | Today appears after day close. | Heute erscheint nach dem Tagesabschluss. |
| empty_install | No numbers yet. They appear after the first day close, shortly after midnight UTC. | Noch keine Zahlen. Sie erscheinen nach dem ersten Tagesabschluss, kurz nach Mitternacht UTC. |
| refused_hour | This profile does not answer questions by hour. | Dieses Profil beantwortet keine Fragen nach Stunden. |
| day_close_ok | Closed {date} | Abgeschlossen {date} |
| day_close_overdue | Day close is overdue. Last run: {time}. | Tagesabschluss überfällig. Zuletzt: {time}. |
| no_access | You do not have access to analytics. | Sie haben keinen Zugriff auf die Auswertung. |
| show_table | Show as table | Als Tabelle zeigen |
| why_hidden | Why are numbers hidden? | Warum sind Zahlen ausgeblendet? |

Profile names stay as they are (`internal-betrvg`), with a translated
one-line description next to them. Event names and routes are the host's
and are never translated.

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
  module-depth="1"
  sync-url
></zaehlwerk-dashboard>
```

| Attribute | Default | Notes |
| --- | --- | --- |
| `api` | `<basePath>/api/v1` when served by Zählwerk | Where the HTTP API is |
| `locale` | `lang` of the page, else `en` | `de` or `en` |
| `theme` | `auto` | `auto`, `light`, `dark` |
| `heading` | "Analytics" | Title in the header |
| `sections` | all the profile and rights allow | Order and choice of tabs |
| `period` | `30d` | Initial period: `7d`, `30d`, `90d`, `month`, `last-month` |
| `funnel` | none | Ordered event names for the funnel view |
| `module-depth` | `1` | Route segments that make a module |
| `sync-url` | off when embedded, on when standalone | Keep the view in the URL fragment |

It fires `zw-error` (with the error) and `zw-view` (section and filters)
as DOM events, so a host can log or react. It never stores anything in
the browser beyond the URL fragment.

## Data the dashboard needs

Most of it the API already gives, or the spec plans. Two additions are
needed:

1. **Known routes and event names for "Unused".** Rollups only hold what
   happened, so a route nobody visited does not exist in them.
   - The meta endpoint should list the known names. Routes come from the
     server adapter's route table and `collector.routes`; event names
     come from `props` and a new optional `events` list.
   - The dashboard then asks for the period's names and shows the known
     ones that are missing.
   - A zero says nobody used it, which reveals no one. A suppressed name
     is not missing; it was used.
2. **Module grouping as a question**, not as a sum of visible rows: the
   query layer should accept a route prefix grouping (`route_prefix` with
   a depth), checked for k like any other dimension. Without it the
   dashboard can only group the visible rows, which would leave out
   hidden ones and mislead.

Both are recorded as open questions in the spec, for #7 and #29.

## Budget

- **Size:** the bundle is under 60 kB gzip, including Lit, the charts, both
  locales and the styles.
- **Requests:** at most one request per card, sent in parallel, and
  cached per question for the lifetime of the page. Meta is fetched once.
- **Charts:** the largest chart is a daily series over 25 months, about 760
  points times two series. It is drawn as SVG paths, with no canvas
  needed.
- **Load time:** first meaningful render under 1 s on a mid-range phone
  with a warm API.

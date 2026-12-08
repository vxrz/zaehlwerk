# Zählwerk – Specification v0

Status: draft v0 · 2026-12-02 · Arvid

## Purpose and scope

Zählwerk adds usage analytics to an existing application as a library: events are stored in the application's own SQLite or PostgreSQL database and shown to its administrators in a built-in dashboard. Privacy is a configuration profile enforced in the query layer, so one setting decides what can be collected and what can be seen. TypeScript comes first, with Steward as the acceptance case; Python, Go and Rust follow from the same spec.

**Goals**

- Drop-in: one `createZaehlwerk()` call, a thin adapter for the host's framework, a `track()` call and a mounted dashboard; no separate service.
- Independent: no required runtime dependencies. The host passes its own database driver, jobs run in-process, and Laufzettel is an optional integration (decision 0004).
- Works with any Node framework and with separate frontend and backend apps, through one framework-agnostic core and thin adapters (decision 0005).
- Configurable within the profile: sensible defaults, every setting typed and validated at startup, and no setting can weaken the active profile.
- Server-side first: most products need no browser script; apps whose pages render in the browser use a cookieless beacon of under 1 kB.
- A dashboard that is accessible (WCAG 2.2 AA), keyboard-usable, responsive, themeable and explains every hidden number.
- Privacy by profile, including a profile designed to meet works-council requirements in Germany.
- The same numbers from every SDK, proven by a shared conformance suite.
- Apache-2.0.

**Not in v0**

- Per-person analytics, session replay, heatmaps, fingerprinting.
- Marketing attribution beyond the referrer host and UTM source.
- A hosted platform; platform mode and a Plausible or Umami adapter come later.
- A/B testing (planned through OpenFeature after v0).

## Event model

An event is a named, timestamped fact about how the product was used, recorded on the server; raw URLs, IP addresses and user agents are read once at ingestion and never stored.

**Event kinds**

- `view`: a page or screen was served or shown. Recorded by a server adapter with the **route template** (`/processes/:id`, never `/processes/4711`) when a request answers a page, or by the optional browser beacon on a client-side route change, which sends the route template and never the raw path; the collector accepts only routes that pass its validation (see "Collector" under SDK integration). Templates use `:name` parameters whatever the framework's own syntax is. A request that matched no route is not recorded.
- `event`: a named product action, recorded with `track(name, props)`, for example `process.run_started` with `{ trigger: 'schedule' }`.
- `exposure` (after v0): a variant shown in an experiment.

| Field | Type | Notes |
| --- | --- | --- |
| `ts` | integer ms | Truncated to the profile's time resolution before it is stored |
| `app` | text | Application or site id, for hosts with several |
| `kind`, `name` | text | `view` uses the route template as its name |
| `props` | JSON | Only allow-listed keys with low-cardinality values; anything else is dropped at ingestion |
| `visitor` | text | Daily-salted hash, or absent, depending on the profile |
| `referrer_host` | text | Host only, no path; only where the profile allows it |
| `country` | text | ISO code from a local database lookup; off by default |
| `device` | text | `desktop`, `mobile` or `tablet`; no browser versions |

**Visitor hash.** `visitor = sha256(daily_salt ‖ app ‖ identity)`, truncated to 16 bytes. The identity is the IP address and user agent, or the host's user id where the profile allows it. Byte layout, so every SDK computes the same value: the 32 salt bytes, then UTF-8 `app`, a zero byte, and the identity as UTF-8 `u:<user id>` or `a:<ip>` + zero byte + `<user agent>`; the first 16 bytes of the digest are stored as 32 lowercase hex characters. The salt is random, lives only for the current UTC day and is deleted at day close, so the same person cannot be linked across days, not even by the operator.

**Events with no person behind them.** A host may declare event names that no person causes, such as a scheduled run or an incoming webhook, in `eventsWithoutPerson`, where the profile allows it (`events_without_person.allowed`). `track()` records such an event without a visitor and without reading the request at all: no IP address, user agent or `identify`, so also no country; its props are allow-listed as for any event. A row made only of these events counts no person, so the query layer shows it without the minimum of k (see "Day-cells"), and the compliance description lists the names.

## Privacy profiles and legal framing

A host picks one profile per app; the profile fixes what is collected, how long raw data lives and what the query layer will answer. `internal-betrvg` is built so that a works agreement can state that per-person evaluation is technically impossible.

| Setting | `public-site` | `product` | `internal-betrvg` |
| --- | --- | --- | --- |
| For | Public websites | Customer-facing apps | Tools used by employees |
| Cookies, local storage | None | None | None |
| Visitor identity | Daily hash of IP and user agent | Daily hash of user id, or of IP and user agent | Daily hash of user id, or of IP and user agent, deleted at day close; only the day's distinct count is kept |
| Referrer host, UTM source | Yes | Yes | No |
| Country | Optional | Optional | No |
| Time resolution | Hour | Hour | Day |
| Raw events kept | 30 days | 30 days | Until day close, then aggregates only |
| Smallest group shown (k) | 1 | 5 | 5, never lower |
| Per-person views | Never | Never | Never |
| Access log | Optional | On | On, exportable |
| Rows below k | Shown without numbers | Shown without numbers | Left out entirely |
| Same-day funnels | From k = 5 | From k = 5 | No; a custom profile may allow them, from k = 5 |
| Entry pages, single-page visitors | From k = 5 | From k = 5 | No; a custom profile with hour resolution may allow them, from k = 5 |

**Technical guarantees.** Some protection comes from how Zählwerk is built, not from a profile, and holds under every profile, built-in or custom: nothing is stored on the device; the identity, IP address, user agent, raw URL and query string are never stored; the visitor hash uses a daily salt that day close deletes; no view shows one person; every request for data passes `authorize`; k is at least 1.

**Custom profiles** (decision 0009). The three profiles above are examples for a quick start; a host may define its own. `profile` is then an object `{ id, for, extends?, ...fields }` with the fields of `spec/profiles.yaml`:

- `id`: lowercase letters, digits and `-`, at most 32, not a built-in id; it appears in meta, answers and the compliance documents. `for`: who the profile is meant for, in the operator's words: one line without control characters, at most 120 characters, because the annex quotes it.
- `extends`: a built-in profile that fills in every field not given; nested fields merge key by key, lists replace. Without `extends` every field is required. Unknown fields, and keys such as `__proto__`, are refused.
- A custom profile may set any field in either direction. `device_storage` is always `none` and `per_person_views` always `false` (technical guarantees); another value is refused.
- Every profile, built-in or custom, must agree with itself: `k.default` ≥ `k.min` ≥ 1; `visitor.identity` is not empty and has no repeats; daily rollups are on; hourly rollups need `time_resolution: hour` and raw events kept for days, not only until `day_close` (day close would delete raw events the hourly rollup may not have read); an enabled rollup keeps at least one month, and raw events at least one day or until `day_close`; `country.default` needs `country.allowed`; a required or exportable access log is enabled; `funnels.min_k` and `entry_pages.min_k` are at least 2, because at k = 1 a funnel step or an entry page can be one person's actions on one day. A violation stops startup with `invalid_config`, naming the field (`profile.k.default`).
- Settings may not weaken a custom profile either; it sets the floor in one place.
- `spec/profile.schema.json` describes one profile; both `spec/profiles.yaml` and a custom profile follow it.

**Legal framing** (design intent, not legal advice; each installation should have its data protection officer review it once)

- **Custom profiles.** The framing below describes the built-in profiles. For a custom profile the assessment is the operator's; the generated documents state its rules as configured.
- **TDDDG § 25.** Storing or reading information on a user's device needs consent unless it is strictly necessary. No profile stores anything on the device. The optional beacon sends only the route template and the referrer, which every request carries anyway; whether reading even that counts as access is debated, so server-side tracking is the default.
- **GDPR.** IP addresses and user agents are personal data. They are processed only in memory at ingestion, to compute the daily hash and the country, and never stored. The intended basis is legitimate interest (Art. 6(1)(f)), with the retention limits above.
- **BetrVG § 87(1) No. 6.** A system that could monitor employees' behaviour or performance needs the works council's co-determination. `internal-betrvg` stores no user id, shows nothing below five users, and answers per day only, so working hours or individual habits cannot be read from it.
- **Generated documents.** For each installation Zählwerk can produce an entry for the record of processing activities, a description of the technical and organisational measures, and a draft annex for a works agreement, all from the active profile. All three are built on the compliance description below; the annex comes first.

### Compliance description

`describeConfiguration(config)` returns what one configuration records, keeps, shows and refuses, as plain data. It is the single source for the generated documents, so a host never restates Zählwerk's behaviour in its own words.

- **Derived, never restated.** It validates `config` exactly as `createZaehlwerk` does (a configuration that would be refused is refused here too) and reads only the profile data and the resolved configuration: every default applied and every override the profile allows. A change to `spec/profiles.yaml` or to a default changes the description. `database` may be left out; nothing is opened, and no callback is called.
- **Deterministic.** The same configuration gives byte-identical JSON, whatever the key order of the input. Lists without meaningful order (event names, property keys, routes) are sorted. Host functions appear only as `host_rule` or `host_callback`, never as their source.
- **Contents** (field names as in the description; values follow `spec/profiles.yaml` where the field exists there):
  - `profile`: `id`, `for`, for a custom profile `custom: true` and `extends` (when given), and that a setting which would weaken it is refused at start-up. The annex names a custom profile with its `for` text as given and says that the operator defined it.
  - `page_views`: always the route template, never the path or query string; server views (`views`: `html`, `all`, `none` or `host_rule`), excluded routes, bots excluded, and the collector (`enabled`; `routes`: the list, `host_rule`, or `any` when it is on without one; `routes_required`; `origins`).
  - `fields`: what one stored event holds: time at the profile's resolution, kind and name, allow-listed props, the visitor hash, referrer host, country and device class, each `true` or `false` for this configuration. UTM source is `false` until an SDK records it, whatever the profile allows.
  - `visitor`: the identity sources in effect (`user_id` only with `identify`), the daily-salted hash, `hash_kept`, that the salt is deleted at day close, and that nothing is stored on the device.
  - `events`: the declared names (`events` and the keys of `props`) and, per event, the allowed property keys. Other event names are recorded without properties (`other_names`), and keys not allowed are dropped at ingestion (`other_props`). `without_person`: the names in `eventsWithoutPerson` (also listed among the declared names), recorded without a visitor and counted without the minimum of k; the key is present only when the list is not empty.
  - `retention`: raw events (days or `day_close`), each rollup's months or `false`, the access log (`host`: Zählwerk never deletes it), and how jobs run (`auto`, `manual`, `host_driver`).
  - `answers`: time resolution, `k` (`value`, `default`, `min`), `rows_below_k` (`shown_without_numbers` or `left_out`), `per_person_views` (always `false`), `max_period_days`, and that visitors across days are visitor-days.
  - `access`: that every request for data (the API's `meta`, `stats` and `access-log` endpoints) goes through the host's `authorize`, while the dashboard page and bundle hold no data and are served without it, and a question the host asks itself with `ask()` is its own responsibility; that the access log's `actor` is the id the host passes, else what `identify` returns, else `anonymous`; the access log (`enabled`, `required`, `exportable`), which records each question `authorize` let through, answered or refused by the query layer, but not a request `authorize` refused, nor `meta`; and the fields of one entry (`at`, `app`, `actor`, `action`, `question`, `outcome`; the question as asked, never the answer). `onAccess` receives every entry also when the access log is off.
  - `never_recorded`: full URLs, query strings, IP addresses, user agents, the user ids of visitors (used only for the daily hash), cookies and device storage; plus referrer host, UTM source and country where this configuration does not record them. The access log's `actor` is not a visitor and is listed under `access`.
  - `goals` and `funnels`: present only when the host configures them, so other descriptions and their fingerprints do not change. `goals` maps each goal id to its definition (`{ event, prop? }` or `{ route }`). `funnels` is `{ steps, linked, time_order, min_k }`: `steps` maps each funnel id to its goal ids in order, `linked` is always `same_utc_day` (steps are linked by the daily hash only within one UTC day, never across days), `time_order` is always `not_checked`, and `min_k` is the profile's `funnels.min_k`. `refused_by` is present only when a custom profile allows funnels that the built-in profile it extends refuses, and names that profile (`internal-betrvg`).
  - `entry_pages`: present only when the host sets `entryPages`, so other descriptions and their fingerprints do not change. It is `{ entry, single_page, linked, min_k }`: `entry` is always `route_of_first_time_bucket` (the route of a visitor's views in their first time bucket of the day, unknown when that bucket holds several routes), `single_page` is always `exactly_one_view`, `linked` is always `same_utc_day`, and `min_k` is the profile's `entry_pages.min_k`. `refused_by` is present only when a custom profile allows entry pages that the built-in profile it extends refuses, and names that profile (`internal-betrvg`).
  - `clock`: present only when the host sets `now`, with the value `host`: times come from the application's clock, which is meant for demo and test instances. Without `now` the key is absent.
  - `software` (`name`, `version`) and `fingerprint`: `sha256:` and the hex digest of the canonical JSON (keys sorted, no white space) of the description without `software` and `fingerprint`. Two configurations with the same fingerprint have the same description, whatever version they run; a document can name the fingerprint it was made for. Settings the description does not cover (such as `tablePrefix`, `trustProxy` or the collector's limits) do not change it.
- **Conformance.** `spec/compliance/` holds configurations with their expected descriptions; every SDK produces them byte for byte, except `software`.
- **Annex.** `renderCompliance(description, { locale })` renders a description as Markdown, in English or German (formal register), with fixed headings: purpose and limits (the purpose a placeholder for the operator), data recorded, data never recorded, retention and deletion (including that a day's salt, and under `day_close` its raw events, stay until day close has run, and what `jobs: 'manual'` requires), evaluation and k-anonymity (including, when `events.without_person` is present, that those events are counted exactly, also below k, and, when `goals` or `funnels` are present, the goals and funnels with their definitions, that steps are linked within one UTC day only and their order within the day is not checked, the gap rule, and the known limit that combining three or more shown numbers can reveal a group smaller than k; and, when `funnels.refused_by` is present, that the built-in profile does not allow funnels, the custom profile does, and that linking a person's steps within a day by the daily hash is a matter for the works agreement; when `entry_pages` is present, how entry pages and single-page visitors are counted, that a visitor's views are linked within one UTC day only, the gap rule and the same known limit; and, when `entry_pages.refused_by` is present, the same statement for entry pages), access and logging, and the configuration with version and fingerprint. Every statement is read from the description. It describes the software and says that the legal assessment stays with the parties. The wording may differ between SDKs; the headings and facts may not.

## Storage, rollups and retention

Raw events are short-lived; what stays are hourly and daily aggregates, computed by idempotent jobs that run inside the host's process.

| Table | Holds | Lifetime |
| --- | --- | --- |
| `zw_events` | Raw events after ingestion rules | Per profile: 30 days, or until day close |
| `zw_salt` | The current day's salt | Deleted at day close |
| `zw_rollup_hour` | Counts per hour by name, route, referrer host, country, device | Not in `internal-betrvg`; configurable, default 13 months |
| `zw_rollup_day` | The same per day, plus distinct visitors of that day, the steps of configured funnels, and entry pages and single-page visitors where configured | Configurable, default 25 months |
| `zw_access_log` | Who asked which question, when, and with which outcome | Per host policy |

**Jobs.** Three idempotent jobs; each catches up on everything that is due, so a host that was down runs the missed hours and days on its next run.

1. `zw.rollup`: every hour; one unit per closed hour, keyed `hour/2026-12-02T10`, written as an upsert so a repeat changes nothing.
2. `zw.day-close`: after midnight UTC; daily rollup with distinct visitors, funnel steps and entry pages, salt deleted, raw events purged where the profile says so.
3. `zw.retention`: daily; deletes rollups older than their configured lifetime.

How they run is configuration (`jobs`):

- `'auto'` (default): an in-process scheduler. Each job has its own lease in `{{prefix}}meta`, so several processes never run the same job at once and a long rollup does not hold up day close; the jobs are idempotent either way. A lease is the row `lease/rollup`, `lease/day_close` or `lease/retention`, whose `value` is its owner and whose `expires_at` is 10 minutes ahead; the owner clears `expires_at` when the job ends, and an expired lease may be taken over.
- `'manual'`: the host calls `zw.runJobs()` from its own cron or scheduled function, for serverless hosts.
- `laufzettel(lz)` from `zaehlwerk/laufzettel`: the jobs run as Laufzettel workflows with policy `retry`, for hosts that already run Laufzettel. The workflows are `zw.rollup`, `zw.day-close` and `zw.retention`, each one retried step that runs the job. Zählwerk keeps the timer and the overdue check as in `'auto'`; each round only starts the three runs, with the idempotency keys `hour/2026-12-02T10` (the last closed hour), `day/2026-12-01` (the last day that must be closed) and `day/2026-12-02` (retention), so any number of processes start a round once. The host's Laufzettel worker executes them, and `runJobs()` reports each job as `queued` with its run id. The leases are not used: the idempotency keys and the idempotent jobs take their place.

**Day close must run.** Privacy depends on it: until a day is closed, its salt and, under `internal-betrvg`, its raw events with their visitor hashes are still in the database. Day close is *overdue* when a UTC day ended more than two hours ago and has not been closed; before the first day close, only once an event of such a day exists, so a fresh install is not overdue. Whatever `jobs` says:

- Ingestion and questions check `{{prefix}}meta`, at most once a minute per process, and when day close is overdue they start `runJobs()` under the job leases without delaying the request. Any traffic therefore closes the previous day, also with `jobs: 'manual'` or a stopped scheduler.
- An overdue day close is reported through `onWarning` (default `console.warn`; once per overdue day), in the meta endpoint (`last_day_close`, `day_close_overdue`) and in the dashboard. The meta endpoint needs `view` rights, so everyone who can read the dashboard can see when day close last ran.
- Remaining risk: an app with no traffic and no running scheduler keeps the last day's salt and raw events until its next request or job run. A host with `jobs: 'manual'` must call `runJobs()` at least once a day; the generated technical and organisational measures say so.

**Closed days.** A day is closed once day close has run for it (the marker `job/day_close/last`). Zählwerk never creates a salt for a closed day: a new salt takes the row lock on the marker that day close holds until it commits, and is inserted only while the marker is before its day, so a deleted salt cannot come back, also with several processes. An event dated on a closed day that needs a visitor hash is therefore not recorded: `record` resolves to `{ recorded: false, reason: 'day_closed' }` and `track` drops it. An event without a visitor on a closed day is late data and is not counted, as day close describes.

**Distinct visitors** are exact within one day only. Across days the dashboard shows *visitor-days* (the sum of daily distinct visitors) and labels it that way, because the daily salt makes people unlinkable on purpose.

SQLite is the default store and PostgreSQL the shared one, both through Zählwerk's own executor interface, which has the same shape as Laufzettel's so a host running both configures its database once; DuckDB is an option for large volumes later.

## Query layer and API

Every reader (dashboard, API, MCP server, exports) goes through one query function, and the profile's rules are applied there, so no consumer can ask for more than the profile allows.

**A question** names metrics (`events`, `visitors`, `visitor_days`), at most two dimensions (`kind`, `name`, `route`, `module`, `referrer_host`, `country`, `device`, a whitelisted prop, or `goal` where goals are configured), filters, a period and a granularity. A funnel question names a configured `funnel` instead of dimensions (see "Goals and funnels"). Where entry pages are configured, `entry_route` is a dimension and `single_page_visitors` and `single_page_share` are metrics, each in a question of its own (see "Entry pages and single-page visitors").

**Rules applied to every answer**

- Dimensions and granularity the profile does not allow are refused with `not_allowed_by_profile`; nothing is silently widened.
- **k-anonymity:** a cell with fewer than k distinct visitors is suppressed: the answer gives no value for it and lists it as suppressed, and displays show it as `< k`. When one cell in a breakdown is suppressed, the next smallest is suppressed too, so the hidden value cannot be recovered by subtracting the others from the total.
- Time buckets never go below the profile's resolution.
- Each answer carries the profile name, `suppressed_rows` and the list of suppressed cells, so a consumer can say why a number is missing.
- **Rows below k** (profile field `query.suppressed_rows`, decision 0007). With `show`, a suppressed cell is a row whose metrics are `null`, listed in `suppressed`, and a multi-day cell missing some days is listed in `partial`. With `hide` (`internal-betrvg`), suppression is computed the same way, but every fully suppressed row (`below_k` and `complementary`) is left out of `rows`, and `suppressed` and `partial` are always empty: no single answer tells which rows were hidden or how many. A consumer must then read a missing row or bucket as "none, or fewer than k", never as 0, and explain every number once ("groups and days with fewer than k people are left out").

**`kind` and `route`.** `kind` (`view` or `event`) is a dimension and a filter like any other and counts among the four grouped members. `name` stays the name of any event, views included; `route` stands for `kind` = `view` and `name`. A question that has `route` and `kind` (each as a dimension or as a filter) is refused with `invalid_question`, because `route` already means `kind` = `view`. Questions with `kind` are answered with the same day-cell suppression. Hour buckets work with `kind` the same way: the hourly rollups store `kind`, and an hour cell is suppressed when its day-cell is. Day close writes `kind` also without `name` (every subset of up to four members); days closed before that change have no `kind`-only cells, and a question that groups by `kind` without `name` answers those days as empty, and asked by hour it reports their hours as suppressed (`below_k`, failing closed), because no day-cell exists to check (pre-release: no backfill). Writing `kind`-only subsets adds about a third more grouping rows per closed day.

**`module`.** A module is the leading segments of a view's route template, at the depth set in `modules.depth` (default 1, at most 8). Segments are taken from the left until the depth is reached or a segment is a parameter (`:id`) or a wildcard (`*`); the module is `/` followed by the taken segments joined with `/`, or `/` when none is taken. At depth 1, `/processes/:id/runs` is `/processes`; at depth 2 it is still `/processes`, because `:id` ends the prefix; `/` and `/:lang/home` are `/`. Like `route`, `module` stands for `kind` = `view`, and it is a dimension and a filter like any other; it counts as two of the four grouped members (`kind` and `module`). A question that has `module` and `route`, `name` or `kind` is refused with `invalid_question`. The day-close job stores module day-cells with exact distinct visitors, so k is checked on the module itself, never on a sum of route rows (decision 0008). The depth is part of the stored member (`module.<depth>`), so a question reads only module cells of the configured depth: after the depth changes, days closed before have no module cells at the new depth and answer as empty, and asked by hour their hours are suppressed (`below_k`, failing closed), as for `kind` above.

**Day-cells.** Distinct visitors are exact only within one UTC day, so k is checked on *day-cells*: one day and one combination of the values of the dimensions a question groups by. Those are its dimensions plus every filtered dimension, where `route` stands for `kind` = `view` and `name`; at most four. The day-close job stores events and distinct visitors for every such combination of up to four dimensions the profile allows. Questions that need more are refused with `invalid_question`, and so are filters with more than one value.

- On each day, a day-cell with fewer than k distinct visitors is suppressed (`below_k`). Then, on that day, in every line of the day's breakdown by all the grouped dimensions (all cells together and, along each dimension, the cells that share the values of all the others: with two dimensions, each row and each column), if exactly one cell is suppressed, the smallest other cell (fewest visitors, then fewest events, then lowest values, compared member by member, the members taken in byte-sorted order and each value compared as UTF-8 bytes) is suppressed too (`complementary`), until no line has exactly one.
- **Rows with no person behind them.** A day-cell whose grouped members include `name`, whose name is in `eventsWithoutPerson` and which counts no visitor is never suppressed below k: no person can be singled out from it. Any other cell follows k as before, including a cell that mixes such events with others (grouped by `kind` or `device` without `name`) and a cell of a declared name that counts visitors (events recorded before the name was declared). Complementary suppression still applies to such a cell, but it is picked only when its line has no other cell to pick, because hiding it protects no one. Hour cells follow their day-cell.
- **Module lines.** When the day-cells group by `name`, the cells that share the values of all other members and the same module of their name (at the configured depth) form a line too. So a route hidden in a module always hides a second one in the same module, and the module total minus its visible routes is the sum of at least two hidden routes, never one.
- Filters pick cells only after suppression: a filtered dimension is part of the breakdown, so a question with a filter gets the same cells as the question that has that dimension instead of the filter. `[route]` filtered on `device` = `mobile` is the `mobile` slice of the `route` × `device` table, whose suppression may differ from the plain `[route]` table. A filter cannot reveal a cell its breakdown hides.
- A cell spanning several days adds up only its day-cells that were not suppressed. If all were, it is suppressed (`below_k` if any of them was below k, else `complementary`); if some were, it is listed as `partial`, because its numbers leave those days out (with `suppressed_rows: hide`, a cell whose days were all suppressed is left out, and one with some visible days is kept without a mark; see "Rows below k").
- `visitors` is answered only for buckets of one day (granularity `day`, or a one-day period without granularity); across days the metric is `visitor_days`, the sum of the daily distinct counts.
- Hour buckets exist only where the profile keeps hourly rollups and answer `events` only. An hour cell is suppressed when its day-cell is, and complementary suppression applies within each hour.
- Answers cover closed hours (hourly rollups) and closed days (daily rollups); the current day appears after day close.
- Known limit: suppression is consistent within one grouping. Across groupings (a total, a breakdown and its margins, or a breakdown and the same breakdown with a filter added) a reader can still learn the sum of the hidden cells, and in some cases a hidden cell exactly. Under `suppressed_rows: hide` the same comparison shows that some hidden use existed on a day, and the hidden sum bounds how many rows were hidden. k is the main protection; a host that needs more raises it.

**Goals and funnels** (decision 0015). A host names goals and funnels in its configuration (`goals`, `funnels`).

- **A goal** is `{ event, prop? }` (an event name, optionally with one allow-listed prop key and one value) or `{ route }` (a route template). A question with the dimension `goal`, or the filter `goal`, answers each configured goal (or the one filtered) as the filter question it stands for: `kind` = `event` and `name` (and `prop.<key>`), or `route`. Its rows hold `goal` (the id) and the metrics; its cells, suppression, `partial` marks and hour buckets are exactly those of that filter question, so a goal never shows a figure its breakdown hides. A goal question has no other dimension or filter (`invalid_question`). Goals need no stored cells of their own.
- **A funnel** is a list of 2 to 6 distinct goal ids. On each UTC day, step *i* counts the distinct visitors who reached all of steps 1 to *i* that day, linked only by the daily hash; steps are never linked across days, and the order of the events within the day is not checked, because stored times are truncated to the profile's resolution. Day close computes the steps from the day's raw events before it deletes hashes or raw events, so profiles that keep the hash only until day close count them too. Events without a visitor are not counted, and a funnel step whose goal is an event in `eventsWithoutPerson` is refused at startup.
- Funnels need the profile's `funnels.allowed`, an effective k of at least its `funnels.min_k`, and a visitor hash: an identity source other than `user_id`, or `identify` set. Otherwise startup stops with `invalid_config` naming `funnels`, and nothing is dropped silently.
- A host configures at most 50 goals and 20 funnels, because every step is checked against every other each day. A goal's event must be a declared name (in `events`, `props` or `eventsWithoutPerson`), so a misspelled name stops startup instead of counting nothing.
- **A funnel question** is `{ funnel, metrics, period, granularity? }` with metrics from `visitors`, `visitor_days` and `conversion`, no dimensions and no filters, and granularity `day` or none (`hour` is `invalid_question`: funnels are counted per day). `visitors` needs one-day buckets as for any question. Each row is `{ bucket?, step, ...metrics }`, `step` being the step's goal id, in the funnel's order within each bucket. A step without visitors in a bucket has no row.
- **Suppression, per day, across all goals and funnels.** Each configured goal's day-cell and each step of each funnel stands for a set of goal ids: a goal for itself, step *i* for the goals of steps 1 to *i*. Sets with the same ids in another order (`[a, b]` and `[b, a]`) are the same set with the same count. (1) A set of one goal keeps the state of the goal's day-cell in the goal's own question, because step 1 is that very set. (2) A set of two or more goals with fewer than k visitors is suppressed (`below_k`). (3) A set of two or more goals is suppressed (`complementary`) when its difference to any shown set that is a strict subset of it, from any funnel or goal, is between 1 and k − 1. The sets are checked fewer goals first, then by their sorted ids (byte order), so every set is checked after all of its subsets, and the result does not depend on the order of the funnels or goals in the configuration. So no difference between two shown sets of which one contains the other is below k, within a funnel or across funnels: `[a, b, c]` and `[a, c]` never show a difference of 1. A bucket of several days adds up only the days on which the step is shown, as for any cell (`partial`, or left out under `hide`), so it shows only sums of numbers that are shown on their own days.
- **`conversion`** of step *i* is the sum of step *i* divided by the sum of step 1, over the days of the bucket on which step 1 is shown and step *i* is not suppressed (a step without visitors counts 0), rounded to four decimal places (half up: `round(10000 · a / b) / 10000`); `null` when there is no such day or the step's row is suppressed. It is computed only from numbers the answer may show.
- **Stored rows.** A funnel step is a `rollup_day` row with the grouping `funnel`, the funnel id in `name` and `props` `{"def":"<key>","step":"<i>"}`, where `<key>` is the first 16 hexadecimal characters of the SHA-256 of the canonical JSON (keys sorted, no white space) of the list of the steps' goal definitions; only steps with at least one visitor are stored, with `events` 0. A question reads only rows of the current key, so after a funnel or one of its goals changes, days closed before answer as empty.
- Known limit: the rule compares two sets at a time. Sums and differences of three or more shown numbers are not checked, as across groupings (see "Day-cells"): from the day's visitors, the goals `a` and `b` and the step `[a, b]` a reader can work out how many reached neither goal, and from `a`, `[a, b]`, `[a, c]` and `[a, b, c]` how many reached `a` but neither `b` nor `c`; such a number can be between 1 and k − 1. Like the day's visitors minus one shown cell, which any answer already allows, such a small number can tell something about one person to a reader who knows the others. k is the main protection; a host that needs more raises k or configures fewer overlapping goals and funnels. The host fixes the goals and funnels, and the compliance documents list them.

**Entry pages and single-page visitors** (decision 0016). With `entryPages: true`, day close also counts, per UTC day, the page each visitor started on and how many visitors viewed one page only.

- **Entry page.** A visitor's views of one day are linked only by the daily hash, never across days. Stored times are truncated to the profile's resolution, so the order of views within one time bucket is unknown, and Zählwerk does not guess it. A visitor's entry page on a day is the route of their views in their first time bucket of that day (the earliest stored time of any of their views), when all of those views have the same route. When that bucket holds views of two or more routes, the entry page is unknown and the visitor is counted under the entry route `''` ("several pages in the first hour"). Every visitor with at least one view that day has exactly one entry route, so a day's entry cells add up to its visitors of `kind` = `view`. Events of kind `event` play no part, and views without a visitor are not counted.
- **Single-page visitors** of a day are the visitors with exactly one view that day, whatever events they sent. `single_page_share` is the number of single-page visitors divided by the visitors with a view.
- Entry pages need the profile's `entry_pages.allowed`, an effective k of at least its `entry_pages.min_k`, a visitor hash (as for funnels), and `time_resolution: hour`: under day resolution all views of a day share one bucket, so no entry page could be told apart. Otherwise startup stops with `invalid_config` naming `entryPages`.
- **Questions.** A question with the dimension `entry_route` has no other dimension and no filter, metrics from `visitors` and `visitor_days`, and granularity `day` or none (`hour` is `invalid_question`: entry pages are counted per day). Each row holds `entry_route` (a route template, or `''`) and the metrics; an entry route without visitors in a bucket has no row. A single-page question has the metrics `single_page_visitors`, `single_page_share` or both, no other metric, no dimensions and no filters, and granularity `day` or none; over several days `single_page_visitors` is the sum of the daily counts, like `visitor_days`. `visitors` needs one-day buckets as for any question. Where entry pages are not configured, both are refused: `not_allowed_by_profile` where the profile does not allow them, else `invalid_question`. `/meta` lists `entry_route` among the dimensions where they are configured.
- **Suppression, per day.** The numbers are the entry cells *E(r)* (one per entry route, `''` included) and the single-page count *S*, compared with three day-cells, each in the state of its own question: *V*, the `view` cell of the `[kind]` breakdown; *R(r)*, route *r*'s cell of the `[route]` breakdown; *M(r)*, the cell of *r*'s module of the `[module]` breakdown. Those day-cells keep their own suppression; the rule only hides entry cells and *S*. On each day: (1) When *V* is suppressed or missing, every entry cell and *S* are suppressed. (2) An entry cell with 1 to k − 1 visitors is `below_k`; an entry cell of a route *r* is `complementary` when *R(r)* or *M(r)* is shown and exceeds it by 1 to k − 1, because the entry cell is contained in both. (3) The entry cells of a day partition *V*: while exactly one of them is suppressed, or the suppressed ones add up to 1 to k − 1, the smallest shown one (fewest visitors, then its route in byte order) is suppressed too (`complementary`). (4) *S* is `below_k` with 1 to k − 1 visitors, and `complementary` when *V* exceeds it by 1 to k − 1, or when *E('')* is shown and *V* − *E('')* exceeds it by 1 to k − 1 (a single-page visitor always has a known entry page). *S* = 0 is shown: it says something about all *V* visitors, at least k of them. A bucket of several days adds up only the days on which the cell is shown (`partial`, or left out under `hide`).
- **`single_page_share`** is the sum of *S* divided by the sum of *V*, over the days of the bucket on which *S* is shown, rounded like `conversion`; `null` when there is no such day. A shown share therefore never involves a day whose *S* is hidden, and its denominator is a sum of `view` cells that are shown on their own days, so a shown share and a shown number of visitors never reveal a hidden *S*.
- **Stored rows.** An entry cell is a `rollup_day` row with the grouping `entry`, the entry route in `name`, every other member `''` and `events` 0; only entry routes with visitors are stored. *S* is a row with the grouping `single_page`, every member `''` and `events` 0, stored for each app with a view that day, also when *S* is 0. Days closed without `entryPages` have no such rows and answer as empty.
- Known limit: as for funnels, the rule compares two numbers at a time, plus *V* − *E('')* − *S*. Other sums and differences of three or more shown numbers are not checked: the entry cells of a module's routes against *M(r)*, or *R(r)* − *E(r)* against the route's other cells, can leave a number between 1 and k − 1. k is the main protection; a host that needs more raises k. Under hour resolution many visitors who view several pages do so within their first hour, so `''` is often a large entry route; the rule reports that the entry page is unknown instead of inventing an order.

**Access log.** Every question is recorded with the actor, the time, its outcome (`answered` or the refusal code) and its shape (not its answer) in `zw_access_log`, and handed to a host hook, so Steward can write it into its own audit chain.

**HTTP API** (served under `basePath`, default `/zw`)

| Endpoint | Right | Returns |
| --- | --- | --- |
| `GET /zw/api/v1/meta` | `view` | Active profile, allowed metrics, dimensions and granularities, k, retention, last day close and whether it is overdue, the caller's rights, whether the access log is on and exportable, and the known routes and event names |
| `GET /zw/api/v1/stats?metrics=events,visitors&dimension=route&period=30d&granularity=day` | `view` | Series or breakdown with suppression markers |
| `GET /zw/api/v1/access-log` | `audit` or `admin` | The access log, for admins and for the works council's review |
| `POST /zw/collect` | none | Page views from the browser beacon: `{ route, referrer }`; public, off by default, validated as described under SDK integration |

Rights come from the host through `authorize(request, action)` with the actions `view`, `admin` and `audit`; the default denies. Authorization is checked before anything is read or validated: denied is `403 { "error": "forbidden" }`, and an `authorize` that throws or rejects is `500 { "error": "internal" }` without detail.

**Handler rules.** `handler(request, ctx?)` takes a web `Request`; `ctx.request` is the framework's own request, which `authorize` and `identify` receive instead of the web request, `ctx.actor` names the actor and `ctx.remoteAddress` is the connection's address (the collector's rate limit and visitor need it). Only the API paths above are served, exactly (no trailing slash), the dashboard's paths (see "Dashboard" below) and `<basePath>/collect` while the collector is on (see "Collector"); any other path is `404 { "error": "not_found" }` and a known path with a method other than `GET` (`HEAD` too) is `405` with `Allow: GET`. After `close()` the handler answers `503`. JSON responses carry `content-type: application/json; charset=utf-8` and `cache-control: no-store`. The handler reads statistics only through the query function. The actor written to the access log is `ctx.actor`, else `identify(...)`, else `anonymous`; a host whose profile requires the access log should configure `identify` or pass `actor`, or the log cannot say who asked.

**Dashboard.** The handler also serves the dashboard, without `authorize`: the page and its script are public static files and hold no data, which only the API returns under its rights (a person without `view` sees the dashboard's "No rights" state).

- `GET <basePath>/` returns the page: `text/html; charset=utf-8`, an HTML document whose `lang` is `dashboard.locale` (default `en`), whose `<title>` is `dashboard.title` (default `Analytics`, HTML-escaped) and whose body is one `<zaehlwerk-dashboard api="api/v1" heading="…" locale="…" sync-url>`. It holds no inline script or style and refers to its files by relative URLs, so it works under a strict content security policy and behind a proxy that mounts `basePath` elsewhere. It is sent with `cache-control: no-cache`, `x-content-type-options: nosniff`, `referrer-policy: no-referrer` and `content-security-policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`.
- `GET <basePath>/dashboard.js` returns the prebuilt bundle (`text/javascript; charset=utf-8`), shipped inside the package and read once, with a strong `ETag` (a hash of its content), `cache-control: no-cache` and `x-content-type-options: nosniff`; a request whose `If-None-Match` names that tag is answered `304` without a body. Where the bundle is missing (a source checkout that was not built) it answers `500 { "error": "dashboard_missing" }` and tries again on the next request.
- `GET <basePath>/theme.css` returns `dashboard.theme` as CSS custom properties on `zaehlwerk-dashboard` (`text/css; charset=utf-8`, same caching as the script); the page links it only when a theme is configured, and the path is `404` otherwise. Theme keys must be `--zw-` names (lower case, digits, hyphens) and values at most 200 characters without `;`, `{`, `}`, `<`, `>`, `\`, `/*`, quotes or control characters, or startup stops with `invalid_config`.
- `GET <basePath>` (no trailing slash) is answered `308` with `Location: <basePath>/` and the query kept; with `basePath` `/` there is no such path.
- These paths follow the handler rules above: another method (`HEAD` too) is `405` with `Allow: GET`, and after `close()` they answer `503`.

**`/meta`** is `{ profile, app, metrics, dimensions, modules, granularities, k, max_period_days, retention, last_day_close, day_close_overdue, rights, access_log, access_log_exportable, routes, events, collector, collector_rejected }`. `collector` says whether the collector is on and `collector_rejected` how many beacons it dropped (all processes, since installation, without their content). `dimensions` are exactly those the query layer accepts (the same rules, from the profile and configuration); `modules` is `{ depth }`, the configured module depth. `rights` is `{ view, admin, audit }`, each from `authorize` for this request. `access_log_exportable` is the profile's `access_log.exportable` while the access log is on. `routes` is the list in `collector.routes` (empty when it is a function or the collector is off) and `events` the event names in `props` plus `events`, both built from the configuration on each request; nothing is stored for them and no raw data is exposed.

**`/stats`** parameters: `metrics` (required, comma-separated), `dimension` (repeatable or comma-separated, at most two), `filter.<dimension>=<value>` (one value per dimension), `funnel` (a configured funnel id, for a funnel question), `granularity` (`day` or `hour`) and the period, given as exactly one of `period=<N>d` (the N whole UTC days before today, ending yesterday), `period=<YYYY-MM-DD>..<YYYY-MM-DD>` or `from` and `to`. An unknown or repeated parameter, a malformed value or a period longer than `maxPeriodDays` (default 366, HTTP API only; `ask` has no cap) is `400 { "error": "invalid_question", "message" }`, and is not written to the access log because no question was asked. Otherwise the answer of `ask` is returned: `200` with the answer, `403 { "error": "not_allowed_by_profile", "message" }` or `400 { "error": "invalid_question", "message" }` for a refusal.

**`/access-log`** takes `limit` (1 to 1000, default 100), `before` (an entry id: only older entries), `format` (`json`, default, or `csv`) and the optional filters `actor` (an exact match) and `outcome` (`answered`, `not_allowed_by_profile` or `invalid_question`, an exact match); each parameter may be given once and a bad value is `400 invalid_question`, like the parameters of `/stats`. It answers `{ entries: [{ at, actor, action, outcome, question }], next }`, newest first, with `at` an ISO time, `outcome` `answered` or the refusal code of the entry (`null` for entries written before the column existed; no `outcome` filter selects those) and `question` the shape as JSON text; `next` is the id to pass as `before` for the following page, or `null`. With `format=csv` (only where the profile has `access_log.exportable`, else `403 not_allowed_by_profile`) the page is returned as `text/csv; charset=utf-8` with a header row `at,actor,action,outcome,question`, RFC 4180 quoting, `content-disposition: attachment; filename="zaehlwerk-access-log.csv"`, the next id in the `x-zaehlwerk-next` header, and every cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return prefixed with `'` so a spreadsheet does not run it as a formula. If the access log is off for this instance the endpoint answers `403 not_allowed_by_profile`. Reading the access log is itself recorded in it (`action` `access_log`, the request's `format`, `limit`, `before` and the filters `actor` and `outcome` it was given as its shape) and handed to `onAccess`; a read refused with `not_allowed_by_profile` is recorded the same way with that outcome, like a refused question.

## SDK integration

Each SDK is one core, created once, plus thin adapters for the host's frameworks. The core holds all behaviour: ingestion, `track()`, the query API, the jobs, and one web-standard handler that serves the HTTP API, the page-view collector and the dashboard under a base path. An adapter only maps the framework's request to the core, reads the route template from the router and wires authorization, so every privacy rule lives and is tested in one place (decision 0005).

**TypeScript (first)**

```ts
import { DatabaseSync } from 'node:sqlite';
import { createZaehlwerk } from 'zaehlwerk';
import { zaehlwerk } from 'zaehlwerk/fastify';

const zw = createZaehlwerk({
  profile: 'internal-betrvg',
  database: new DatabaseSync('app.db'), // or a pg Pool, better-sqlite3, an executor
  basePath: '/admin/analytics', // API, collector and dashboard; default '/zw'
  props: { 'process.run_started': ['trigger'] }, // allow-list per event
  authorize: (req, action) => req.user?.roles.includes(action === 'view' ? 'auditor' : 'admin'),
  onAccess: (entry) => audit({ action: 'analytics.queried', details: entry }),
});

await app.register(zaehlwerk, { zw });

zw.track('process.run_started', { trigger: 'schedule' });
```

Everything else has a default: migrations run on start, jobs run in-process, and the API and dashboard are served under `basePath`.

**Adapters**

| Entry point | Hooks into | Route template from |
| --- | --- | --- |
| `zaehlwerk/fastify` | Plugin, `onResponse` hook | `routeOptions.url` |
| `zaehlwerk/express` | Middleware and router | `req.baseUrl` + `req.route.path` when the response finishes; set only for route-level matches |
| `zaehlwerk/hono` | Middleware and route | The matched handler's path (`matchedRoutes`) after `next()`, not the middleware's own `routePath` |
| `zaehlwerk/next` | Route handler for API, collector and dashboard; client `<Pageview />` | A `route` prop, or a manifest of `app/` built at build time; Next has no runtime API for the matched pattern |
| `zaehlwerk/react-router` | Client `<Pageview />` for single-page apps on React Router | The `path` values of the matched branch of a `routes` prop, joined; or a `route` prop |
| `zaehlwerk/node` | Plain `http` handler | Given by the host |
| `zaehlwerk/web` | Any fetch-style runtime (Bun, Deno, Remix, SvelteKit, Astro) | Given by the host |
| `zaehlwerk/browser` | Cookieless beacon for client-side route changes | Given by the integration or a `data-route` attribute |
| `zaehlwerk/laufzettel` | Runs the jobs as Laufzettel workflows | – |

**Fastify.** `await app.register(zaehlwerk, { zw })` from `zaehlwerk/fastify` (Fastify 5, an optional peer dependency that the package never loads for importers of `zaehlwerk` alone). It behaves like a `fastify-plugin` plugin, so hooks and the decorator apply to the whole app wherever it is registered; routes registered before it are covered too. It:

- decorates the app as `app.zw` (typed through module augmentation);
- mounts `zw.handler` on `<basePath>` and `<basePath>/*` (GET, POST, OPTIONS, PUT, PATCH, DELETE; `HEAD` follows `GET`), passing the Fastify request as `ctx.request` (so `authorize` and `identify` receive it) and the socket's address as `ctx.remoteAddress`. These routes read their body as raw bytes limited to 64 KiB (the largest allowed `collector.bodyLimit`), in their own scope, so Fastify's JSON parser never rejects a beacon before the collector's own checks and limit (413, 415 and 400 come from the core); the host's routes keep their parsers. They are never recorded as views;
- wraps each request in `withRequest` (`onRequest`), so `zw.track()` in a handler finds its visitor;
- in `onResponse`, calls `zw.record` with `method`, `routeOptions.url` as the route, the status, the response's `Content-Type`, the request's headers and socket address and the Fastify request. It does not wait for the result; a rejection goes to `zw.warn({ code: 'record_failed' })`, so analytics never fail or delay the host's response. A request with no matched route (404) has `route: null`.

The route template is Fastify's `routeOptions.url` with regex constraints and optional markers removed: `/runs/:id(^\\d+)` is `/runs/:id`, `/x/:id?` is `/x/:id`; `*` stays. The adapter applies none of the rules below; `record` does.

**Which requests are views.** Server adapters record a request as a `view` only when it is a `GET`, is not a prefetch (`Sec-Purpose` or `Purpose: prefetch`, `Next-Router-Prefetch`) and is answered with a 2xx page, by default an HTML response. The API calls of a single-page app are therefore not page views; `views: 'all'`, `'none'` or a predicate changes the last condition. Adapters write every template with `:name` parameters. A route that is only a catch-all (`*`, `/*`, `/{*splat}`, `/:path(*)`, `[...slug]`, `[[...slug]]`) is never recorded, because its template says nothing about the page; a wildcard after a fixed prefix is recorded as the prefix and `*`, for example `/docs/*`.

A page must be counted either by the server or by the beacon, not both, or it counts twice. A backend that serves a single-page app's shell for every path, as Steward's does, sets `views: 'none'` and records page views with the beacon.

**Separate frontend and backend.** For example, a Next.js frontend with a Fastify backend: Zählwerk runs in the backend next to the database, and the backend's API routes go through the Fastify adapter. The frontend renders `<Pageview />` from `zaehlwerk/next`, and Next rewrites `<basePath>/*` to the backend, so the collector, API and dashboard are same-origin and need no CORS. The dashboard is the backend's `<basePath>/`, or is embedded in a frontend admin page as `<zaehlwerk-dashboard api="<basePath>/api/v1">`. `<Pageview endpoint>` names the collector when `basePath` is not the default `/zw`.

**Collector.** `POST <basePath>/collect` takes `{ route, referrer }` from the beacon. Anyone who can load a page sends to it, so it is public (not behind `authorize`), off by default, and trusts nothing it receives:

- `route` must look like a route template: it starts with `/`, has at most 200 characters and 16 segments, writes parameters only as `:name`, and contains no query, fragment, `@` or `%`, and no segment that looks like a value (only digits, a UUID, 16 or more hex digits, an email address). Anything else is dropped before it is stored and counted in meta as `collector_rejected`, without its content. These checks cannot catch every identifier (a user name as a segment, such as `/u/jdoe`, looks like a template), so `collector.routes` is recommended for every profile.
- `collector.routes`, a list of templates or a function, accepts only known routes. Under `internal-betrvg` (`collector.routes_required` in `spec/profiles.yaml`) the collector can be turned on only with this allow-list, because raw events keep the route until day close and no identifier may reach the database.
- `routes.exclude` applies to beacon views as to server views.
- `referrer` is reduced to its host, and only where the profile keeps referrers; under `internal-betrvg` it is dropped unread.
- Body limit (1 kB), a rate limit per client IP within each process (see "Rate-limit key" below; behind a reverse proxy without `trustProxy`, all clients share the proxy's IP and therefore one limit), same-origin unless a CORS allow-list is set, and bot filtering as configured. Same-origin means `Sec-Fetch-Site: same-origin`, or, where a browser does not send it, an `Origin` whose host is the request's host (its URL, the `Host` header, or `X-Forwarded-Host` behind a trusted proxy); requests without either header are not from a browser and pass. The rate limit keeps client addresses in memory only, for at most a minute and at most 10,000 at once (the oldest gives way); they are never stored. The host must pass the connection's address (`ctx.remoteAddress`): without it, and without a trusted `X-Forwarded-For`, all clients share one limit.
- **Rate-limit key.** Behind an office NAT all clients share one address and one bucket. `collector.rateLimitKey(request, ctx)` (same `request` as `identify`; may be async) returns a host-chosen string, for example a session id. When it returns a non-empty string, the request counts in the bucket of that key (limit `rateLimit`) and in the address bucket with the higher limit `rateLimitPerAddress`, default 10 times `rateLimit`; the key bucket is checked first and a request it refuses (`429`) is not counted in the address bucket, so one noisy key cannot use up the address ceiling for others; a request the key bucket allows is refused (`429`) when the address bucket is exhausted. A client can rotate its key, so the address ceiling still bounds one abusive client. A key longer than 256 characters counts as no key, and so does a throwing `rateLimitKey` (silently, no warning). When the callback is not set, or the key is `undefined`, `null`, `""` or too long, the request counts only in the address bucket with `rateLimit`, as before. The key is held in memory like an address (at most a minute; the bound of 10,000 at once holds for each bucket map, the address map and the key map); it is never stored, never part of the visitor identity and never logged or passed to `onWarning`. The callback runs for every beacon before the limit is checked, so it must be cheap and must not do I/O per request (read the key from the request, for example a signed cookie or header). A `rateLimitKey` that is not a function and a `rateLimitPerAddress` that is not a positive integer are refused at startup.
- The page's own `Referer` header is the raw URL of the page and is never read; only the beacon's `referrer` field counts.
- The beacon carries no time, and a body with any field other than `route` and `referrer` is malformed: the collector dates every view by the clock (`now`).
- Answers, in this order: `405` (`Allow: POST`, plus `OPTIONS` with an allow-list) for another method; `403 forbidden_origin` for a browser request from another origin not on `collector.origins` (an allowed origin gets `Access-Control-Allow-Origin` and preflight answers); `429 rate_limited` with `Retry-After`; `415` for a body that is not `text/plain` or `application/json`; `413` above the body limit; `400 { "error": "invalid_beacon", "reason" }` for a dropped beacon (`malformed`, `invalid_route`, `unknown_route`; counted); `204` otherwise, including beacons not recorded by the view rules (excluded, catch-all, bot; not counted); `500` and `onWarning` (`record_failed`) when recording fails.
- `zaehlwerk/browser` exports `pageview(route, { endpoint?, respectGpc? })`: it sends `{ route, referrer }` with `sendBeacon` (falling back to `fetch` with `keepalive`), the referrer only on the first view of a page load, only when it is another origin, and only its origin; it stores nothing on the device and, with `respectGpc`, sends nothing while `navigator.globalPrivacyControl` is set. Under 1 kB.

**React Router.** `<Pageview />` from `zaehlwerk/react-router` (React 18 or later and React Router 7 or 8, both optional peer dependencies of this entry point only; the main entry and `zaehlwerk/browser` never import them). Render it once inside the router; it renders nothing and calls `pageview()` from `zaehlwerk/browser`, so the beacon, the referrer rule and `respectGpc` are the same. Props: `routes`, `route`, `endpoint` (default `/zw/collect`, set it when `basePath` is not `/zw`), `respectGpc`.

- **Template.** `useMatches()` returns no route paths (only `id`, `pathname`, `params`, `loaderData` and `handle`), and a template must never be rebuilt from the URL by replacing parameter values. So the component takes the route definitions: `routes` is the array given to `createBrowserRouter()` (or `createRoutesFromElements(...)` for a declarative `<BrowserRouter>`), the component matches the location against it with `matchRoutes()`, and the template is the `path` values of the matched branch joined: routes without a path (layout, index) add nothing, a path starting with `/` restarts the template, `:name` parameters stay, a trailing `?` on a segment is dropped, and a splat is `*`. Only the route definitions are read, never the pathname or the parameter values. `route` is a fixed template for one component and wins over `routes`; with neither, nothing is sent.
- **Splats.** A branch that is only a splat (`path: '*'`) is never sent, nor is a location that matches no route; a splat after a prefix (`docs/*`) is sent as `/docs/*`.
- **Base path.** The template does not contain React Router's `basename`: it is the application's constant mount point, and `useLocation()` is already relative to it.
- **Once per navigation.** One beacon per location (`location.key`) whose pathname differs from the last one sent. A change of query string or hash, a click on the current page's own link, a re-render and React StrictMode's second effect run send nothing.

**Identity is the same on every path.** Server views, `track()` (except for a name in `eventsWithoutPerson`, which never has a visitor) and the collector compute the visitor the same way: IP address and user agent from the request (through `trustProxy`), and the user id from `identify(request)` where the profile allows one. A person therefore counts once per day whether a view came from the server or the beacon. `track()` inside a request handled by an adapter uses that request (the adapters keep it in an `AsyncLocalStorage`); `track(name, props, { request })` passes it explicitly; without a request the event has no visitor and counts toward `events` only.

**Configuration.** One object, typed, validated when `createZaehlwerk()` runs; an invalid or profile-weakening value, or an unknown setting, stops startup with an error that names the setting (`code: 'invalid_config'`, `setting`).

**Core.** `createZaehlwerk(config)` returns:

- `ready`: a promise that resolves once migrations ran and, with `jobs: 'auto'`, the job runner started; every other function waits for it.
- `record(request)`: the one entry for server views. The adapter passes `{ method, route, status, contentType, headers, remoteAddress, request }`, where `route` is the matched template with `:name` parameters or `null`, `headers` are the request's headers and `request` is the framework's own request, handed to `identify`. An adapter that records a request after the fact may pass `at` (integer milliseconds UTC); it defaults to the clock (`now`). `record` applies the rules below and resolves to `{ recorded: true }` or `{ recorded: false, reason }` with `reason` one of `not_a_view`, `no_route`, `catch_all`, `excluded`, `bot`, `day_closed` (see "Closed days").
- `track(name, props?, { request? })`: a custom event. Without `request` it uses the request of the surrounding `withRequest`, and without either the event has no visitor. A name in `eventsWithoutPerson` never reads a request and never has a visitor.
- `basePath` and `warn(warning)`: the validated base path, and a way for an adapter to pass a warning to the configured `onWarning` (it never throws).
- `withRequest(request, fn)`: runs `fn` with `request` (`headers`, `remoteAddress`, `request`) as the current request, through `AsyncLocalStorage`; adapters wrap each request in it.
- `ask(actor, question)`, `runJobs()`, `handler(request, { request?, actor?, remoteAddress? })` (the web-standard handler for the HTTP API, see above) and `close()`, which stops the job runner and leaves the host's database open.

`record` and `track` reject when they fail (a failed migration, a throwing `identify`, after `close()`); adapters catch that and pass it to `onWarning`, so an analytics failure never fails the host's request. The schema follows the dialect of the database (see "Adapter layer"): by default a database given as `{ sync }` or as a SQLite driver is SQLite, and `{ async }` or a `pg` driver is PostgreSQL; a custom executor states its own dialect with `dialect`.

`record`, `track` and `ask` check whether day close is overdue (see "Day close must run"). The order of the rules in `record`: not a view (`views`), no route, a catch-all route, `routes.exclude`, a known bot. Identity comes from the request: the client IP (through `trustProxy`), the `User-Agent` header and `identify(request)` where the profile uses user ids.

| Setting | Default | Notes |
| --- | --- | --- |
| `profile` | required | `public-site`, `product` or `internal-betrvg`, or a custom profile `{ id, for, extends?, ...fields }` (see "Custom profiles") |
| `database` | required | `node:sqlite` `DatabaseSync`, better-sqlite3, `pg` `Pool` or `Client`, or an executor as `{ sync, dialect? }` or `{ async, dialect? }`; `dialect` is `'sqlite'` or `'postgres'` and defaults to `'sqlite'` for `sync` and `'postgres'` for `async` |
| `app` | `'default'` | Application id, for hosts with several |
| `tablePrefix` | `'zw_'` | |
| `basePath` | `'/zw'` | API under `<basePath>/api/v1`, collector, dashboard |
| `maxPeriodDays` | `366` | Longest period the HTTP API answers for, in days; a positive integer |
| `k` | profile default | At least the profile's minimum |
| `retention` | profile defaults | Raw events and rollups; never longer than the profile allows |
| `props` | none | Allow-listed prop keys per event name |
| `events` | none | Further known event names, listed in meta so the dashboard can show names that were never used |
| `eventsWithoutPerson` | none | Event names no person causes (scheduled runs, webhooks); recorded without a visitor and counted without the minimum of k. Refused where the profile's `events_without_person.allowed` is `false`, and for a name starting with `/` (a route) |
| `modules` | `{ depth: 1 }` | Leading route segments that form a module (`module` dimension); 1 to 8 |
| `goals` | none | Goal id (lowercase letters, digits, `_` and `-`, at most 32, starting with a letter) to `{ event, prop? }` or `{ route }`; `prop` is one key allow-listed in `props` for that event, with a non-empty string value of at most 200 characters; `route` starts with `/`; `event` is a name in `events`, `props` or `eventsWithoutPerson`; at most 50 goals (see "Goals and funnels") |
| `funnels` | none | Funnel id (as goal ids) to a list of 2 to 6 distinct goal ids, at most 20 funnels; refused where the profile's `funnels.allowed` is `false`, where k is below its `funnels.min_k`, where no visitor hash is kept (identity `user_id` only and no `identify`), and for a goal whose event is in `eventsWithoutPerson` |
| `entryPages` | `false` | `true` counts entry pages and single-page visitors at day close (see "Entry pages and single-page visitors"); refused where the profile's `entry_pages.allowed` is `false`, where k is below its `entry_pages.min_k`, where no visitor hash is kept (identity `user_id` only and no `identify`), and under `time_resolution: day` |
| `routes` | all | `exclude` patterns, for example health checks: a template, or a prefix ending in `*` (`/health*`) |
| `views` | `'html'` | Which requests count as page views: `'html'`, `'all'`, `'none'` (beacon only) or a predicate |
| `bots` | `'exclude'` | Known bots and crawlers are not counted; `'separate'` counts them apart (planned; refused at startup until then) |
| `identify` | none | `(request) => userId`; refused at startup under `public-site`, which uses no user ids |
| `country` | off | A local lookup function, where the profile allows country |
| `trustProxy` | `false` | Number of proxy hops, or a list of proxy addresses, to read the client IP from `X-Forwarded-For`: of the header's addresses followed by the connection's, the client is the one that many hops from the end, or the last one not in the list; if the header arrives while this is off, `onWarning` is called once (`forwarded_for_ignored`) |
| `collector` | off | `true` or `{ routes, origins, bodyLimit, rateLimit, rateLimitKey, rateLimitPerAddress }` (`bodyLimit` 1 to 65,536 bytes, default 1,024; `rateLimit` per minute, default 60; `rateLimitKey` a function; `rateLimitPerAddress` a positive integer, default 10 times `rateLimit`); under `internal-betrvg` only with `routes` |
| `jobs` | `'auto'` | `'auto'`, `'manual'` or `laufzettel(lz)` |
| `authorize` | deny | `(request, action)` for `view`, `admin` and `audit` |
| `accessLog`, `onAccess` | per profile | As described under the query layer |
| `onWarning` | `console.warn` | Receives `{ code, message }` for an overdue day close (`day_close_overdue`), an ignored `X-Forwarded-For` (`forwarded_for_ignored`), a failed background job (`job_failed`) and a view or beacon that could not be recorded (`record_failed`) |
| `now` | `Date.now` | The clock, `() => number` in integer milliseconds UTC. It dates events, the collector and its rate limit, jobs, question periods and the access log; only the internal creation time of a salt row stays on the system clock. Meant for demo and test instances: a host loads invented history by setting the clock to each past day in turn, sending events and running `runJobs()` (with `jobs: 'manual'`), so day close, salts and k work as in production. It must not go backwards; events dated on a closed day are not recorded (see "Closed days"). No profile refuses it, because a demo of an internal tool needs the same profile as the tool; the compliance description names it instead |
| `dashboard` | – | `title` (default `Analytics`), `locale` (`de`, `en`, `fr`, `es`, `it`, `nl`; default `en`), `theme` (`--zw-*` CSS variables, served as `<basePath>/theme.css`) |

**Adapter layer.** Zählwerk defines synchronous (`node:sqlite`, better-sqlite3, Steward's `db()`) and asynchronous (`pg`, Go `database/sql`) executors with the same statement format, `?` placeholders, no stored procedures and additive named migrations, recorded in `{{prefix}}meta`. In TypeScript:

```ts
type Param = string | number | bigint | null | Uint8Array;
interface RunResult { changes: number }
interface SyncExecutor {
  run(sql: string, params?: readonly Param[]): RunResult;
  get<T>(sql: string, params?: readonly Param[]): T | undefined;
  all<T>(sql: string, params?: readonly Param[]): T[];
  tx<T>(fn: () => T): T; // nested calls become savepoints
}
interface AsyncExecutor {
  // run, get and all as above, returning promises
  tx<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T>; // use tx inside fn
}
```

The interfaces have the same shape as Laufzettel's, checked by a compile-time test, so a Laufzettel executor works unchanged. Because a synchronous and an asynchronous executor cannot be told apart by shape, a host passes its own as `database: { sync: e }` or `database: { async: e }`; driver objects are recognised directly.

**Dialect.** Whether an executor is synchronous or asynchronous says how it is called; the dialect says which SQL it speaks and so which schema is installed (`schema/<dialect>/`). They are independent. Statements are the same for both dialects (portable SQL, `?` placeholders), and only the migrations differ. A custom executor may state its dialect: `database: { sync: e, dialect: 'postgres' }` or `database: { async: e, dialect: 'sqlite' }`. Without `dialect` the default is `sqlite` for `sync` and `postgres` for `async`, and driver objects (`node:sqlite`, better-sqlite3, `pg`) are detected as before. `dialect` is `'sqlite'` or `'postgres'`; any other value, and a `dialect` given with a driver object (which has its own), is refused at startup with `invalid_config` and `setting: 'database'`.

A synchronous PostgreSQL executor (for example a host's bridge over a blocking client) behaves like the asynchronous one, minus the promises:

- it accepts `?` placeholders in `sql` and rewrites them to `$1` to `$n` itself, leaving `?` inside quoted strings, quoted identifiers and comments alone (the asynchronous `pg` executor does the same);
- `run` returns `{ changes }` with the number of rows affected (`rowCount`); `get` the first row or `undefined`; `all` the rows, each an object keyed by column name;
- BIGINT columns come back as a number when the value is a safe integer and as a bigint otherwise (not as a string), and `bytea` as a `Uint8Array` or `Buffer`; the store also accepts numeric strings;
- `tx(fn)` runs `fn` in one transaction (`BEGIN`, then `COMMIT`, or `ROLLBACK` when `fn` throws) on a single connection, and nested calls become savepoints; every statement `fn` runs must use that connection. A statement outside `tx` may run on any connection;
- a failed statement throws, and a missing table carries SQLSTATE `42P01` as `code`, which the migrator relies on.
- parameters are numbers, strings, `null`, bigints and `Uint8Array`; a `Uint8Array` goes in as `bytea` (with node-postgres, convert it to a `Buffer` first).

A synchronous executor blocks the host's thread for every statement, including the jobs that `jobs: 'auto'` runs; that is the host's trade-off to make.

| SDK | Hooks into | Dashboard | Order |
| --- | --- | --- | --- |
| TypeScript | Core plus Fastify, Express, Hono, Next.js, React Router, Node and web adapters | Web component at `basePath` | 1 |
| Python | ASGI middleware for NiceGUI and FastAPI; `track()` and a page hook for Streamlit | Native NiceGUI `ui.echart` and a Streamlit component | 2 |
| Go | `net/http` middleware; chi, echo and gin adapters | Web component | 3 |
| Rust | `tower` layer for Axum and Loco | Web component | 4 |

## Consumers

All consumers read through the query layer, so the dashboard, an AI assistant and an export see exactly the same, profile-limited numbers.

- **Dashboard web component** `<zaehlwerk-dashboard>`: one prebuilt bundle of under 70 kB gzip (Lit with its own small SVG charts, decision 0006) shipped inside every SDK and served under `basePath`, or embedded in any page. Sections: overview, pages, events (with allow-listed props and an optional funnel), sources, devices and countries where the profile allows them, and the access log where the profile keeps one and the person has `audit` rights; grouping pages by module and an "unused" section follow once the query layer supports them (open questions below). One filter row (period, comparison with the previous period, one-value filters) scopes everything. Controls are built from the meta endpoint, so the profile's limits and the person's rights are never exceeded, and the dashboard never computes numbers from visible rows. Hidden numbers are never shown as zero: they read `< k` or "hidden", charts leave a hatched gap, and every one explains why; partial cells are marked; an overdue day close is a warning. Accessible to WCAG 2.2 AA (keyboard-navigable charts, a table for every chart, no meaning in colour alone), responsive to its own width down to phone width, light and dark, themed through `--zw-*` CSS variables so it matches the host (Steward maps them to Mantine's); German, English, French, Spanish, Italian and Dutch (numbers and dates through `Intl` for the locale; the French, Spanish, Italian and Dutch texts use the formal register and need a native speaker's review before release). A host page that has its own title sets `no-heading`: the component then draws no heading and names its landmark from the host's `aria-labelledby` or `aria-label`, else the localised default. The design is `docs/design/dashboard.md`.
- **Native Python charts** for NiceGUI and Streamlit, drawn from the same query function, so an in-process dashboard needs no web component.
- **MCP server** with read-only tools `zw_meta` and `zw_stats`, mapped one to one onto the query API: an assistant can ask what a person with `view` rights can ask, and nothing more.
- **AI features** on top of the MCP tools, all working on aggregates only and able to run on a local model: a weekly digest in plain language, explanations of unusual changes ("views of `/monitors` down 40 %, all from one referrer"), and a separate count of traffic from known AI crawlers and agents.
- **Exports**: CSV of any answer, and the compliance documents described under the privacy profiles.

## Conformance and Steward acceptance

Every SDK passes the same scenario files: fixed events go in, and the expected stored rows and query answers come out, per profile; privacy scenarios also scan the whole database afterwards for anything that must not be there.

| ID | Scenario | Expected |
| --- | --- | --- |
| Z01 | Same events through each SDK | Identical rollups and answers |
| Z02 | Request to `/processes/4711` | Stored as `/processes/:id` |
| Z03 | `internal-betrvg`, then scan every table | No IP, user agent, user id or raw URL anywhere |
| Z04 | Hourly question under `internal-betrvg` | Refused `not_allowed_by_profile` |
| Z05 | Breakdown with one group of 3 users, k = 5; and a question with `kind` | That cell and the next smallest suppressed, for `kind` as for any dimension; under `internal-betrvg` both rows are left out and cannot be derived from the total |
| Z06 | Same visitor on two days | Counted as 2 visitor-days, not linkable |
| Z07 | Day close | Salt deleted, raw events purged as the profile says |
| Z08 | Rollup job crashes and repeats | Same rows, no double counts |
| Z09 | Prop not on the allow-list | Dropped at ingestion |
| Z10 | Beacon with a raw path, an id, an email or a route not on the allow-list, under `internal-betrvg`; then scan every table | Rejected and counted; nothing of it stored |
| Z11 | API call, prefetch, `HEAD`, 404, catch-all route and an HTML page; and `views: 'none'` | Only the HTML page is a view, and none with `'none'` |
| Z12 | Configuration that weakens the profile (k below its floor, `identify` under `public-site`, collector without `routes` under `internal-betrvg`) | Startup stops naming the setting |
| Z13 | Day close missed with `jobs: 'manual'`, then one request | Day close runs, `onWarning` is called, meta reports it |
| Z14 | A beacon that carries a time | Dropped as `malformed`; the collector dates views by its own clock |
| Z22 | A same-day funnel under `product`, `public-site` and a custom profile on `internal-betrvg`, with a step whose drop-off from the step before is below k; funnels under `internal-betrvg` itself | Steps counted at day close, also where hashes are deleted then; that step suppressed; under `public-site` funnels start only with k raised to 5; `internal-betrvg` refuses funnels at startup and answers goals |
| Z23 | Entry pages and single-page visitors under `product`, `public-site` and a custom profile on `internal-betrvg` with hour resolution, with an entry route whose difference to its route's visitors is below k and a first hour with two routes; entry pages under `internal-betrvg` itself | Entry routes and single-page visitors counted at day close, also where hashes are deleted then; two routes in the first hour counted under `''`; that entry route suppressed; under `public-site` entry pages start only with k raised to 5; `internal-betrvg` refuses them at startup |

Z11 has two files: `Z11-views.yaml` (the default `views: 'html'`) and `Z11-views-none.yaml` (`views: 'none'`, where the beacon records the page). Its `view` steps may set a response `content_type` and `prefetch`; the Fastify adapter's test serves each step from a real Fastify route with `fastify.inject`.

**Steward acceptance.** Steward runs Zählwerk under `internal-betrvg` and can answer these questions for its maintainers and administrators, with server-side events and, for its single-page app, `views: 'none'` and the React Router `<Pageview />`, with its routes listed in `collector.routes`:

- Which modules are used: views by route template, grouped by module.
- How runs start: `process.run_started` by trigger (manual, schedule, webhook, MCP).
- How far set-up gets: events for the getting-started steps (unlock, single sign-on, first platform, first process).
- Which features are never used: routes and events with zero counts over 90 days.

It must also work on both of Steward's databases (`node:sqlite` and the PostgreSQL bridge), write every analytics query into Steward's audit chain, leave the engine contract tests and golden hashes untouched, and come with an update to Steward's privacy documentation and a generated works-agreement annex.

## Milestones and open questions

Steward gets analytics in M1, Python dashboards follow in M2. Gates are test results, not dates.

| Phase | Scope | Gate to the next phase |
| --- | --- | --- |
| **M1 · Core and TypeScript** (current) – Steward as first user | Spec and scenarios Z01–Z13 · TypeScript core, `createZaehlwerk()`, own database layer and job runner · Fastify, Express, Hono, Next.js, React Router, Node and web adapters, browser beacon · three privacy profiles · query layer, dashboard · optional Laufzettel integration | Steward's questions answered; Z01–Z13 green in TypeScript |
| **M2 · Python** – in-process dashboards | ASGI middleware, NiceGUI · Streamlit tracking and charts · compliance documents · MCP server, weekly digest | Same answers from Python as from TypeScript |
| **M3 · Go, Rust and more** – beyond the first stacks | Go and Rust SDKs · platform mode, Plausible or Umami adapters · A/B tests via OpenFeature | – |

**Open questions**

- [ ] k = 5 as the floor for `internal-betrvg`, or 10 for small teams? Deferred (#1): the floor stays 5 and `spec/profiles.yaml` lets a host raise k, so a works agreement can require 10 without a spec change; whether 10 should be the default is still open.
- [x] Where does `internal-betrvg` hold the day's visitor hashes until day close? Decided: in the database, on the raw events, deleted with them and the salt at day close. Memory only would count a person twice after a restart or with several processes, which weakens k.
- [x] Which k rule applies to a cell that spans several days? Decided (#5): every day on its own; see "Day-cells" under the query layer.
- [ ] The profiles keep the UTM source, but the event model has no field for it.
- [x] Browser script in M1 for single-page apps such as Steward, or server-side only until M3? Decided (#23): in M1, limited to the cookieless beacon (decision 0005).
- [x] Name and home of the shared adapter package? Decided (#23): none for now. Zählwerk defines executor interfaces with the same shape as Laufzettel's, so either library's executors work in the other (decision 0004).
- [x] Should `product` allow same-day funnels, using the daily hash across steps? Decided (#113): yes, in `product` and `public-site` from k = 5 (`funnels` in `spec/profiles.yaml`), linked only within one UTC day and suppressed with a gap rule across all goals and funnels (decision 0015). `internal-betrvg` refuses them: linking an employee's steps within a day is for a works agreement to allow, through a custom profile.
- [x] Dashboard charts: uPlot (small) or ECharts (also native in NiceGUI and Streamlit)? Decided (#36): neither; own SVG marks and HTML bar tables in the web component, native charts in Python (decision 0006).
- [x] "Unused" needs known names: should meta list the known routes and event names? Decided (#29): yes, built from configuration on each request (the adapter's route table, `collector.routes`, the event names in `props` and the `events` setting); nothing is stored.
- [x] Module grouping: should the query layer accept a route-prefix dimension? Decided (#29): yes, a `module` dimension at the depth set in `modules`, stored by day close and checked for k like any other (#44).
- [x] Should meta report the caller's rights and the profile's access-log settings (`rights`, `access_log`, `access_log_exportable`)? Decided (#29): yes; the server still checks every request (for #7).

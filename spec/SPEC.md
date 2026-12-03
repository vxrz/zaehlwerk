# Zählwerk – Specification v0

Status: draft v0 · 2026-12-02 · Arvid

## Purpose and scope

Zählwerk adds usage analytics to an existing application as a library: events are stored in the application's own SQLite or PostgreSQL database and shown to its administrators in a built-in dashboard. Privacy is a configuration profile enforced in the query layer, so one setting decides what can be collected and what can be seen. TypeScript comes first, with Steward as the acceptance case; Python, Go and Rust follow from the same spec.

**Goals**

- Drop-in: a middleware, a `track()` call and a mounted dashboard, no separate service.
- Server-side first: most products need no browser script at all.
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

- `view`: a page or screen was served or shown. Recorded by the middleware with the **route template** (`/processes/:id`, never `/processes/4711`), or by the optional browser script on a client-side route change. Templates use `:name` parameters whatever the framework's own syntax is. A request that matched no route is not recorded.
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

**Legal framing** (design intent, not legal advice; each installation should have its data protection officer review it once)

- **TDDDG § 25.** Storing or reading information on a user's device needs consent unless it is strictly necessary. No profile stores anything on the device. The optional browser script sends only the route and the referrer, which every request carries anyway; whether reading even that counts as access is debated, so server-side tracking is the default.
- **GDPR.** IP addresses and user agents are personal data. They are processed only in memory at ingestion, to compute the daily hash and the country, and never stored. The intended basis is legitimate interest (Art. 6(1)(f)), with the retention limits above.
- **BetrVG § 87(1) No. 6.** A system that could monitor employees' behaviour or performance needs the works council's co-determination. `internal-betrvg` stores no user id, shows nothing below five users, and answers per day only, so working hours or individual habits cannot be read from it.
- **Generated documents.** For each installation Zählwerk can produce an entry for the record of processing activities, a description of the technical and organisational measures, and a draft annex for a works agreement, all from the active profile.

## Storage, rollups and retention

Raw events are short-lived; what stays are hourly and daily aggregates, computed by idempotent jobs that run as Laufzettel workflows inside the host's process.

| Table | Holds | Lifetime |
| --- | --- | --- |
| `zw_events` | Raw events after ingestion rules | Per profile: 30 days, or until day close |
| `zw_salt` | The current day's salt | Deleted at day close |
| `zw_rollup_hour` | Counts per hour by name, route, referrer host, country, device | Not in `internal-betrvg`; configurable, default 13 months |
| `zw_rollup_day` | The same per day, plus distinct visitors of that day | Configurable, default 25 months |
| `zw_access_log` | Who asked which question, when | Per host policy |

**Jobs (Laufzettel workflows, policy `retry`)**

1. `zw.rollup`: every hour; one step per closed hour, keyed `hour/2026-12-02T10`, written as an upsert so a repeat changes nothing.
2. `zw.day-close`: after midnight UTC; daily rollup with distinct visitors, salt deleted, raw events purged where the profile says so.
3. `zw.retention`: daily; deletes rollups older than their configured lifetime.

**Distinct visitors** are exact within one day only. Across days the dashboard shows *visitor-days* (the sum of daily distinct visitors) and labels it that way, because the daily salt makes people unlinkable on purpose.

SQLite is the default store, PostgreSQL the shared one, both through the same adapter layer as Laufzettel; DuckDB is an option for large volumes later.

## Query layer and API

Every reader (dashboard, API, MCP server, exports) goes through one query function, and the profile's rules are applied there, so no consumer can ask for more than the profile allows.

**A question** names metrics (`events`, `visitors`, `visitor_days`), at most two dimensions (`name`, `route`, `referrer_host`, `country`, `device`, or a whitelisted prop), filters, a period and a granularity.

**Rules applied to every answer**

- Dimensions and granularity the profile does not allow are refused with `not_allowed_by_profile`; nothing is silently widened.
- **k-anonymity:** a cell with fewer than k distinct visitors is suppressed: the answer gives no value for it and lists it as suppressed, and displays show it as `< k`. When one cell in a breakdown is suppressed, the next smallest is suppressed too, so the hidden value cannot be recovered by subtracting the others from the total.
- Time buckets never go below the profile's resolution.
- Each answer carries the profile name and the list of suppressed cells, so a consumer can say why a number is missing.

**Day-cells.** Distinct visitors are exact only within one UTC day, so k is checked on *day-cells*: one day and one combination of the values of the dimensions a question groups by. Those are its dimensions plus every filtered dimension, where `route` stands for `kind` = `view` and `name`; at most four. The day-close job stores events and distinct visitors for every such combination of up to four dimensions the profile allows. Questions that need more are refused with `invalid_question`, and so are filters with more than one value.

- On each day, a day-cell with fewer than k distinct visitors is suppressed (`below_k`). Then, on that day, in every line of the day's breakdown by all the grouped dimensions (all cells together and, along each dimension, the cells that share the values of all the others: with two dimensions, each row and each column), if exactly one cell is suppressed, the smallest other cell (fewest visitors, then fewest events, then lowest values, compared member by member, the members taken in byte-sorted order and each value compared as UTF-8 bytes) is suppressed too (`complementary`), until no line has exactly one.
- Filters pick cells only after suppression: a filtered dimension is part of the breakdown, so a question with a filter gets the same cells as the question that has that dimension instead of the filter. `[route]` filtered on `device` = `mobile` is the `mobile` slice of the `route` × `device` table, whose suppression may differ from the plain `[route]` table. A filter cannot reveal a cell its breakdown hides.
- A cell spanning several days adds up only its day-cells that were not suppressed. If all were, it is suppressed (`below_k` if any of them was below k, else `complementary`); if some were, it is listed as `partial`, because its numbers leave those days out.
- `visitors` is answered only for buckets of one day (granularity `day`, or a one-day period without granularity); across days the metric is `visitor_days`, the sum of the daily distinct counts.
- Hour buckets exist only where the profile keeps hourly rollups and answer `events` only. An hour cell is suppressed when its day-cell is, and complementary suppression applies within each hour.
- Answers cover closed hours (hourly rollups) and closed days (daily rollups); the current day appears after day close.
- Known limit: suppression is consistent within one grouping. Across groupings (a total, a breakdown and its margins, or a breakdown and the same breakdown with a filter added) a reader can still learn the sum of the hidden cells, and in some cases a hidden cell exactly. k is the main protection; a host that needs more raises it.

**Access log.** Every question is recorded with the actor, the time and its shape (not its answer) in `zw_access_log`, and handed to a host hook, so Steward can write it into its own audit chain.

**HTTP API** (mounted by the SDK under a configurable prefix)

| Endpoint | Returns |
| --- | --- |
| `GET /zw/api/v1/meta` | Active profile, allowed dimensions and granularities, k, retention |
| `GET /zw/api/v1/stats?metrics=events,visitors&dimension=route&period=30d&granularity=day` | Series or breakdown with suppression markers |
| `GET /zw/api/v1/access-log` | The access log, for admins and for the works council's review |

Rights come from the host through `authorize(request, action)` with the actions `view`, `admin` and `audit`.

## SDK integration

Each SDK is a middleware, a `track()` function, the query API and the mounted dashboard; storage goes through the same adapter layer as Laufzettel, so a host that runs both configures its database once.

**TypeScript (first)**

```ts
import { zaehlwerk } from 'zaehlwerk/fastify';
import { sqliteSync } from 'laufzettel/store'; // shared with Laufzettel; a separate @werk/sql package comes later

await app.register(zaehlwerk, {
  profile: 'internal-betrvg',
  store: sqliteSync(db),
  jobs: lz, // a Laufzettel instance runs rollups and retention
  props: { 'process.run_started': ['trigger'] }, // allow-list per event
  authorize: (req, action) => req.user?.roles.includes(action === 'view' ? 'auditor' : 'admin'),
  onAccess: (entry) => audit({ action: 'analytics.queried', details: entry }),
  dashboard: { path: '/admin/analytics' },
});

app.zw.track('process.run_started', { trigger: 'schedule' });
```

The Fastify plugin takes the route template from Fastify's route options in an `onResponse` hook, so `/api/processes/:id` is recorded and the id never is.

| SDK | Hooks into | Dashboard | Order |
| --- | --- | --- | --- |
| TypeScript | Fastify plugin; Express and Hono adapters later | Web component at a mounted path | 1 |
| Python | ASGI middleware for NiceGUI and FastAPI; `track()` and a page hook for Streamlit | Native NiceGUI `ui.echart` and a Streamlit component | 2 |
| Go | `net/http` middleware; chi, echo and gin adapters | Web component | 3 |
| Rust | `tower` layer for Axum and Loco | Web component | 4 |

**Adapter layer.** Synchronous (`node:sqlite`, better-sqlite3, Steward's `db()`) and async (`pg`, Go `database/sql`) executors with the same statement format; SQL with `?` placeholders, no stored procedures, additive named migrations.

## Consumers

All consumers read through the query layer, so the dashboard, an AI assistant and an export see exactly the same, profile-limited numbers.

- **Dashboard web component** `<zaehlwerk-dashboard>`: one prebuilt bundle (Lit with uPlot) shipped inside every SDK and served at the mounted path. Overview, views by route, events by name, referrers, devices; every chart shows its suppressed cells and the active profile. Themed through CSS variables so it matches the host; German and English.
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
| Z05 | Breakdown with one group of 3 users, k = 5 | That cell and the next smallest suppressed |
| Z06 | Same visitor on two days | Counted as 2 visitor-days, not linkable |
| Z07 | Day close | Salt deleted, raw events purged as the profile says |
| Z08 | Rollup job crashes and repeats | Same rows, no double counts |
| Z09 | Prop not on the allow-list | Dropped at ingestion |

**Steward acceptance.** Steward runs Zählwerk under `internal-betrvg` and can answer these questions for its maintainers and administrators, without a browser script:

- Which modules are used: views by route template, grouped by module.
- How runs start: `process.run_started` by trigger (manual, schedule, webhook, MCP).
- How far set-up gets: events for the getting-started steps (unlock, single sign-on, first platform, first process).
- Which features are never used: routes and events with zero counts over 90 days.

It must also work on both of Steward's databases (`node:sqlite` and the PostgreSQL bridge), write every analytics query into Steward's audit chain, leave the engine contract tests and golden hashes untouched, and come with an update to Steward's privacy documentation and a generated works-agreement annex.

## Milestones and open questions

Steward gets analytics in M1, Python dashboards follow in M2. M1 depends on Laufzettel's M1 for the rollup jobs. Gates are test results, not dates.

| Phase | Scope | Gate to the next phase |
| --- | --- | --- |
| **M1 · Core and TypeScript** (current) – Steward as first user | Spec and scenarios Z01–Z09 · TypeScript SDK and Fastify plugin · three privacy profiles · query layer, dashboard · rollups on Laufzettel | Steward's questions answered; Z01–Z09 green in TypeScript |
| **M2 · Python** – in-process dashboards | ASGI middleware, NiceGUI · Streamlit tracking and charts · compliance documents · MCP server, weekly digest | Same answers from Python as from TypeScript |
| **M3 · Go, Rust and more** – beyond the first stacks | Go and Rust SDKs · browser script for single-page apps · platform mode, adapters · A/B tests via OpenFeature | – |

**Open questions**

- [ ] k = 5 as the floor for `internal-betrvg`, or 10 for small teams? Deferred (#1): the floor stays 5 and `spec/profiles.yaml` lets a host raise k, so a works agreement can require 10 without a spec change; whether 10 should be the default is still open.
- [x] Where does `internal-betrvg` hold the day's visitor hashes until day close? Decided: in the database, on the raw events, deleted with them and the salt at day close. Memory only would count a person twice after a restart or with several processes, which weakens k.
- [x] Which k rule applies to a cell that spans several days? Decided (#5): every day on its own; see "Day-cells" under the query layer.
- [ ] The profiles keep the UTM source, but the event model has no field for it.
- [ ] Browser script in M1 for single-page apps such as Steward, or server-side only until M3?
- [ ] Name and home of the shared adapter package (`@werk/sql` is a placeholder). M1 imports it from `laufzettel/store`; the extraction comes later, once a second language needs it.
- [ ] Should `product` allow same-day funnels, using the daily hash across steps?
- [ ] Dashboard charts: uPlot (small) or ECharts (also native in NiceGUI and Streamlit)?

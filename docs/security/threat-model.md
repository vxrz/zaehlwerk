# Threat model

What Zählwerk protects, from whom, and which control does it. Every
control named here exists in this repository and links to its code and
to a test; a threat with no control is listed under [Open](#open), not
given a control it does not have. Behaviour is defined in
[`spec/SPEC.md`](../../spec/SPEC.md); this document only maps threats to
it. Report a vulnerability as described in [`SECURITY.md`](../../SECURITY.md).

Test names below are the `it(...)` titles in the named test file. Source
and test files are under `ts/packages/zaehlwerk/src/` (the TypeScript
SDK, the only one so far) unless a link says otherwise.

## Scope

In scope: the library inside the host process, its tables in the host's
database, the HTTP handler (API, collector, dashboard) and the release
pipeline. Out of scope: the host application itself, its
authentication, the network and TLS, the database server and its
backups, and the operating system. The host's `authorize`, `identify`,
database access and proxy set-up are trusted; where a control depends on
them, the table says so.

## Assets

| Asset | Why it matters | Where it lives |
| --- | --- | --- |
| A1 Personal data of the people who use the host: IP address, user agent, user id, raw URL | The reason the library exists; the profile says what may be stored | Read once at ingestion; not stored where the profile forbids it |
| A2 Visitor hash and the daily salt | A hash with a known salt links one person's events within a day | `zw_events`, `zw_salt`; deleted at day close |
| A3 Raw events (route template, name, allow-listed props) | Behaviour of identifiable days, until day close | `zw_events` |
| A4 Rollups | The statistics the dashboard shows; safe only through the query layer | `zw_rollup_hour`, `zw_rollup_day` |
| A5 Access log | Who asked which question; evidence for a works council | `zw_access_log`, host hook `onAccess` |
| A6 Profile configuration | Decides what A1 to A4 may be; weakening it silently is a privacy breach | Configuration, [`spec/profiles.yaml`](../../spec/profiles.yaml) |
| A7 The published package | What hosts install and run | npm, GitHub Release |

## Actors

| Actor | Can | Trust |
| --- | --- | --- |
| Visitor | Use the host's pages; send requests, also forged ones | None |
| Attacker on the internet | Send anything to the public paths, notably the collector | None |
| Dashboard reader | Read statistics with `view`; the access log with `audit` or `admin` | Limited to their rights; may be curious about individuals (employees) |
| Host developer or administrator | Configure Zählwerk, write `authorize`, read the database | Trusted, but mistakes are likely and the library should make them hard |
| Database operator | Read every table | Outside the model, see [Open](#open) |
| Maintainer and the release workflow | Publish a version | Trusted, constrained by the pipeline |

## Trust boundaries

1. **Browser to host**: the collector (`POST <basePath>/collect`) and the
   static dashboard files are reachable by anyone who can load a page.
2. **Host to Zählwerk**: the host passes requests, `authorize`,
   `identify` and the configuration; the profile limits what the
   configuration may do.
3. **Zählwerk to database**: all SQL goes through one store.
4. **Dashboard readers to data**: every statistic goes through the query
   layer; the HTTP API is the only reader.
5. **Maintainer to package user**: the release pipeline.

## Threats and controls

Status: **Controlled** means a control exists and a test covers it;
**Partly** means the control reduces the threat and the rest is in
[Open](#open).

### 1. Browser to host (collector and static files)

| # | Threat | Control | Test | Status |
| --- | --- | --- | --- | --- |
| 1.1 | A forged beacon carries an identifier in the route (`/u/4711`, an email, a query) and so gets personal data into the database | `isRouteTemplate` rejects raw values, queries, `@` and `%`; `collector.routes` accepts only known templates, and under `internal-betrvg` the collector cannot start without it ([`core/collect.ts`](../../ts/packages/zaehlwerk/src/core/collect.ts), [`core/config.ts`](../../ts/packages/zaehlwerk/src/core/config.ts)) | [`core/collect.test.ts`](../../ts/packages/zaehlwerk/src/core/collect.test.ts) (route validation; "drops invalid and unknown routes before storage and counts them"), [`core/config.test.ts`](../../ts/packages/zaehlwerk/src/core/config.test.ts), scenarios [Z10](../../spec/scenarios/Z10-collector.internal-betrvg.yaml) and [Z12](../../spec/scenarios/Z12-config-refused.internal-betrvg.yaml) | Partly: a name used as a segment (`/u/jdoe`) looks like a template, O3 |
| 1.2 | A beacon smuggles a time, a user id or other fields | `parseBeacon` accepts only `route` and `referrer`; the collector dates the view itself | `core/collect.test.ts` ("parses only { route, referrer }"), scenario [Z14](../../spec/scenarios/Z14-no-browser-time.yaml) | Controlled |
| 1.3 | A page of another origin makes visitors' browsers send beacons | `originOf` accepts the same origin or an allow-list (`collector.origins`) and answers `403 forbidden_origin` otherwise | `core/collect.test.ts` ("decides same-origin by Sec-Fetch-Site, else by host, also behind a proxy", "accepts the same origin, refuses others unless allow-listed (CORS)") | Partly: a non-browser client sends no `Origin` and passes, O4 |
| 1.4 | A flood of beacons exhausts the database or memory | Body limit (`readLimited`, 413), content-type check (415), per-address and per-key rate limit (429), at most 10,000 tracked addresses ([`core/collect.ts`](../../ts/packages/zaehlwerk/src/core/collect.ts)) | `core/collect.test.ts` ("answers 405, 415 and 413 for the wrong method, type or size", "rate-limits per client address", "keeps at most maxKeys windows, the oldest giving way", "reads a body without Content-Length only up to the limit") | Partly: the limit is per process and one address can use up a shared bucket, O5 |
| 1.5 | A forged `X-Forwarded-For` hides the sender or frames another address | The header is ignored without `trustProxy`; with it the client is counted from the end of the chain ([`core/request.ts`](../../ts/packages/zaehlwerk/src/core/request.ts)) | [`core/request.test.ts`](../../ts/packages/zaehlwerk/src/core/request.test.ts) ("ignores X-Forwarded-For without trustProxy", "counts hops from the end of the chain", "skips listed proxies from the end") | Controlled, given a correct `trustProxy` |
| 1.6 | Bots and monitors fill the statistics | `isBot` and `isView` skip known bots, prefetches, non-GET and non-2xx requests | `core/request.test.ts` ("knows common bots and HTTP clients", "skips other methods, statuses, prefetches and non-HTML responses") | Partly: user agents can be faked, O6 |
| 1.7 | A request's address or user agent is stored | Both are read once at ingestion and hashed or dropped ([`ingest/ingest.ts`](../../ts/packages/zaehlwerk/src/ingest/ingest.ts)) | [`ingest/ingest.test.ts`](../../ts/packages/zaehlwerk/src/ingest/ingest.test.ts) ("never leaks ip, user agent, user id, raw path or referrer"), [`store/store.test.ts`](../../ts/packages/zaehlwerk/src/store/store.test.ts) ("works end to end and stores no identifying value"), scenario [Z03](../../spec/scenarios/Z03-betrvg-scan.yaml) | Controlled |
| 1.8 | Script injection or framing of the dashboard page (XSS, clickjacking, data sent elsewhere) | The page has no inline script or style and is sent with a strict `content-security-policy`, `x-content-type-options: nosniff`, `referrer-policy: no-referrer` and `frame-ancestors 'self'`; the title is HTML-escaped ([`core/dashboard.ts`](../../ts/packages/zaehlwerk/src/core/dashboard.ts)) | [`core/dashboard.test.ts`](../../ts/packages/zaehlwerk/src/core/dashboard.test.ts) ("serves the page under basePath with strict headers", "has no inline script, style or handler, and only relative URLs", "escapes all five HTML characters"); "raises no securitypolicyviolation under the policy the core serves" in [`ts/packages/dashboard/src/frame.browser.test.ts`](../../ts/packages/dashboard/src/frame.browser.test.ts) | Controlled |
| 1.9 | A configured theme injects CSS or markup | Theme keys must be `--zw-` names and values are restricted; startup stops with `invalid_config` otherwise ([`core/config.ts`](../../ts/packages/zaehlwerk/src/core/config.ts)) | `core/config.test.ts` (the `dashboard.theme` cases), `core/dashboard.test.ts` ("serves configured variables as CSS and links them from the page") | Controlled |

### 2. Host to Zählwerk (configuration and identity)

| # | Threat | Control | Test | Status |
| --- | --- | --- | --- | --- |
| 2.1 | A host weakens the profile by mistake (k below the minimum, no access log, raw events kept longer, country lookup, collector without allow-list) | Privacy rules live in [`spec/profiles.yaml`](../../spec/profiles.yaml); the configuration is checked at startup and refused with `invalid_config` naming the setting ([`core/config.ts`](../../ts/packages/zaehlwerk/src/core/config.ts), [`profiles.ts`](../../ts/packages/zaehlwerk/src/profiles.ts)) | `core/config.test.ts`, [`core/custom-profile.test.ts`](../../ts/packages/zaehlwerk/src/core/custom-profile.test.ts), [`profiles.test.ts`](../../ts/packages/zaehlwerk/src/profiles.test.ts), [`query/ask.test.ts`](../../ts/packages/zaehlwerk/src/query/ask.test.ts) ("refuses a k below the profile minimum", "refuses to turn off a required access log"), scenario [Z12](../../spec/scenarios/Z12-config-refused.internal-betrvg.yaml) | Controlled for what the profile covers; a custom profile may be weaker by design, and the compliance description states the active settings ([`compliance/describe.ts`](../../ts/packages/zaehlwerk/src/compliance/describe.ts)) |
| 2.2 | The HTTP API is exposed without access control | `authorize` defaults to deny, is checked before anything is read or validated, and an `authorize` that throws gives `500 internal` without detail ([`core/http.ts`](../../ts/packages/zaehlwerk/src/core/http.ts)) | [`core/zaehlwerk.test.ts`](../../ts/packages/zaehlwerk/src/core/zaehlwerk.test.ts) ("denies the HTTP API until the host configures authorize"), [`core/http.test.ts`](../../ts/packages/zaehlwerk/src/core/http.test.ts) ("checks authorization first, and the rights per endpoint", "answers 500 without detail when authorize throws or rejects") | Controlled; the host's own `authorize` is trusted, O7 |
| 2.3 | Personal data enters through event props | Props are filtered against the allow-list and by value type; unlisted keys are dropped at ingestion ([`ingest/props.ts`](../../ts/packages/zaehlwerk/src/ingest/props.ts)) | `ingest/ingest.test.ts` ("filters props by allow-list and value type"), scenarios [Z03](../../spec/scenarios/Z03-betrvg-scan.yaml), [Z09](../../spec/scenarios/Z09-props-allow-list.yaml), [Z15](../../spec/scenarios/Z15-no-person.yaml) | Partly: an allow-listed key can still carry a personal value, O8 |
| 2.4 | A visitor hash is linkable across days | The salt is random per UTC day and deleted at day close; a salt is never created for a closed day ([`ingest/hash.ts`](../../ts/packages/zaehlwerk/src/ingest/hash.ts), [`store/store.ts`](../../ts/packages/zaehlwerk/src/store/store.ts), [`jobs/day-close.ts`](../../ts/packages/zaehlwerk/src/jobs/day-close.ts)) | `ingest/ingest.test.ts` ("is stable within a UTC day and differs across days"), `store/store.test.ts` ("never creates a salt for a closed day"), [`jobs/day-close.test.ts`](../../ts/packages/zaehlwerk/src/jobs/day-close.test.ts) ("leaves no visitor hash or salt under internal-betrvg (scan)"), scenario [Z07](../../spec/scenarios/Z07-day-close.internal-betrvg.yaml) | Controlled |
| 2.5 | Day close does not run, so salts and raw events outlive their day | Any request that finds day close overdue starts it under the job leases; the overdue state is reported through `onWarning`, `/meta` and the dashboard ([`core/zaehlwerk.ts`](../../ts/packages/zaehlwerk/src/core/zaehlwerk.ts), [`jobs/runner.ts`](../../ts/packages/zaehlwerk/src/jobs/runner.ts)) | `core/zaehlwerk.test.ts` ("a request starts an overdue day close in the background (Z13)"), scenario [Z13](../../spec/scenarios/Z13-day-close-overdue.yaml) | Partly: an app with no traffic and no scheduler, O9 |

### 3. Zählwerk to database

| # | Threat | Control | Test | Status |
| --- | --- | --- | --- | --- |
| 3.1 | SQL injection through event names, routes, props or question parameters | Statements in the store are fixed text with `?` placeholders; the only interpolated value is the table prefix, which must match `[a-z0-9_]{1,16}` ([`store/store.ts`](../../ts/packages/zaehlwerk/src/store/store.ts), [`db/prefix.ts`](../../ts/packages/zaehlwerk/src/db/prefix.ts)) | `store/store.test.ts` ("rejects an invalid prefix", "insertEvent round-trips all columns", "works with a custom prefix and keeps prefixes apart") | Controlled, but no test sends hostile values, O10 |
| 3.2 | Stored data outlives the profile's retention | `zw.retention` deletes rollups past their lifetime; day close purges raw events where the profile says so ([`jobs/retention.ts`](../../ts/packages/zaehlwerk/src/jobs/retention.ts), `jobs/day-close.ts`) | [`jobs/jobs.test.ts`](../../ts/packages/zaehlwerk/src/jobs/jobs.test.ts), `jobs/day-close.test.ts` ("purges raw events and visitor hashes under internal-betrvg (Z07)", "never recomputes a closed day; late arrivals are purged uncounted") | Controlled inside the database; copies outside it are not covered, O1 |
| 3.3 | Two processes corrupt a rollup or bring a deleted salt back | Idempotent jobs with leases; a new salt takes the row lock on the day-close marker | `jobs/day-close.test.ts` ("two concurrent runs give the same rows as one"), `store/store.test.ts` ("a salt asked for while day close runs waits for it and is not created") | Controlled |

### 4. Dashboard readers to data (query layer)

| # | Threat | Control | Test | Status |
| --- | --- | --- | --- | --- |
| 4.1 | A reader asks for more than the profile allows (a forbidden dimension, finer time) | One query function applies the profile; refusals are `not_allowed_by_profile` and nothing is widened silently; the HTTP handler reads statistics only through it ([`query/ask.ts`](../../ts/packages/zaehlwerk/src/query/ask.ts), `core/http.ts`) | `query/ask.test.ts`, `core/http.test.ts` ("stats maps parameters onto a question and answers through ask", "stats refuses what the profile forbids and malformed input"), scenarios [Z01](../../spec/scenarios/Z01-same-events.internal-betrvg.yaml), [Z04](../../spec/scenarios/Z04-hourly-question.internal-betrvg.yaml) | Controlled |
| 4.2 | A reader singles out a person from a small group | k-anonymity on day-cells, complementary suppression, and under `internal-betrvg` rows below k are left out of the answer ([`query/suppress.ts`](../../ts/packages/zaehlwerk/src/query/suppress.ts)) | [`query/suppress.test.ts`](../../ts/packages/zaehlwerk/src/query/suppress.test.ts), `query/ask.test.ts` ("leaves suppressed rows out under internal-betrvg (Z05, decision 0007)"), scenarios [Z05](../../spec/scenarios/Z05-k-anonymity.internal-betrvg.yaml), [Z05-module](../../spec/scenarios/Z05-module.yaml), [Z05-tie-break](../../spec/scenarios/Z05-tie-break.internal-betrvg.yaml) | Partly: differencing across several questions, O2 |
| 4.3 | A reader links people across days through distinct counts | `visitors` is answered only within one day; across days only `visitor_days` | scenarios [Z06](../../spec/scenarios/Z06-visitor-days.yaml), `jobs/day-close.test.ts` ("Z06: visitor-days add up the distinct visitors of each day") | Controlled |
| 4.4 | A reader without rights reads statistics or the access log | `view` for meta and stats, `audit` or `admin` for the access log; denied is `403 forbidden` | `core/http.test.ts` ("checks authorization first, and the rights per endpoint") | Controlled |
| 4.5 | Questions go unrecorded, so misuse cannot be found | Every question and every access-log read is written to the access log and handed to `onAccess`, refusals too; where the log is required, a question gets no answer when it cannot be written | `query/ask.test.ts` ("logs every question, refused ones too, and hands it to onAccess", "gives no answer when the access log cannot be written"), `core/http.test.ts` ("serves the access log newest first with paging, and logs the read") | Partly: the log is in the database it protects, O11 |
| 4.6 | A spreadsheet runs a formula from an exported access log | CSV cells that start with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'`; the export exists only where the profile allows it (`csvCell` in `core/http.ts`) | `core/http.test.ts` ("exports CSV only where the profile says so, defusing formulas", "quotes per RFC 4180 and prefixes formula starters") | Controlled |
| 4.7 | Malformed or oversized parameters cause load or odd behaviour | Unknown or repeated parameters, bad values and periods over `maxPeriodDays` are `400 invalid_question` | `core/http.test.ts` ("stats refuses what the profile forbids and malformed input", "caps the period at maxPeriodDays for the API only") | Controlled |

### 5. Maintainer to package user (release pipeline)

No automated test covers the workflow. The controls are in
[`.github/workflows/release.yml`](../../.github/workflows/release.yml)
and in the repository settings that [`docs/RELEASING.md`](../RELEASING.md)
lists, and a release run exercises them.

| # | Threat | Control | Status |
| --- | --- | --- | --- |
| 5.1 | A stolen npm token publishes a malicious version | No npm token is stored: npm trusted publishing (OIDC), limited to this repository, workflow and the `npm` environment | Controlled by configuration (RELEASING.md, one-time set-up) |
| 5.2 | Users cannot tell where a package came from | `npm publish --provenance`; the `publish` job has `contents: read` and `id-token: write` only | Controlled |
| 5.3 | A release is made from an unchecked or foreign commit | The tag must match the package version and its commit must be on `main`; the full check runs first; version tags are protected by a ruleset | Controlled; the rulesets are repository settings, not code |
| 5.4 | A dependency's install script runs in the release | `npm ci --ignore-scripts` in both jobs; the package has no runtime dependencies | Partly: dev dependencies still build the package, O12 |
| 5.5 | Users cannot see what a release contains | A CycloneDX SBOM is attached to the GitHub Release; the `github-release` job has `contents: write` only | Controlled |

## Open

Threats without a control, or where the control stops short. None of
them is fixed here; each is a candidate for its own issue.

- **O1 Database operator and backups.** Anyone who can read the
  database reads raw events and, until day close, the salt and visitor
  hashes. Nothing is encrypted at rest, and backups or replicas keep
  data past the profile's retention.
- **O2 Differencing.** Suppression is consistent within one question.
  Across questions a reader can still learn the sum of hidden cells,
  and sometimes one cell (SPEC, "Day-cells", known limit). k is the main
  protection.
- **O3 Identifiers that look like templates.** A user name as a route
  segment passes the shape check. Only the `collector.routes` allow-list
  stops it, and it is required under `internal-betrvg` only.
- **O4 Non-browser clients and the collector.** A script sends no
  `Origin`, so the origin check does not stop it; the beacon is public
  by design.
- **O5 Rate-limit weaknesses.** The limit is in memory and per process,
  so several processes multiply it. Behind a proxy without `trustProxy`,
  or without `ctx.remoteAddress`, all clients share one bucket, and one
  sender can exhaust it for everyone.
- **O6 Count integrity.** Anyone can send valid beacons within the rate
  limit, and the bot filter trusts the user agent, so statistics can be
  inflated. They are not evidence.
- **O7 The host's `authorize` and `identify`.** A wrong `authorize`
  exposes the API; without `identify` or `ctx.actor` the actor in the
  access log is `anonymous`. The library cannot check either.
- **O8 Personal values in allowed props.** The allow-list limits keys
  and value types, not meaning; a host that allow-lists a key and puts a
  name in it stores that name.
- **O9 Day close with no traffic.** An app with no requests and no
  running scheduler keeps the last day's salt and raw events until the
  next request or job run. A host with `jobs: 'manual'` must call
  `runJobs()` daily.
- **O10 No hostile-value SQL test.** The statements are fixed text with
  placeholders, but no test sends injection strings through the store.
- **O11 The access log lives in the database it protects.** Whoever can
  write to the database can alter it. `onAccess` lets the host copy
  entries into its own audit chain; Zählwerk does not sign or chain
  them.
- **O12 Build-time dependencies.** The package has no runtime
  dependencies, but its build and the dashboard bundle use dev
  dependencies, vetted only by the lockfile, `npm ci --ignore-scripts`
  and Dependabot alerts (RELEASING.md).
- **O13 Dashboard rendering of data.** The dashboard renders values
  through Lit templates and the content security policy limits what a
  script could do, but no test feeds markup in as a route or event name.

# 5. Framework-agnostic core, thin adapters and a page-view beacon

- Date: 2026-12-03
- Issue: #23

## Context
The spec planned a Fastify plugin for M1, with Express and Hono later.
Zählwerk should drop into any Node application, including apps with a
separate frontend and backend, for example a Next.js frontend with a
Fastify backend, or Steward. Two problems follow:
- Each framework needs a different integration, and the router knows the
  route template.
- In a separate-frontend app, page views happen in the browser, and the
  backend only sees API calls.

## Decision
- **One core, created once:** `createZaehlwerk(config)`. Its parts:
  - `record()` and `track()` for ingestion;
  - `ask()` for questions;
  - `runJobs()` and `close()`;
  - `handler`, a web-standard `(Request) => Promise<Response>` that serves
    the HTTP API, the page-view collector and the dashboard under one base
    path (default `/zw`).
  All behaviour lives in the core.
- **Thin adapters**, one entry point each. An adapter only:
  - maps the framework's request to the core;
  - reads the route template from the router;
  - wires authorization.

  | Entry point | Hooks into | Route template from |
  | --- | --- | --- |
  | `zaehlwerk/fastify` | Plugin, `onResponse` hook | `routeOptions.url` |
  | `zaehlwerk/express` | Middleware and router | `req.baseUrl + req.route.path` |
  | `zaehlwerk/hono` | Middleware and route | `c.req.routePath` |
  | `zaehlwerk/next` | Route handler for API, collector and dashboard; client `<Pageview />` | The App Router's dynamic segments |
  | `zaehlwerk/react-router` | Client `<Pageview />` for single-page apps | The matched route's path pattern |
  | `zaehlwerk/node` | Plain `http` handler | Given by the host |
  | `zaehlwerk/web` | Any fetch-style runtime: Bun, Deno, Remix, SvelteKit, Astro | Given by the host |

- **Page views from the browser, without cookies.** `zaehlwerk/browser` is a
  script of under 1 kB, and `<Pageview />` the React component built on it.
  - It sends `{ route, referrer }` to the collector with `sendBeacon`.
  - It stores nothing on the device and sends no raw path. The route
    template comes from the framework integration or a `data-route`
    attribute.
  - IP address and user agent come from the beacon request itself and go
    through ingestion like any other request.
- **Which requests count as views.** Server adapters record a request as a
  view only when it answers a page, by default an HTML response. API calls
  of a separate-frontend app are therefore not page views. `views: 'all'`,
  `'none'` or a predicate changes this. A catch-all route (`*`) is never
  recorded. A backend that serves one app shell for every path, like
  Steward's (Fastify with a React Router single-page app), uses
  `views: 'none'` plus the beacon.
- **Separate frontend and backend** (a Next.js frontend with a Fastify
  backend):
  - Zählwerk runs in the backend, next to the database.
  - The frontend renders `<Pageview />`, and Next rewrites `/zw/*` to the
    backend, so the collector, API and dashboard are same-origin and need
    no CORS.
  - The dashboard is the backend's `/zw/`, or embedded in a frontend admin
    page as `<zaehlwerk-dashboard api="/zw/api/v1">`.

## Alternatives considered
- **One plugin per framework, each with its own logic:** the behaviour would
  drift between frameworks, and every privacy rule would need testing N
  times.
- **Server-side only until M3:** separate-frontend apps, a large share of
  new applications, would have no page views at all.
- **A third-party browser script (Plausible, Umami):** another service, and
  their identity rules are not our profiles.

## Consequences
- The open question "browser script in M1?" is decided: yes. It is limited
  to the cookieless beacon above.
- The HTTP API, collector and dashboard are written once, against
  `Request`/`Response`, and tested without any framework.
- Each adapter is small and needs its own route-template test. A raw path
  in a route-template field is a privacy bug.
- The collector is a new public endpoint and needs care:
  - a body size limit;
  - rate limiting;
  - same-origin by default, with a CORS allow-list as an option;
  - bot filtering;
  - `trustProxy` for the client IP behind a reverse proxy.

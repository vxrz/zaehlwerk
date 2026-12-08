# zaehlwerk

Privacy-first usage analytics as a library for Node.js. Events go into
your application's own SQLite or PostgreSQL database, and a privacy
profile decides what is collected and what can be seen. Administrators
get a built-in dashboard. There is no separate service, nothing is sent
elsewhere, and no cookies are set.

> **Pre-1.0.** The API can still change between minor versions
> (`0.x`).

## Install

```sh
npm install zaehlwerk
```

Needs Node.js 24 or newer. There are no runtime dependencies. Frameworks
(`fastify`, `express`, `hono`, `next`, `react`, `react-router`) and
`pg` are optional peer dependencies: install the ones you use. Running
the jobs as Laufzettel workflows also needs `laufzettel`.

## Quick start

```sh
npx zaehlwerk init
```

`init` detects your framework (Fastify, Express, Hono, Next.js, React
Router or plain Node.js) and database driver from `package.json`, asks
for the profile, writes one new `zaehlwerk.config.ts` (or `.js`, `.mjs`)
and prints the lines to add to your server setup. It never overwrites a
file. For scripts: `npx zaehlwerk init --profile product --yes`. Then
check the result with `npx zaehlwerk doctor ./zaehlwerk.config.ts`.

## Use

```ts
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { createZaehlwerk } from 'zaehlwerk';
import { zaehlwerk } from 'zaehlwerk/fastify';

const zw = createZaehlwerk({
  profile: 'internal-betrvg', // or 'product', 'public-site'
  database: new DatabaseSync('app.db'), // or a pg Pool, better-sqlite3
  app: 'my-app',
  authorize: (req, action) => isAdmin(req), // who may see the numbers
});
await zw.ready;

const app = Fastify();
await app.register(zaehlwerk, { zw }); // records views, serves /zw/
```

The dashboard is then at `/zw/`, and its API at `/zw/api/v1/`.

## Profiles

| Profile           | For                     | In short                                                                                                        |
| ----------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| `public-site`     | Public websites         | No user ids; raw events for 30 days, hourly and daily counts                                                    |
| `product`         | Customer-facing apps    | Raw events for 30 days, hourly and daily counts, k-anonymous answers (k 5 by default), access log               |
| `internal-betrvg` | Tools used by employees | Raw events only until day close, daily counts only, k of at least 5, rows below k hidden, exportable access log |

The profiles are data ([`spec/profiles.yaml`](https://github.com/vxrz/zaehlwerk/blob/main/spec/profiles.yaml)),
checked at start-up: configuration that would weaken a profile is
refused. They are examples for a quick start: pass your own profile as
`profile: { id, for, extends: 'product', k: { default: 3, min: 3 } }`,
with any rule set either way, while the technical guarantees (nothing
on the device, no IP addresses, user agents or raw URLs stored, a daily
salt) hold for every profile.

## Entry points

| Import                                                     | What                                                |
| ---------------------------------------------------------- | --------------------------------------------------- |
| `zaehlwerk`                                                | `createZaehlwerk`, the query layer, store and jobs  |
| `zaehlwerk/fastify`, `zaehlwerk/express`, `zaehlwerk/hono` | Server adapters                                     |
| `zaehlwerk/next`, `zaehlwerk/next/client`                  | Next.js route handlers and `<Pageview />`           |
| `zaehlwerk/react-router`                                   | `<Pageview />` for React Router                     |
| `zaehlwerk/node`, `zaehlwerk/web`                          | Plain Node.js and web-standard (`Request`) handlers |
| `zaehlwerk/browser`                                        | The cookieless page-view beacon                     |
| `zaehlwerk/laufzettel`                                     | Jobs as Laufzettel workflows                        |

## Compliance

`describeConfiguration(config)` says what your configuration records,
keeps and refuses, and `renderCompliance(description, { locale })` turns
that into a Markdown annex for a works agreement, in English or German.
Generate it at build time and keep it next to your privacy documents.
Events no person causes (`eventsWithoutPerson`, for example scheduled
runs) are recorded without a visitor, counted without the minimum of k,
and named in the annex.

## Documentation

- [TypeScript guide](https://github.com/vxrz/zaehlwerk/blob/main/docs/guide/typescript.md)
- [How it works](https://github.com/vxrz/zaehlwerk/blob/main/docs/guide/how-it-works.md)
- [Specification](https://github.com/vxrz/zaehlwerk/blob/main/spec/SPEC.md) and [profiles](https://github.com/vxrz/zaehlwerk/blob/main/spec/profiles.yaml)

## Licence

Apache-2.0. Each release is built and published from a tagged commit by
GitHub Actions, with [npm provenance](https://docs.npmjs.com/generating-provenance-statements).

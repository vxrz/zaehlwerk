# Using the Python SDK

> **Status.** The Python SDK has the same core as TypeScript (ingestion,
> jobs, the query layer, the HTTP API, the collector and the dashboard)
> and adapters for FastAPI and Starlette, Django and Flask. It passes
> every scenario and compliance case on SQLite and PostgreSQL
> ([SDKs and conformance](sdks.md)). The release workflow exists, but no
> version has been published to PyPI yet: until the first one is, install
> from a checkout (see [Install](#install)). The API can still change
> between `0.x` versions.

The reference for every function and setting is
[`python/README.md`](../../python/README.md). This page is the way in:
install, wire up a framework, and see what the adapter does. The concepts
(profiles, the visitor hash, k-anonymity) are the same as in TypeScript;
see [How it works](how-it-works.md).

## Install

```sh
pip install zaehlwerk                # no dependencies
pip install 'zaehlwerk[fastapi]'     # or starlette, django, flask
pip install 'zaehlwerk[postgres]'    # psycopg 3, for PostgreSQL
```

Needs Python 3.11 or newer. The package has no required dependencies
([decision 0010](../decisions/0010-sdk-ground-rules.md)). Extras are
optional: each one only installs the framework (or driver) the adapter
talks to, and the adapter imports it when you use it. Using an adapter
without its framework raises an `ImportError` that names the extra.

Before the first release, install from a checkout:

```sh
git clone https://github.com/vxrz/zaehlwerk.git
cd zaehlwerk
./scripts/sdk-assets.sh   # the dashboard bundle, profiles and migrations (needs `npm ci` in ts/)
pip install ./python
```

## Set up the core

One `Zaehlwerk` object per process, created once, with the host's own
database connection:

```python
import sqlite3
from zaehlwerk import Zaehlwerk

zw = Zaehlwerk(
    {
        "profile": "product",
        "app": "shop",
        "database": sqlite3.connect("app.db", check_same_thread=False),
        # With Django, for example; `request` is the framework's own object:
        "authorize": lambda request, action: request.user.is_staff,
        "identify": lambda request: str(request.user.pk),
        "props": {"report.exported": ["format"]},
    }
)
```

`authorize(request, action)` decides who may read statistics; without it
nothing is allowed. `request` is **the framework's own request object**
(a Starlette `Request`, a Django `HttpRequest`, a Flask `Request`), so the
rule can use the framework's login. `identify(request)` names the user
behind a view or an event; under the `workforce` profile it is never
stored raw. In async frameworks they may be called from a worker thread, so
they must not rely on the event loop.

`jobs` defaults to `"auto"` (a background thread). Use `"manual"` and call
`zw.run_jobs()` from your scheduler if you prefer
([jobs in the README](../../python/README.md#jobs)).

## What an adapter does

All three do the same, and nothing else
([decision 0005](../decisions/0005-framework-agnostic-core.md)):

1. **Mounts** the HTTP API, the collector and the dashboard under
   `basePath` (default `/zw`) by passing those requests to
   `Zaehlwerk.handle`, and returns its answer.
2. **Records views.** After the host's own handler has answered a request,
   it calls `Zaehlwerk.record` with the method, status, content type,
   headers, the connection's address and **the route template from the
   router**, for example `/orders/:id`. The raw path is never passed on.
   What counts as a view (a `GET`, a 2xx page, HTML by default) is decided
   by the core, as in TypeScript.
3. **Makes `track()` find its request.** Inside a request, `zw.track(name,
   props)` reads the visitor from that request with no argument.

An unmatched route has no template, so it is not recorded. A route that is
only a catch-all is not recorded either (`/files/*` is, a bare `*` is not).
If recording fails, the request is not affected: a `record_failed`
warning goes to `onWarning`.

### FastAPI and Starlette

```python
from fastapi import FastAPI
from zaehlwerk.starlette import ZaehlwerkMiddleware

app = FastAPI()
app.add_middleware(ZaehlwerkMiddleware, zw=zw)

@app.get("/orders/{id}")
def order(id: int):
    zw.track("order.viewed")   # finds the request, also in a threaded endpoint
    ...
```

The same line works on a `Starlette(...)` app. It is a pure ASGI
middleware (`zaehlwerk.starlette`). Starlette runs the middleware added
last first: added last, it answers `basePath` before the others see the
request; added earlier, the others run in front of it. The route template comes from the
router, including the paths of mounted sub-apps (`Mount("/files", ...)`
gives `/files/*` for a `{rest:path}` route). `authorize` and `identify`
get a Starlette `Request`. The core is synchronous, so `handle` and
`record` run in a worker thread.

### Django

```python
# settings.py
MIDDLEWARE = [
    "zaehlwerk.django.ZaehlwerkMiddleware",
    # ...
]
ZAEHLWERK = "myproject.analytics.zw"   # the core, or a dotted path to it
```

`ZAEHLWERK` may be the object itself or the dotted path of the module
attribute that holds it, which keeps the database connection out of the
settings module. Put the middleware where you want it in the order: it
sees the request after the middleware above it. The route template comes
from `request.resolver_match.route`: `orders/<int:pk>` becomes
`/orders/:pk`, `<path:rest>` becomes `*`, and a `re_path` becomes a
template only where it is literal text and named groups. `authorize` and
`identify` get Django's `HttpRequest`. 

### Flask

```python
from flask import Flask
from zaehlwerk.flask import init_app

app = Flask(__name__)
init_app(app, zw)
```

`init_app` registers `before_request`, `after_request` and
`teardown_request` hooks on the app. The route template comes from
`request.url_rule` (`/orders/<int:id>` becomes `/orders/:id`).
`authorize` and `identify` get Flask's `Request`.

## Behind a proxy

Without `trustProxy` the core never reads `X-Forwarded-For`: the client
address is the connection's, which behind a reverse proxy is the proxy.
Set `trustProxy` to the number of proxies in front of the app (or their
addresses), and have your server pass the header through unchanged. The
adapters only hand over the connection's address and the header lines; the
rules are the core's, so they are the same as for TypeScript. A server or
middleware that rewrites the client address itself (uvicorn with
`--proxy-headers`, Werkzeug's `ProxyFix`) makes the adapter see the
corrected address; then leave `trustProxy` off, or the header is read twice.

## Differences from TypeScript

- The adapters are Python middleware or hooks, not plugins. The Python
  package has no `<Pageview />` component and no browser script: a
  separate single-page frontend sends the beacon of the spec's "Collector"
  section itself (or uses the TypeScript package's `zaehlwerk/browser`),
  and the backend sets `views: "none"`.
- `Zaehlwerk.handle` has no request URL; see
  [Differences from TypeScript](../../python/README.md#differences-from-typescript).
- NiceGUI, Streamlit and the other frameworks named in the
  [SDK table](sdks.md) have no adapter yet. Any WSGI or ASGI app can
  mount `zaehlwerk.http.gateway.wsgi_app(zw)` or `asgi_app(zw)` for the
  dashboard and the collector.

## Releases

A maintainer publishes the package by pushing the tag `python/v<version>`;
the workflow checks, builds and uploads it. The steps are in
[Releasing](../RELEASING.md#python-package).

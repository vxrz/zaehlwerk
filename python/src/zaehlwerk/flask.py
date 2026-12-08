"""The Flask adapter (decision 0005): `init_app(app, zw)` registers three
hooks.

The hooks answer requests under `basePath` (the HTTP API, the collector and
the dashboard) with `Zaehlwerk.handle`, and record every other request after
its view has answered, with the route template from the URL map (`url_rule`).
`track()` finds the request through `Zaehlwerk.with_request`. It holds no
behaviour: install the framework with `pip install 'zaehlwerk[flask]'`.
"""

from __future__ import annotations

from contextlib import AbstractContextManager
from typing import Any

from ._adapter import (
    in_mount,
    join_headers,
    record_failed,
    require,
    route_from_pattern,
)
from .core import Zaehlwerk
from .http.collect import COLLECT_MAX_BODY_LIMIT
from .http.gateway import wsgi_headers, wsgi_path
from .request import RecordInput, RequestContext

__all__ = ["init_app", "route_template"]

_SCOPE = "zaehlwerk.scope"


def route_template(rule: str | None) -> str | None:
    """A Flask rule (`/orders/<int:id>`) as the spec's template
    (`/orders/:id`); `<path:rest>` becomes `*`."""
    return route_from_pattern(rule) if rule else None


def init_app(app: Any, zw: Zaehlwerk) -> None:
    """Registers the hooks on a Flask app or blueprint-less application.
    Call it once per app, after the core exists."""
    flask = require("flask", "flask", "zaehlwerk.flask")
    if not isinstance(zw, Zaehlwerk):
        raise TypeError("zaehlwerk.flask: a Zaehlwerk core is required")

    def before() -> Any:
        request = flask.request
        environ = request.environ
        path = wsgi_path(environ)
        if in_mount(path, zw.base_path):
            body = b""
            if request.method == "POST":
                length = min(request.content_length or 0, COLLECT_MAX_BODY_LIMIT + 1)
                body = request.stream.read(length)
            res = zw.handle(
                request.method,
                path,
                environ.get("QUERY_STRING", ""),
                wsgi_headers(environ),
                body,
                remote_address=environ.get("REMOTE_ADDR"),
                request=request._get_current_object(),
            )
            return flask.Response(res.body, status=res.status, headers=res.headers)
        scope: AbstractContextManager[None] = zw.with_request(
            RequestContext(
                headers=join_headers(wsgi_headers(environ)),
                remote_address=environ.get("REMOTE_ADDR"),
                request=request._get_current_object(),
            )
        )
        scope.__enter__()
        environ[_SCOPE] = scope
        return None

    def after(response: Any) -> Any:
        request = flask.request
        environ = request.environ
        if _SCOPE not in environ:  # answered by the mount
            return response
        rule = request.url_rule
        try:
            zw.record(
                RecordInput(
                    method=request.method,
                    route=route_template(None if rule is None else rule.rule),
                    status=response.status_code,
                    content_type=response.headers.get("Content-Type"),
                    headers=join_headers(wsgi_headers(environ)),
                    remote_address=environ.get("REMOTE_ADDR"),
                    request=request._get_current_object(),
                )
            )
        except Exception as e:
            record_failed(zw, e)
        return response

    def teardown(_error: BaseException | None) -> None:
        scope = flask.request.environ.pop(_SCOPE, None)
        if scope is not None:
            scope.__exit__(None, None, None)

    app.before_request(before)
    app.after_request(after)
    app.teardown_request(teardown)

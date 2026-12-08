"""The Django adapter (decision 0005): one middleware.

Add `"zaehlwerk.django.ZaehlwerkMiddleware"` to `MIDDLEWARE` and set
`ZAEHLWERK` in the settings to the core, or to the dotted path of a module
attribute that holds it (the core opens a database connection, so a path
keeps the settings module free of it). The middleware answers requests
under `basePath` (the HTTP API, the collector and the dashboard) with
`Zaehlwerk.handle`, and records every other request after its view has
answered, with the route template from the URL resolver. `track()` finds
the request through `Zaehlwerk.with_request`. It holds no behaviour:
install the framework with `pip install 'zaehlwerk[django]'`.
"""

from __future__ import annotations

import re
from collections.abc import Callable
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

__all__ = ["ZaehlwerkMiddleware", "route_template"]

_NAMED_GROUP = re.compile(r"\(\?P<(\w+)>")
_REST = {".*", ".+", "[^/]*", "[^/]+"}
_LEFTOVER = re.compile(r"[()\[\]{}*+?|\\]")


def _regex_template(pattern: str) -> str | None:
    """A `re_path` pattern as a template: named groups become `:name` (or `*`
    where they take the rest of the path); anything else that is not literal
    makes it None."""
    out = ""
    i = 0
    while i < len(pattern):
        m = _NAMED_GROUP.match(pattern, i)
        if m is None:
            out += pattern[i]
            i += 1
            continue
        depth = 1
        j = m.end()
        while j < len(pattern) and depth:
            if pattern[j] == "\\":
                j += 1
            elif pattern[j] == "(":
                depth += 1
            elif pattern[j] == ")":
                depth -= 1
            j += 1
        out += "\0" if pattern[m.end() : j - 1] in _REST else f":{m.group(1)}"
        i = j
    out = out.replace("\\.", ".").replace("\\-", "-").replace("\\/", "/")
    return None if _LEFTOVER.search(out) else out.replace("\0", "*")


def route_template(route: str | None) -> str | None:
    """`request.resolver_match.route` as the spec's template: `<int:pk>`
    becomes `:pk` and `<path:rest>` becomes `*`; a `re_path` pattern is
    converted where it is only literal text and named groups, else None."""
    if not route:
        return None
    text = route.removeprefix("^").removesuffix("$")
    if "<" in text and "(?P<" not in text:
        return "/" + route_from_pattern(text).lstrip("/")
    converted = _regex_template(text)
    return None if converted is None else "/" + converted.lstrip("/")


def _core() -> Zaehlwerk:
    conf = require("django.conf", "django", "zaehlwerk.django")
    exc = require("django.core.exceptions", "django", "zaehlwerk.django")
    value = getattr(conf.settings, "ZAEHLWERK", None)
    if isinstance(value, str):
        loading = require("django.utils.module_loading", "django", "zaehlwerk.django")
        value = loading.import_string(value)
    if not isinstance(value, Zaehlwerk):
        raise exc.ImproperlyConfigured(
            "zaehlwerk.django: set ZAEHLWERK in the settings to a Zaehlwerk "
            "core or to the dotted path of one"
        )
    return value


class ZaehlwerkMiddleware:
    """Django middleware; see the module's description."""

    def __init__(self, get_response: Callable[[Any], Any]) -> None:
        self._http = require("django.http", "django", "zaehlwerk.django")
        self.get_response = get_response
        self.zw = _core()

    def __call__(self, request: Any) -> Any:
        environ = request.META
        path = wsgi_path(environ)
        if in_mount(path, self.zw.base_path):
            return self._serve(request, path)

        headers = join_headers(wsgi_headers(environ))
        address = environ.get("REMOTE_ADDR")
        with self.zw.with_request(
            RequestContext(headers=headers, remote_address=address, request=request)
        ):
            response = self.get_response(request)
        match = getattr(request, "resolver_match", None)
        try:
            self.zw.record(
                RecordInput(
                    method=request.method,
                    route=route_template(getattr(match, "route", None)),
                    status=response.status_code,
                    content_type=response.get("Content-Type"),
                    headers=headers,
                    remote_address=address,
                    request=request,
                )
            )
        except Exception as e:
            record_failed(self.zw, e)
        return response

    def _serve(self, request: Any, path: str) -> Any:
        environ = request.META
        body = b""
        if request.method == "POST":
            try:
                length = int(environ.get("CONTENT_LENGTH") or 0)
            except ValueError:
                length = 0
            # Never read more than the collector allows.
            body = request.read(min(max(length, 0), COLLECT_MAX_BODY_LIMIT + 1))
        res = self.zw.handle(
            request.method,
            path,
            environ.get("QUERY_STRING", ""),
            wsgi_headers(environ),
            body,
            remote_address=environ.get("REMOTE_ADDR"),
            request=request,
        )
        response = self._http.HttpResponse(res.body, status=res.status)
        for name, value in res.headers:
            response[name] = value
        return response

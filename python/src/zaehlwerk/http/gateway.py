"""Two thin wrappers that put `Zaehlwerk.handle` behind WSGI or ASGI.

They hold no behaviour and need no dependency: they translate the server's
request into the arguments of `handle` and its answer back. They pass the
full path, `basePath` included. The framework adapters (`zaehlwerk.starlette`,
`zaehlwerk.django`, `zaehlwerk.flask`), which also record views, reuse the
helpers here.

Paths: `handle` matches the path as sent, so `%2F` must stay encoded. The
WSGI wrapper uses `RAW_URI` or `REQUEST_URI` when the server sets one (as
gunicorn and uwsgi do), else the quoted `SCRIPT_NAME + PATH_INFO`, which a
server has already decoded (`%2F` becomes `/` there, a difference from
TypeScript). The ASGI wrapper uses `raw_path` (with `root_path` put in
front when `raw_path` lacks it), else the quoted `path`.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterable, Mapping
from typing import TYPE_CHECKING, Any
from urllib.parse import quote

from .collect import COLLECT_MAX_BODY_LIMIT
from .types import HttpResponse

if TYPE_CHECKING:
    from ..core import Zaehlwerk

__all__ = [
    "REASONS",
    "asgi_app",
    "asgi_path",
    "asgi_serve",
    "wsgi_app",
    "wsgi_headers",
    "wsgi_path",
]

REASONS = {
    200: "OK",
    204: "No Content",
    304: "Not Modified",
    308: "Permanent Redirect",
    400: "Bad Request",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    413: "Content Too Large",
    415: "Unsupported Media Type",
    429: "Too Many Requests",
    500: "Internal Server Error",
    503: "Service Unavailable",
}
_PATH_SAFE = "/:@!$&'()*+,;=-._~"


def wsgi_headers(environ: Mapping[str, Any]) -> list[tuple[str, str]]:
    """The request's header lines from a WSGI environ (also Django's
    `request.META`), lower-case."""
    headers: list[tuple[str, str]] = []
    for key, value in environ.items():
        if key.startswith("HTTP_") and isinstance(value, str):
            headers.append((key[5:].replace("_", "-").lower(), value))
    for key in ("CONTENT_TYPE", "CONTENT_LENGTH"):
        if environ.get(key):
            headers.append((key.replace("_", "-").lower(), environ[key]))
    return headers


def wsgi_path(environ: Mapping[str, Any]) -> str:
    """The path as sent: `RAW_URI` or `REQUEST_URI` when the server sets
    one, else the quoted `SCRIPT_NAME + PATH_INFO`."""
    raw = environ.get("RAW_URI") or environ.get("REQUEST_URI") or ""
    if raw.startswith("/"):
        return str(raw.split("?", 1)[0])
    return quote(
        environ.get("SCRIPT_NAME", "") + environ.get("PATH_INFO", ""),
        safe=_PATH_SAFE,
    )


def wsgi_app(zw: Zaehlwerk) -> Callable[..., Iterable[bytes]]:
    """A WSGI application answering with `zw.handle`. The client address is
    `REMOTE_ADDR`; with `trust_proxy` the server must pass
    `X-Forwarded-For` on as `HTTP_X_FORWARDED_FOR`."""

    def app(
        environ: dict[str, Any], start_response: Callable[..., Any]
    ) -> Iterable[bytes]:
        try:
            length = int(environ.get("CONTENT_LENGTH") or 0)
        except ValueError:
            length = 0
        # Only a beacon has a body that matters, and none may be larger
        # than the collector allows: never read more.
        body = environ["wsgi.input"].read(
            min(max(length, 0), COLLECT_MAX_BODY_LIMIT + 1)
        )
        res = zw.handle(
            environ["REQUEST_METHOD"],
            wsgi_path(environ),
            environ.get("QUERY_STRING", ""),
            wsgi_headers(environ),
            body,
            remote_address=environ.get("REMOTE_ADDR"),
        )
        start_response(
            f"{res.status} {REASONS.get(res.status, 'Unknown')}", list(res.headers)
        )
        return [res.body]

    return app


def asgi_path(scope: Mapping[str, Any]) -> str:
    """The path as sent: `raw_path` (with `root_path` put in front when it
    lacks it), else the quoted `path`."""
    raw = scope.get("raw_path")
    root = scope.get("root_path", "")
    if raw:
        path = str(raw.decode("latin-1"))
        if root and not path.startswith(root):
            path = root + path
        return path
    path = quote(scope["path"], safe=_PATH_SAFE)
    if root and not scope["path"].startswith(root):
        path = quote(root, safe=_PATH_SAFE) + path
    return path


async def asgi_serve(
    zw: Zaehlwerk,
    scope: Mapping[str, Any],
    receive: Any,
    send: Any,
    *,
    request: Any = None,
) -> None:
    """Answers one ASGI HTTP request with `zw.handle`, run in a worker
    thread because the core is synchronous. `request` is what `authorize`
    and `identify` get (an adapter passes its framework's request)."""
    body = b""
    more = True
    while more:
        event = await receive()
        if event["type"] != "http.request":
            return  # the client went away
        body += event.get("body", b"")
        more = event.get("more_body", False)
        if len(body) > COLLECT_MAX_BODY_LIMIT:
            # Larger than any collector accepts: read no more; the
            # handler answers a beacon this size with 413.
            body = body[: COLLECT_MAX_BODY_LIMIT + 1]
            break
    headers = [(k.decode("latin-1"), v.decode("latin-1")) for k, v in scope["headers"]]
    client = scope.get("client")
    res: HttpResponse = await asyncio.to_thread(
        zw.handle,
        scope["method"],
        asgi_path(scope),
        scope["query_string"].decode("latin-1"),
        headers,
        body,
        remote_address=client[0] if client else None,
        request=request,
    )
    await send(
        {
            "type": "http.response.start",
            "status": res.status,
            "headers": [
                (k.encode("latin-1"), v.encode("latin-1")) for k, v in res.headers
            ],
        }
    )
    await send({"type": "http.response.body", "body": res.body})


def asgi_app(zw: Zaehlwerk) -> Callable[..., Any]:
    """An ASGI application answering HTTP requests with `zw.handle`. The
    client address is `scope["client"]`."""

    async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] == "http":
            await asgi_serve(zw, scope, receive, send)

    return app

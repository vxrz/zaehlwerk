"""The ASGI adapter for FastAPI and Starlette (decision 0005).

`app.add_middleware(ZaehlwerkMiddleware, zw=zw)` answers requests under
`basePath` (the HTTP API, the collector and the dashboard) with
`Zaehlwerk.handle`, and records every other request after its handler has
answered, with the route template from the router. `track()` finds the
request through `Zaehlwerk.with_request`. It holds no behaviour: install
the framework with `pip install 'zaehlwerk[fastapi]'` (or `[starlette]`).
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from ._adapter import (
    in_mount,
    join_headers,
    record_failed,
    require,
    route_from_pattern,
)
from .http.gateway import asgi_path, asgi_serve
from .request import RecordInput, RequestContext

if TYPE_CHECKING:
    from .core import Zaehlwerk

__all__ = ["ZaehlwerkMiddleware", "route_template"]


def _find(routes: Any, route: Any, endpoint: Any, prefix: str) -> str | None:
    for r in routes:
        path = getattr(r, "path", None)
        if path is None:
            continue
        inner = getattr(r, "routes", None)
        if inner is not None:  # a Mount
            found = _find(inner, route, endpoint, prefix + path)
            if found is not None:
                return found
        elif r is route or getattr(r, "endpoint", None) is endpoint:
            return prefix + str(path)
    return None


def route_template(scope: dict[str, Any]) -> str | None:
    """The template of the route that answered, read from the router after
    the app ran: the route in `scope["route"]` (FastAPI) or the one whose
    endpoint is `scope["endpoint"]`, with the paths of the mounts above it.
    None for a request no route answered."""
    router = scope.get("router")
    endpoint = scope.get("endpoint")
    if router is None or endpoint is None:
        return None
    found = _find(getattr(router, "routes", ()), scope.get("route"), endpoint, "")
    return None if found is None else route_from_pattern(found) or None


class ZaehlwerkMiddleware:
    """Pure ASGI middleware: no Starlette base class, so it also works on any
    ASGI framework that sets `scope["router"]` and `scope["endpoint"]`
    as Starlette does."""

    def __init__(self, app: Any, zw: Zaehlwerk) -> None:
        self._request = require(
            "starlette.requests", "starlette", "zaehlwerk.starlette"
        )
        self.app = app
        self.zw = zw

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        # `authorize`, `identify` and `track()` get the framework's request,
        # built on this scope, which the router fills in as it matches.
        request = self._request.Request(scope)
        if in_mount(asgi_path(scope), self.zw.base_path):
            await asgi_serve(self.zw, scope, receive, send, request=request)
            return

        headers = join_headers(
            (k.decode("latin-1"), v.decode("latin-1")) for k, v in scope["headers"]
        )
        client = scope.get("client")
        address = client[0] if client else None
        seen: dict[str, Any] = {}

        async def watch(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                seen["status"] = message["status"]
                seen["type"] = next(
                    (
                        v.decode("latin-1")
                        for k, v in message.get("headers", ())
                        if k.lower() == b"content-type"
                    ),
                    None,
                )
            await send(message)

        with self.zw.with_request(
            RequestContext(headers=headers, remote_address=address, request=request)
        ):
            await self.app(scope, receive, watch)
        if "status" not in seen:
            return
        try:
            await asyncio.to_thread(
                self.zw.record,
                RecordInput(
                    method=scope["method"],
                    route=route_template(scope),
                    status=seen["status"],
                    content_type=seen["type"],
                    headers=headers,
                    remote_address=address,
                    request=request,
                ),
            )
        except Exception as e:
            record_failed(self.zw, e)

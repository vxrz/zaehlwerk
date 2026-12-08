"""The ASGI adapter, through the test clients of FastAPI and Starlette."""

from __future__ import annotations

import sys
from collections.abc import Callable
from typing import Any

import pytest
from adapter_support import (
    Client,
    Host,
    Reply,
    check_collector,
    check_dashboard,
    check_encoded_path,
    check_forwarded,
    check_repeated_forwarded,
    check_stats,
    check_views,
    host,
)
from fastapi import FastAPI
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import HTMLResponse as StarletteHTML
from starlette.routing import Mount, Route
from starlette.testclient import TestClient

from zaehlwerk import Zaehlwerk
from zaehlwerk.starlette import ZaehlwerkMiddleware, route_template


class Adapter:
    def __init__(self, tc: TestClient) -> None:
        self.tc = tc

    @staticmethod
    def _reply(r: Any) -> Reply:
        return Reply(r.status_code, dict(r.headers), r.content)

    def get(self, path: str, headers: dict[str, str] | None = None) -> Reply:
        return self._reply(self.tc.get(path, headers=headers, follow_redirects=False))

    def post(self, path: str, body: bytes, headers: dict[str, str]) -> Reply:
        return self._reply(self.tc.post(path, content=body, headers=headers))

    def post_lines(self, path: str, body: bytes, lines: list[tuple[str, str]]) -> Reply:
        return self._reply(self.tc.post(path, content=body, headers=lines))


def fastapi_app(zw: Zaehlwerk) -> FastAPI:
    app = FastAPI()
    app.add_middleware(ZaehlwerkMiddleware, zw=zw)

    @app.get("/orders/{id}", response_class=HTMLResponse)
    def order(id: int) -> str:
        return f"<p>order {id}</p>"

    @app.get("/files/{rest:path}", response_class=HTMLResponse)
    def files(rest: str) -> str:
        return "<p>file</p>"

    @app.get("/api/items")
    def items() -> JSONResponse:
        return JSONResponse([])

    @app.get("/export", response_class=HTMLResponse)
    def export() -> str:  # a sync endpoint: runs in a thread, still finds its request
        zw.track("report.exported", {"format": "pdf", "ignored": "dropped"})
        return "<p>exported</p>"

    return app


def starlette_app(zw: Zaehlwerk) -> Starlette:
    async def order(request: Request) -> StarletteHTML:
        return StarletteHTML("<p>order</p>")

    async def export(request: Request) -> StarletteHTML:
        zw.track("report.exported", {"format": "pdf", "ignored": "dropped"})
        return StarletteHTML("<p>exported</p>")

    async def files(request: Request) -> StarletteHTML:
        return StarletteHTML("<p>file</p>")

    async def items(request: Request) -> StarletteHTML:
        return StarletteHTML("[]", media_type="application/json")

    app = Starlette(
        routes=[
            Route("/orders/{id:int}", order),
            Route("/export", export),
            Route("/api/items", items),
            Mount("/files", routes=[Route("/{rest:path}", files)]),
        ]
    )
    app.add_middleware(ZaehlwerkMiddleware, zw=zw)
    return app


APPS: list[tuple[str, Callable[[Zaehlwerk], Any]]] = [
    ("fastapi", fastapi_app),
    ("starlette", starlette_app),
]


@pytest.fixture(params=[a[1] for a in APPS], ids=[a[0] for a in APPS])
def make(request: pytest.FixtureRequest) -> Callable[[Host], Client]:
    def build(h: Host) -> Client:
        app = request.param(h.zw)
        return Adapter(TestClient(app, client=("203.0.113.9", 5000)))

    return build


def test_the_dashboard(make: Callable[[Host], Client]) -> None:
    with host() as h:
        check_dashboard(make(h))


def test_a_stats_query_goes_through_authorize(make: Callable[[Host], Client]) -> None:
    with host() as h:
        check_stats(make(h), h)
        # The framework's request: the Starlette `Request` of this scope.
        assert isinstance(h.authorized[0], Request)


def test_the_collector(make: Callable[[Host], Client]) -> None:
    with host() as h:
        check_collector(make(h), h)


def test_forwarded_headers(make: Callable[[Host], Client]) -> None:
    check_forwarded(make)


def test_repeated_forwarded_for_lines(make: Callable[[Host], Client]) -> None:
    check_repeated_forwarded(make)


def test_an_encoded_slash_is_not_a_slash(make: Callable[[Host], Client]) -> None:
    with host() as h:
        check_encoded_path(make(h))


def test_views_use_route_templates_and_track_finds_its_request(
    make: Callable[[Host], Client],
) -> None:
    with host() as h:
        check_views(make(h), h)
        assert isinstance(h.identified[-1], Request)


def test_a_mounted_app_adds_its_prefix_to_the_template() -> None:
    with host() as h:
        client = Adapter(TestClient(starlette_app(h.zw)))
        client.get("/files/x")
        assert ("view", "/files/*") in h.events()


def test_a_request_no_route_answered_has_no_template() -> None:
    assert route_template({}) is None
    assert route_template({"router": object(), "endpoint": print}) is None


def test_the_core_gets_the_connection_address_and_headers() -> None:
    with host(trustProxy=1) as h:
        client = Adapter(TestClient(fastapi_app(h.zw), client=("198.51.100.4", 1)))
        client.get("/orders/1", {"X-Forwarded-For": "203.0.113.50", "X-User": "u"})
        # The visitor was computed from the forwarded address: no warning that
        # the header was ignored.
        assert h.warnings == []
        assert ("view", "/orders/:id") in h.events()


def test_a_missing_framework_says_how_to_install_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(sys.modules, "starlette.requests", None)
    with host() as h, pytest.raises(ImportError, match=r"zaehlwerk\[starlette\]"):
        ZaehlwerkMiddleware(object(), h.zw)

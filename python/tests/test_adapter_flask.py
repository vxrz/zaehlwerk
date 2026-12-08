"""The Flask adapter, through Flask's own test client."""

from __future__ import annotations

import sys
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
    join_lines,
)
from flask import Flask, Request, jsonify

from zaehlwerk import Zaehlwerk
from zaehlwerk.flask import init_app, route_template


class Adapter:
    def __init__(self, app: Flask) -> None:
        self.tc = app.test_client()

    @staticmethod
    def _reply(r: Any) -> Reply:
        return Reply(r.status_code, {k.lower(): v for k, v in r.headers}, r.data)

    def get(self, path: str, headers: dict[str, str] | None = None) -> Reply:
        # A server such as gunicorn passes the path as sent as `RAW_URI`.
        return self._reply(
            self.tc.get(path, headers=headers, environ_overrides={"RAW_URI": path})
        )

    def post(self, path: str, body: bytes, headers: dict[str, str]) -> Reply:
        return self._reply(
            self.tc.post(path, data=body, headers=headers, content_type=None)
        )

    def post_lines(self, path: str, body: bytes, lines: list[tuple[str, str]]) -> Reply:
        return self.post(path, body, join_lines(lines))


def make_app(zw: Zaehlwerk) -> Flask:
    app = Flask(__name__)
    init_app(app, zw)

    @app.get("/orders/<int:id>")
    def order(id: int) -> str:
        return f"<p>order {id}</p>"

    @app.get("/files/<path:rest>")
    def files(rest: str) -> str:
        return "<p>file</p>"

    @app.get("/api/items")
    def items() -> Any:
        return jsonify([])

    @app.get("/export")
    def export() -> str:
        zw.track("report.exported", {"format": "pdf", "ignored": "dropped"})
        return "<p>exported</p>"

    return app


def make(h: Host) -> Client:
    return Adapter(make_app(h.zw))


def test_the_dashboard() -> None:
    with host() as h:
        check_dashboard(make(h))


def test_a_stats_query_goes_through_authorize() -> None:
    with host() as h:
        check_stats(make(h), h)
        assert isinstance(h.authorized[0], Request)


def test_the_collector() -> None:
    with host() as h:
        check_collector(make(h), h)


def test_forwarded_headers() -> None:
    check_forwarded(make)


def test_repeated_forwarded_for_lines() -> None:
    check_repeated_forwarded(make)


def test_an_encoded_slash_is_not_a_slash() -> None:
    with host() as h:
        check_encoded_path(make(h))


def test_views_use_route_templates_and_track_finds_its_request() -> None:
    with host() as h:
        check_views(make(h), h)
        assert isinstance(h.identified[-1], Request)


def test_the_converters_become_parameters() -> None:
    assert route_template("/orders/<int:id>") == "/orders/:id"
    assert route_template("/u/<name>/posts/<int(min=1):n>") == "/u/:name/posts/:n"
    assert route_template("/files/<path:rest>") == "/files/*"
    assert route_template(None) is None


def test_the_context_ends_with_the_request() -> None:
    with host() as h:
        app = make_app(h.zw)
        Adapter(app).get("/orders/1")
        # `track()` outside a request has no request to identify.
        before = len(h.identified)
        h.zw.track("report.exported", {"format": "pdf"})
        assert not any(isinstance(r, Request) for r in h.identified[before:])


def test_a_missing_framework_says_how_to_install_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(sys.modules, "flask", None)
    with host() as h, pytest.raises(ImportError, match=r"zaehlwerk\[flask\]"):
        init_app(object(), h.zw)

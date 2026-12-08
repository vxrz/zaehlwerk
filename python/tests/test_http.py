"""What the HTTP handler does beyond the TypeScript parity cases
(`test_http_parity.py`): header handling, failures, the closed core, the
missing bundle, bytes that are not UTF-8, and the WSGI and ASGI wrappers."""

from __future__ import annotations

import asyncio
import io
import json
import sqlite3
from collections.abc import Iterator
from typing import Any
from unittest import mock

import pytest

from zaehlwerk import HttpRequest, HttpResponse, Zaehlwerk
from zaehlwerk.http import merge_headers
from zaehlwerk.http.collect import RateLimiter, is_route_template
from zaehlwerk.http.gateway import asgi_app, wsgi_app
from zaehlwerk.http.handler import csv_cell

BEACON = b'{"route":"/monitors"}'
POST = [("Content-Type", "text/plain"), ("Sec-Fetch-Site", "same-origin")]


def _zw(**extra: Any) -> Iterator[Zaehlwerk]:
    db = sqlite3.connect(":memory:", check_same_thread=False)
    config = {
        "profile": "product",
        "database": db,
        "app": "steward",
        "jobs": "manual",
        "authorize": lambda _r, _a: True,
        "onWarning": lambda _w: None,
        "collector": {"routes": ["/monitors"]},
        **extra,
    }
    with Zaehlwerk(config) as zw:
        yield zw


@pytest.fixture
def zw() -> Iterator[Zaehlwerk]:
    yield from _zw()


def test_headers_merge_case_insensitively_and_join_repeated_lines() -> None:
    merged = merge_headers(
        [("X-Forwarded-For", "198.51.100.1"), ("x-forwarded-for", " 203.0.113.2 ")]
    )
    assert merged == {"x-forwarded-for": "198.51.100.1, 203.0.113.2"}
    assert merge_headers({"Host": "a"}) == {"host": "a"}
    assert merge_headers(None) == {}


def test_forwarded_for_is_only_read_with_trust_proxy() -> None:
    # Three beacons from one address behind the proxy, one limit of two:
    # without trust_proxy the header does not make them different clients.
    for trust, statuses in ((False, [204, 204, 429, 429]), (1, [204, 204, 204, 204])):
        for zw in _zw(trustProxy=trust, collector={"rateLimit": 2}):
            got = [
                zw.handle(
                    "POST",
                    "/zw/collect",
                    "",
                    [*POST, ("X-Forwarded-For", f"203.0.113.{i}")],
                    BEACON,
                    remote_address="10.0.0.1",
                ).status
                for i in range(4)
            ]
            assert got == statuses


def test_a_request_object_reaches_authorize_and_identify() -> None:
    seen: list[Any] = []

    def authorize(request: Any, action: str) -> bool:
        seen.append((request, action))
        return True

    for zw in _zw(authorize=authorize, identify=lambda r: "me@invented.example"):
        zw.handle("GET", "/zw/api/v1/meta", "", [("X-A", "1")])
        zw.handle("GET", "/zw/api/v1/meta", "", [], request="mine")
    assert isinstance(seen[0][0], HttpRequest)
    assert seen[0][0].headers == {"x-a": "1"}
    assert ("mine", "view") in seen


def test_only_true_allows() -> None:
    for zw in _zw(authorize=lambda _r, _a: "yes"):
        assert zw.handle("GET", "/zw/api/v1/meta").status == 403


def test_a_failing_authorize_is_a_500_without_detail() -> None:
    def boom(_r: Any, _a: str) -> bool:
        raise RuntimeError("secret detail")

    for zw in _zw(authorize=boom):
        res = zw.handle("GET", "/zw/api/v1/stats", "metrics=events&period=1d")
        assert res.status == 500
        assert res.body == b'{"error":"internal"}'


def test_the_default_authorize_allows_nothing() -> None:
    db = sqlite3.connect(":memory:", check_same_thread=False)
    with Zaehlwerk({"profile": "product", "database": db, "app": "a"}) as zw:
        for endpoint in ("meta", "stats", "access-log"):
            assert zw.handle("GET", f"/zw/api/v1/{endpoint}").status == 403


def test_a_closed_core_answers_503() -> None:
    for zw in _zw():
        zw.close()
        for method, path in (
            ("GET", "/zw/api/v1/meta"),
            ("GET", "/zw/"),
            ("POST", "/zw/collect"),
        ):
            res = zw.handle(method, path)
            assert (res.status, res.body) == (503, b'{"error":"unavailable"}')
        assert zw.handle("GET", "/zw/nothing").status == 404


def test_the_dashboard_bundle_is_served_with_caching_headers(zw: Zaehlwerk) -> None:
    res = zw.handle("GET", "/zw/dashboard.js")
    assert res.status == 200
    assert res.header("content-type") == "text/javascript; charset=utf-8"
    assert res.header("cache-control") == "no-cache"
    assert res.header("x-content-type-options") == "nosniff"
    tag = res.header("etag")
    assert tag is not None
    same = zw.handle("GET", "/zw/dashboard.js", "", [("If-None-Match", f"W/{tag}")])
    assert (same.status, same.body) == (304, b"")
    page = zw.handle("GET", "/zw/")
    assert "script-src 'self'" in (page.header("content-security-policy") or "")
    assert page.header("content-type") == "text/html; charset=utf-8"


def test_a_missing_bundle_is_a_500_that_says_so(zw: Zaehlwerk) -> None:
    with mock.patch(
        "zaehlwerk.http.dashboard.asset", side_effect=FileNotFoundError("missing")
    ):
        res = zw.handle("GET", "/zw/dashboard.js")
    assert (res.status, res.body) == (500, b'{"error":"dashboard_missing"}')
    assert res.header("cache-control") == "no-store"


def test_a_body_that_is_not_utf8_is_malformed_not_a_crash(zw: Zaehlwerk) -> None:
    res = zw.handle("POST", "/zw/collect", "", POST, b'{"route":"/\xff"}')
    assert res.status == 400
    assert json.loads(res.body)["reason"] == "invalid_route"
    res = zw.handle("POST", "/zw/collect", "", POST, b"\xff\xfe")
    assert json.loads(res.body)["reason"] == "malformed"


def test_a_beacon_is_counted_and_shown_in_meta(zw: Zaehlwerk) -> None:
    zw.handle("POST", "/zw/collect", "", POST, b'{"route":"/other"}')
    zw.handle("POST", "/zw/collect", "", POST, b"nope")
    meta = json.loads(zw.handle("GET", "/zw/api/v1/meta").body)
    assert meta["collector_rejected"] == 2


def test_the_query_string_may_start_with_a_question_mark(zw: Zaehlwerk) -> None:
    res = zw.handle("GET", "/zw/api/v1/stats", "?metrics=events&period=1d")
    assert res.status == 200


def test_the_collector_is_off_without_the_setting() -> None:
    for zw in _zw(collector=False):
        assert zw.handle("POST", "/zw/collect").status == 404
        meta = json.loads(zw.handle("GET", "/zw/api/v1/meta").body)
        assert (meta["collector"], meta["routes"]) == (False, [])


def test_root_base_path() -> None:
    for zw in _zw(basePath="/"):
        assert zw.handle("GET", "/").status == 200
        assert zw.handle("GET", "/api/v1/meta").status == 200
        assert zw.handle("POST", "/collect", "", POST, BEACON).status == 204


def test_route_template_rule() -> None:
    assert is_route_template("/processes/:id")
    assert not is_route_template("/processes/4711")
    assert not is_route_template("/a b")


def test_csv_cell() -> None:
    assert csv_cell("a") == "a"
    assert csv_cell('a,"b"') == '"a,""b"""'
    assert csv_cell("=1+1") == "'=1+1"
    assert csv_cell("\tx") == "'\tx"


def test_the_rate_limiter_forgets_the_oldest_when_full() -> None:
    limiter = RateLimiter(1, max_keys=2)
    assert limiter.take("a", 0) is None
    assert limiter.take("b", 1) is None
    assert limiter.take("c", 2) is None  # "a" gave way
    assert limiter.take("a", 3) is None
    assert limiter.take("c", 3) == 60


def test_wsgi(zw: Zaehlwerk) -> None:
    app = wsgi_app(zw)
    started: list[Any] = []

    def start(status: str, headers: list[tuple[str, str]]) -> None:
        started.append((status, dict(headers)))

    environ = {
        "REQUEST_METHOD": "POST",
        "SCRIPT_NAME": "/zw",
        "PATH_INFO": "/collect",
        "QUERY_STRING": "",
        "REMOTE_ADDR": "198.51.100.4",
        "CONTENT_TYPE": "application/json",
        "CONTENT_LENGTH": str(len(BEACON)),
        "HTTP_SEC_FETCH_SITE": "same-origin",
        "wsgi.input": io.BytesIO(BEACON),
    }
    assert b"".join(app(environ, start)) == b""
    assert started[0][0] == "204 No Content"
    environ = {
        "REQUEST_METHOD": "GET",
        "PATH_INFO": "/zw/api/v1/meta",
        "wsgi.input": io.BytesIO(),
    }
    body = b"".join(app(environ, start))
    assert started[1][0] == "200 OK"
    assert json.loads(body)["collector_rejected"] == 0


def test_asgi(zw: Zaehlwerk) -> None:
    app = asgi_app(zw)
    sent: list[dict[str, Any]] = []
    events: Iterator[dict[str, Any]] = iter(
        [
            {"type": "http.request", "body": BEACON[:5], "more_body": True},
            {"type": "http.request", "body": BEACON[5:]},
        ]
    )

    async def receive() -> dict[str, Any]:
        return next(events)

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/zw/collect",
        "raw_path": b"/zw/collect",
        "query_string": b"",
        "headers": [
            (b"content-type", b"text/plain"),
            (b"sec-fetch-site", b"same-origin"),
        ],
        "client": ("198.51.100.5", 4000),
    }
    asyncio.run(app(scope, receive, send))
    assert sent[0]["status"] == 204
    assert (b"cache-control", b"no-store") in sent[0]["headers"]
    assert sent[1] == {"type": "http.response.body", "body": b""}


def test_a_query_cannot_inject_headers_into_the_redirect(zw: Zaehlwerk) -> None:
    res = zw.handle("GET", "/zw", "a=1\r\nSet-Cookie: x=1\tb")
    assert res.status == 308
    assert res.header("location") == "/zw/?a=1Set-Cookie: x=1b"
    assert all("\r" not in v and "\n" not in v for _, v in res.headers)


def test_a_header_with_a_line_break_is_refused_centrally() -> None:
    for zw in _zw(basePath="/"):
        with mock.patch(
            "zaehlwerk.http.dashboard.Dashboard.serve",
            return_value=HttpResponse(200, [("x-a", "b\r\nc: d")]),
        ):
            res = zw.handle("GET", "/")
    assert (res.status, res.body) == (500, b'{"error":"internal"}')


@pytest.mark.parametrize(
    "path",
    [
        "/zw/api/v1//meta",
        "//zw/api/v1/meta",
        "/zw/api/v1/meta/",
        "/zw/api/v1/../v1/meta",
        "/zw/api/v1%2Fmeta",
        "/zw/api%2Fv1/meta",
        "/zw//",
        "/zw/dashboard.js/",
    ],
)
def test_odd_paths_are_not_found(zw: Zaehlwerk, path: str) -> None:
    assert zw.handle("GET", path).status == 404


def test_host_with_a_default_port_matches_the_origin() -> None:
    for zw in _zw():
        for host in ("example.com:443", "EXAMPLE.com"):
            res = zw.handle(
                "POST",
                "/zw/collect",
                "",
                [("Host", host), ("Origin", "https://example.com"), POST[0]],
                BEACON,
            )
            assert res.status == 204


def test_wsgi_prefers_the_raw_uri(zw: Zaehlwerk) -> None:
    environ = {
        "REQUEST_METHOD": "GET",
        "PATH_INFO": "/zw/api/v1/meta",
        "RAW_URI": "/zw/api/v1%2Fmeta?x=1",
        "wsgi.input": io.BytesIO(),
    }
    status: list[str] = []
    wsgi_app(zw)(environ, lambda s, _h: status.append(s))
    assert status == ["404 Not Found"]


def test_asgi_stops_reading_a_huge_body_and_honours_root_path(zw: Zaehlwerk) -> None:
    sent: list[dict[str, Any]] = []
    reads = 0

    async def receive() -> dict[str, Any]:
        nonlocal reads
        reads += 1
        return {"type": "http.request", "body": b"x" * 40000, "more_body": True}

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/collect",
        "root_path": "/zw",
        "query_string": b"",
        "headers": [
            (b"content-type", b"text/plain"),
            (b"sec-fetch-site", b"same-origin"),
        ],
    }
    asyncio.run(asgi_app(zw)(scope, receive, send))
    assert reads == 2
    assert sent[0]["status"] == 413

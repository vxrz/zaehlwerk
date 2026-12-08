"""What every framework adapter must do, checked through its own test client.

Each adapter test builds the same small application (the routes below) in
its framework and hands this module a `Client`. The checks are the same for
all, because the adapters hold no behaviour (decision 0005): the dashboard,
a stats query behind `authorize`, the collector, the forwarded headers, the
route templates of recorded views, and `track()` finding its request.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Protocol

from zaehlwerk import Zaehlwerk, ZwWarning

BEACON = b'{"route":"/monitors"}'
BEACON_HEADERS = {"Content-Type": "text/plain", "Sec-Fetch-Site": "same-origin"}
HTML = "text/html; charset=utf-8"


@dataclass
class Reply:
    status: int
    headers: dict[str, str]  # lower-case names
    body: bytes


class Client(Protocol):
    def get(self, path: str, headers: dict[str, str] | None = None) -> Reply: ...

    def post(self, path: str, body: bytes, headers: dict[str, str]) -> Reply: ...

    def post_lines(self, path: str, body: bytes, lines: list[tuple[str, str]]) -> Reply:
        """A POST whose header lines may repeat. A WSGI server joins repeated
        lines with `, ` before the app sees them; its clients do the same."""
        ...


@dataclass
class Host:
    """A core on an in-memory database, and what the callbacks saw."""

    zw: Zaehlwerk
    conn: sqlite3.Connection
    #: The request objects `authorize` and `identify` got.
    authorized: list[Any] = field(default_factory=list)
    identified: list[Any] = field(default_factory=list)
    warnings: list[ZwWarning] = field(default_factory=list)

    def events(self) -> list[tuple[str, str]]:
        return [
            (kind, name)
            for kind, name in self.conn.execute(
                "SELECT kind, name FROM zw_events ORDER BY id"
            )
        ]


@contextmanager
def host(**extra: Any) -> Iterator[Host]:
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    authorized: list[Any] = []
    identified: list[Any] = []
    warnings: list[ZwWarning] = []

    def authorize(request: Any, action: str) -> bool:
        authorized.append(request)
        headers = getattr(request, "headers", {})
        return bool(headers.get("x-admin") == "yes")

    def identify(request: Any) -> str | None:
        identified.append(request)
        headers = getattr(request, "headers", {})
        return str(headers.get("x-user")) if headers.get("x-user") else None

    config = {
        "profile": "product",
        "database": conn,
        "app": "shop",
        "jobs": "manual",
        "authorize": authorize,
        "identify": identify,
        "onWarning": warnings.append,
        "props": {"report.exported": ["format"]},
        "collector": {"routes": ["/monitors"]},
        **extra,
    }
    h = Host(Zaehlwerk(config), conn, authorized, identified, warnings)
    try:
        yield h
    finally:
        h.zw.close()
        conn.close()


def join_lines(lines: list[tuple[str, str]]) -> dict[str, str]:
    """Repeated header lines as a WSGI server delivers them: one value."""
    out: dict[str, str] = {}
    for name, value in lines:
        out[name] = f"{out[name]}, {value}" if name in out else value
    return out


def check_dashboard(client: Client) -> None:
    # `basePath` redirects to its slash, the page and its bundle are served.
    assert client.get("/zw").status == 308
    page = client.get("/zw/")
    assert page.status == 200
    assert page.headers["content-type"].startswith("text/html")
    assert "content-security-policy" in page.headers
    script = client.get("/zw/dashboard.js")
    assert script.status == 200
    assert "javascript" in script.headers["content-type"]
    assert len(script.body) > 1000
    assert client.get("/zw/nothing-here").status == 404


def check_stats(client: Client, h: Host) -> None:
    query = "/zw/api/v1/stats?metrics=events&period=7d"
    # `authorize` decides, and it got the framework's own request object.
    assert client.get(query).status == 403
    ok = client.get(query, {"X-Admin": "yes"})
    assert ok.status == 200
    assert ok.headers["content-type"].startswith("application/json")
    assert json.loads(ok.body)["profile"] == "product"
    assert len(h.authorized) == 2
    assert {type(r) for r in h.authorized} == {type(h.authorized[0])}
    assert not isinstance(h.authorized[0], dict | str)
    assert h.authorized[0].headers.get("x-admin") is None
    assert h.authorized[1].headers.get("x-admin") == "yes"
    # Nothing the mount answered counts as a page view.
    assert h.events() == []


def check_collector(client: Client, h: Host) -> None:
    res = client.post("/zw/collect", BEACON, BEACON_HEADERS)
    assert res.status == 204
    assert h.events() == [("view", "/monitors")]
    # The collector is public: no `authorize` call, and a bad beacon is dropped.
    assert h.authorized == []
    client.post("/zw/collect", b'{"route":"/orders/42"}', BEACON_HEADERS)
    assert h.events() == [("view", "/monitors")]
    assert client.post("/zw/collect", b"x" * 70_000, BEACON_HEADERS).status == 413


def check_forwarded(make: Callable[[Host], Client]) -> None:
    """Four beacons from one connection, a rate limit of two per client.
    Without `trustProxy` the `X-Forwarded-For` header does not make them
    different clients; with it, it does."""
    for trust, statuses in ((False, [204, 204, 429, 429]), (1, [204] * 4)):
        with host(
            trustProxy=trust, collector={"routes": ["/monitors"], "rateLimit": 2}
        ) as h:
            client = make(h)
            got = [
                client.post(
                    "/zw/collect",
                    BEACON,
                    {**BEACON_HEADERS, "X-Forwarded-For": f"203.0.113.{i}"},
                ).status
                for i in range(4)
            ]
            assert got == statuses


def check_repeated_forwarded(make: Callable[[Host], Client]) -> None:
    """`X-Forwarded-For` sent as two lines is one list, `client, proxy`: with
    `trustProxy: 1` the client is the last entry (the one the proxy added),
    whatever the first line claims. Four beacons that all start with the
    same forged entry are four clients; without `trustProxy` they are one."""
    for trust, statuses in ((False, [204, 204, 429, 429]), (1, [204] * 4)):
        with host(
            trustProxy=trust, collector={"routes": ["/monitors"], "rateLimit": 2}
        ) as h:
            client = make(h)
            got = [
                client.post_lines(
                    "/zw/collect",
                    BEACON,
                    [
                        *BEACON_HEADERS.items(),
                        ("X-Forwarded-For", "198.51.100.250"),
                        ("X-Forwarded-For", f"203.0.113.{i}"),
                    ],
                ).status
                for i in range(4)
            ]
            assert got == statuses


def check_encoded_path(client: Client) -> None:
    """A path is matched as sent: `%2F` is not a slash, so it names no
    endpoint, where the plain path does."""
    admin = {"X-Admin": "yes"}
    assert client.get("/zw/api/v1/meta", admin).status == 200
    assert client.get("/zw/api%2Fv1/meta", admin).status == 404
    assert client.get("/zw/api/v1%2Fmeta", admin).status == 404


def check_views(client: Client, h: Host) -> None:
    """The router's template is recorded, never the raw path; only HTML
    pages are views; `track()` and `identify` find the request."""
    assert client.get("/orders/4711").status == 200
    assert client.get("/files/a/b/c.txt").status == 200
    assert client.get("/api/items").status == 200  # JSON: not a view
    assert client.get("/missing").status == 404  # no route, no view
    h.zw.idle()
    names = h.events()
    assert ("view", "/orders/:id") in names
    assert ("view", "/files/*") in names
    assert all("4711" not in name and "c.txt" not in name for _k, name in names)
    assert not any(name in ("/api/items", "/missing") for _k, name in names)
    assert not any(name.startswith("/zw") for _k, name in names)

    before = len(h.identified)
    assert client.get("/export", {"X-User": "u-1"}).status == 200
    events = h.events()
    assert ("event", "report.exported") in events
    assert ("view", "/export") in events
    (props,) = h.conn.execute(
        "SELECT props FROM zw_events WHERE name = 'report.exported'"
    ).fetchone()
    assert props == '{"format":"pdf"}'  # `ignored` was not on the allow-list
    # `identify` ran for the view and for track(), each with the request.
    seen = h.identified[before:]
    assert len(seen) >= 2
    assert all(r.headers.get("x-user") == "u-1" for r in seen)
    (visitors,) = h.conn.execute(
        "SELECT COUNT(DISTINCT visitor) FROM zw_events WHERE name IN "
        "('report.exported', '/export')"
    ).fetchone()
    assert visitors == 1  # the same person behind both
    assert h.warnings == []

"""The core: record(), track() and what they store."""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Iterator
from typing import Any

import pytest

from zaehlwerk import (
    RecordInput,
    RequestContext,
    Zaehlwerk,
    ZaehlwerkConfigError,
    ZwWarning,
)
from zaehlwerk.store import META_DAY_CLOSE_LAST

AT = 1_796_116_530_123  # 2026-12-01T09:15:30.123Z
UA = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0"


class Harness:
    def __init__(self, **config: Any) -> None:
        # The scheduler thread uses the connection.
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.warnings: list[ZwWarning] = []
        self.clock = AT
        full: dict[str, Any] = {
            "profile": "product",
            "database": self.conn,
            "app": "steward",
            "onWarning": self.warnings.append,
            "now": lambda: self.clock,
            "identify": lambda req: (req or {}).get("user"),
            **config,
        }
        if full["profile"] == "public-site":
            del full["identify"]  # it identifies by address, not by user id
        self.zw = Zaehlwerk(full)

    def rows(self) -> list[dict[str, Any]]:
        cur = self.conn.execute("SELECT * FROM zw_events ORDER BY id")
        names = [d[0] for d in cur.description]
        return [dict(zip(names, r, strict=True)) for r in cur.fetchall()]


@pytest.fixture
def h() -> Iterator[Harness]:
    harness = Harness()
    yield harness
    harness.zw.close()


def _view(route: str | None = "/p/:id", **kw: Any) -> RecordInput:
    base: dict[str, Any] = {
        "headers": {"user-agent": UA},
        "remote_address": "203.0.113.7",
        "request": {"user": "u-anna"},
        "method": "GET",
        "route": route,
        "status": 200,
        "content_type": "text/html; charset=utf-8",
    }
    return RecordInput(**{**base, **kw})


def test_a_view_is_stored_with_the_template_and_no_identity(h: Harness) -> None:
    res = h.zw.record(
        _view(headers={"user-agent": UA, "Referer": "https://Example.org/a?x=1"})
    )
    assert res.recorded
    (row,) = h.rows()
    assert row["name"] == "/p/:id"
    assert row["kind"] == "view"
    assert row["ts"] == AT // 3_600_000 * 3_600_000  # product: hour
    assert re.fullmatch(r"[0-9a-f]{32}", row["visitor"])
    assert row["referrer_host"] == "example.org"
    stored = repr(h.conn.execute("SELECT * FROM zw_events").fetchall())
    for secret in ("u-anna", "203.0.113.7", "ZwConformance", "x=1"):
        assert secret not in stored


@pytest.mark.parametrize(
    ("kw", "reason"),
    [
        ({"method": "POST"}, "not_a_view"),
        ({"method": "HEAD"}, "not_a_view"),
        ({"status": 404}, "not_a_view"),
        ({"content_type": "application/json"}, "not_a_view"),
        ({"headers": {"user-agent": UA, "Sec-Purpose": "prefetch"}}, "not_a_view"),
        ({"route": None}, "no_route"),
        ({"route": ""}, "no_route"),
        ({"route": "/*"}, "catch_all"),
        ({"headers": {"user-agent": "Googlebot/2.1"}}, "bot"),
    ],
)
def test_requests_that_are_not_views(
    h: Harness, kw: dict[str, Any], reason: str
) -> None:
    res = h.zw.record(_view(**kw))
    assert (res.recorded, res.reason) == (False, reason)
    assert h.rows() == []


def test_a_catch_all_after_a_prefix_is_recorded_as_the_prefix(h: Harness) -> None:
    assert h.zw.record(_view("/files/{*splat}")).recorded
    assert h.rows()[0]["name"] == "/files/*"


def test_excluded_routes_are_not_recorded() -> None:
    h = Harness(routes={"exclude": ["/health", "/internal/*", re.compile(r"^/x/\d+$")]})
    for route in ("/health", "/internal/a", "/x/12"):
        assert h.zw.record(_view(route)).reason == "excluded"
    assert h.zw.record(_view("/healthy")).recorded


def test_views_none_and_a_views_rule() -> None:
    assert Harness(views="none").zw.record(_view()).reason == "not_a_view"
    h = Harness(views=lambda r: r.route == "/yes")
    assert h.zw.record(_view("/no")).reason == "not_a_view"
    assert h.zw.record(_view("/yes", content_type=None)).recorded


def test_track_filters_props_by_the_allow_list() -> None:
    h = Harness(props={"report.exported": ["format"]})
    ctx = RequestContext(headers={"user-agent": UA}, remote_address="203.0.113.7")
    h.zw.track(
        "report.exported", {"format": "pdf", "secret": "a@b.example"}, request=ctx
    )
    h.zw.track("report.opened", {"format": "csv"}, request=ctx)
    a, b = h.rows()
    assert a["props"] == '{"format":"pdf"}'
    assert b["props"] is None
    assert "a@b.example" not in repr(
        h.conn.execute("SELECT * FROM zw_events").fetchall()
    )


def test_track_uses_the_current_request(h: Harness) -> None:
    with h.zw.with_request(
        RequestContext(headers={"user-agent": UA}, request={"user": "u1"})
    ):
        h.zw.track("a.b")
    h.zw.track("a.b")  # no request: no visitor
    first, second = h.rows()
    assert first["visitor"] is not None
    assert second["visitor"] is None


def test_an_event_without_a_person_reads_no_request() -> None:
    h = Harness(eventsWithoutPerson=["monitor.ran"])
    ctx = RequestContext(
        headers={
            "user-agent": "Mozilla/5.0 Phone Mobile",
            "x-forwarded-for": "198.51.100.1",
        },
        remote_address="203.0.113.7",
        request={"user": "u1"},
    )
    h.zw.track("monitor.ran", request=ctx)
    (row,) = h.rows()
    assert row["visitor"] is None
    assert row["device"] == "desktop"  # the user agent was not read
    assert h.warnings == []  # nor the forwarding header


def test_forwarded_for_without_trust_proxy_warns_once(h: Harness) -> None:
    ctx = RequestContext(
        headers={"user-agent": UA, "X-Forwarded-For": "198.51.100.1"},
        remote_address="203.0.113.7",
    )
    h.zw.track("a.b", request=ctx)
    h.zw.track("a.b", request=ctx)
    assert [w.code for w in h.warnings] == ["forwarded_for_ignored"]


def test_trust_proxy_takes_the_address_from_the_chain() -> None:
    plain = Harness(profile="public-site")
    proxied = Harness(profile="public-site", trustProxy=1)
    for harness in (plain, proxied):
        for xff in ("198.51.100.1", "198.51.100.2"):
            harness.zw.track(
                "a.b",
                request=RequestContext(
                    headers={"user-agent": UA, "x-forwarded-for": xff},
                    remote_address="203.0.113.7",
                ),
            )
    assert len({r["visitor"] for r in plain.rows()}) == 1
    assert len({r["visitor"] for r in proxied.rows()}) == 2


def test_a_closed_day_records_nothing_that_needs_a_hash(h: Harness) -> None:
    h.zw.record(_view())  # creates the salt of the day
    h.conn.execute("DELETE FROM zw_salt")
    h.conn.execute(
        "UPDATE zw_meta SET value = '2026-12-01' WHERE name = ?", [META_DAY_CLOSE_LAST]
    )
    h.conn.commit()
    assert h.zw.record(_view()).reason == "day_closed"
    h.zw.track("a.b", request=RequestContext(request={"user": "u"}))
    assert len(h.rows()) == 1
    # an event without a visitor needs no salt, and is still recorded
    h.zw.track("a.b")
    assert len(h.rows()) == 2


def test_the_host_clock_must_return_integer_milliseconds() -> None:
    h = Harness(now=lambda: 1.5)
    with pytest.raises(TypeError, match="integer milliseconds"):
        h.zw.track("a.b")


def test_a_closed_core_refuses_work(h: Harness) -> None:
    h.zw.close()
    with pytest.raises(RuntimeError, match="closed"):
        h.zw.track("a.b")


def test_a_database_of_an_unknown_kind_names_the_setting() -> None:
    with pytest.raises(ZaehlwerkConfigError) as info:
        Zaehlwerk({"profile": "product", "database": object()})
    assert info.value.setting == "database"


def test_workforce_keeps_the_day_in_the_timestamp() -> None:
    h = Harness(profile="workforce")
    h.zw.record(_view())
    assert h.rows()[0]["ts"] == AT // 86_400_000 * 86_400_000
    assert h.rows()[0]["referrer_host"] is None

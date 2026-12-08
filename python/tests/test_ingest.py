"""Ingestion rules: hash layout, closed days, props, device, time."""

from __future__ import annotations

import hashlib

import pytest

from zaehlwerk import DayClosedError, load_profiles
from zaehlwerk.ingest import (
    Identity,
    IngestContext,
    TrackInput,
    ViewInput,
    classify_device,
    filter_props,
    ingest,
    memory_salt_source,
    truncate_ts,
    utc_day,
    visitor_hash,
)

AT = 1_796_116_530_123
SALT = bytes(range(32))


class Salts:
    def __init__(self, salt: bytes | None = SALT) -> None:
        self.salt = salt

    def salt_for(self, day: str) -> bytes | None:
        return self.salt


def _ctx(profile: str = "product", salt: bytes | None = SALT) -> IngestContext:
    return IngestContext(
        profile=load_profiles().profiles[profile],
        app="app",
        props={"e": ["a", "b"]},
        salts=Salts(salt),
    )


def test_the_hash_follows_the_byte_layout_of_the_spec() -> None:
    user = hashlib.sha256(SALT + b"app\x00u:anna").digest()[:16].hex()
    addr = hashlib.sha256(SALT + b"app\x00a:198.51.100.1\x00UA").digest()[:16].hex()
    assert (
        visitor_hash(["user_id"], Identity(user_id="anna"), "app", AT, Salts()) == user
    )
    assert (
        visitor_hash(
            ["ip_ua"], Identity(ip="198.51.100.1", user_agent="UA"), "app", AT, Salts()
        )
        == addr
    )
    # The first allowed source that is available wins; none gives no hash.
    both = Identity(user_id="anna", ip="198.51.100.1", user_agent="UA")
    assert visitor_hash(["user_id", "ip_ua"], both, "app", AT, Salts()) == user
    assert visitor_hash(["ip_ua", "user_id"], both, "app", AT, Salts()) == addr
    assert (
        visitor_hash(["user_id"], Identity(ip="198.51.100.1"), "app", AT, Salts())
        is None
    )


def test_a_closed_day_raises_and_a_bad_salt_is_refused() -> None:
    with pytest.raises(DayClosedError) as info:
        visitor_hash(["user_id"], Identity(user_id="a"), "app", AT, Salts(None))
    assert info.value.day == "2026-12-01"
    with pytest.raises(TypeError, match="32 bytes"):
        visitor_hash(["user_id"], Identity(user_id="a"), "app", AT, Salts(b"short"))
    # no identity: the salt is not even asked for
    assert visitor_hash(["user_id"], Identity(), "app", AT, Salts(None)) is None


def test_memory_salts_are_stable_per_day_and_differ_between_days() -> None:
    s = memory_salt_source()
    assert s.salt_for("2026-12-01") == s.salt_for("2026-12-01")
    assert s.salt_for("2026-12-01") != s.salt_for("2026-12-02")


def test_time_helpers() -> None:
    assert utc_day(AT) == "2026-12-01"
    assert utc_day(-1) == "1969-12-31"
    assert truncate_ts(AT, "hour") == 1_796_115_600_000
    assert truncate_ts(AT, "day") == 1_796_083_200_000
    assert truncate_ts(-1, "hour") == -3_600_000


def test_props_keep_allow_listed_keys_with_small_primitive_values() -> None:
    props = {"a": "x" * 64, "b": float("nan"), "c": 1, "d": {"no": 1}}
    assert filter_props(props, ["a", "b", "c", "d"]) == {"a": "x" * 64, "c": 1}
    assert filter_props({"a": "x" * 65}, ["a"]) is None
    assert filter_props({"a": "😀" * 33}, ["a"]) is None  # 66 UTF-16 units
    assert filter_props({"a": True, "b": None}, ["a", "b"]) == {"a": True}
    assert filter_props(props, None) is None
    assert filter_props(None, ["a"]) is None
    # the allow-list's order, but integer-like keys first, as in JavaScript
    assert list(
        filter_props({"b": 1, "a": 2, "10": 3, "2": 4}, ["b", "a", "10", "2"]) or {}
    ) == [
        "2",
        "10",
        "b",
        "a",
    ]


def test_devices() -> None:
    assert classify_device(None) == "desktop"
    assert classify_device("Mozilla/5.0 (iPad; CPU OS 17)") == "tablet"
    assert classify_device("Mozilla/5.0 (Linux; Android 13) Mobile Safari") == "mobile"
    assert classify_device("Mozilla/5.0 (Linux; Android 13) Safari") == "tablet"
    assert classify_device("Mozilla/5.0 (Windows Phone 10.0)") == "mobile"
    assert classify_device("Mozilla/5.0 (iPhone)") == "mobile"


def test_a_view_without_a_route_is_not_recorded() -> None:
    assert ingest(ViewInput(route=None, at=AT), _ctx()) is None
    assert ingest(ViewInput(route="", at=AT), _ctx()) is None


def test_bad_input_is_refused() -> None:
    with pytest.raises(TypeError, match="at must be"):
        ingest(ViewInput(route="/a", at=1.5), _ctx())  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="at must be"):
        ingest(ViewInput(route="/a", at=True), _ctx())
    with pytest.raises(TypeError, match="event name"):
        ingest(TrackInput(name="", at=AT), _ctx())


def test_an_event_keeps_its_name_props_and_no_referrer() -> None:
    row = ingest(
        TrackInput(
            name="e", at=AT, props={"a": 1, "z": 2}, user_id="u", user_agent="UA"
        ),
        _ctx(),
    )
    assert row is not None
    assert row.props == {"a": 1}
    assert row.referrer_host is None
    assert row.visitor is not None

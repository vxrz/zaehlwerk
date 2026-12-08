"""Python computes what the TypeScript SDK computes.

The fixtures in `tests/fixtures/` were produced by the TypeScript
implementation (`ingest`, `clientIp`, `recordedRoute`, `isBot`, `new URL`)
with a fixed salt of the bytes 1 to 32: the hashes, rows and answers here
are its output, not Python's.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from zaehlwerk import load_profiles
from zaehlwerk.ingest import (
    CountryLookup,
    IngestContext,
    TrackInput,
    ViewInput,
    ingest,
    props_json,
    referrer_host,
)
from zaehlwerk.request import client_ip, is_bot, recorded_route

FIXTURES = Path(__file__).parent / "fixtures"
SALT = bytes(range(1, 33))


class FixedSalt:
    def salt_for(self, day: str) -> bytes | None:
        return SALT


def _load(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text("utf-8"))


@pytest.mark.parametrize("case", _load("ts_rows.json"), ids=lambda c: c["label"])
def test_ingest_gives_the_rows_of_the_typescript_sdk(case: dict[str, Any]) -> None:
    i = case["input"]
    common = {
        "at": i["at"],
        "ip": i.get("ip"),
        "user_agent": i.get("userAgent"),
        "user_id": i.get("userId"),
    }
    input_: ViewInput | TrackInput = (
        ViewInput(route=i["route"], referrer=i.get("referrer"), **common)
        if i["kind"] == "view"
        else TrackInput(name=i["name"], props=i.get("props"), **common)
    )
    ctx = IngestContext(
        profile=load_profiles().profiles[case["profile"]],
        app="steward",
        props={
            "report.exported": ["format", "n", "7", "ok", "big", "long", "__proto__"]
        },
        salts=FixedSalt(),
        country=CountryLookup(True, lambda _ip: "de") if case["country"] else None,
    )
    row = ingest(input_, ctx)
    want = case["row"]
    assert row is not None
    assert {
        "ts": row.ts,
        "app": row.app,
        "kind": row.kind,
        "name": row.name,
        "visitor": row.visitor,
        "referrer_host": row.referrer_host,
        "country": row.country,
        "device": row.device,
    } == {
        k: want[k]
        for k in (
            "ts",
            "app",
            "kind",
            "name",
            "visitor",
            "referrer_host",
            "country",
            "device",
        )
    }
    # The stored text, byte for byte: key order and number format included.
    assert (None if row.props is None else props_json(row.props)) == case["propsText"]


def test_referrer_hosts_match_new_url() -> None:
    cases = _load("referrers.json")
    expected = _load("referrers.expected.json")
    assert len(cases) == len(expected)
    for text, want in zip(cases, expected, strict=True):
        assert referrer_host(text) == want, text


def test_client_ip_matches_the_typescript_sdk() -> None:
    for c in _load("ts_request.json")["ip"]:
        got = client_ip(c["forwarded"], c["remote"], c["trust"])
        assert got == c["result"], c


def test_recorded_route_matches_the_typescript_sdk() -> None:
    for c in _load("ts_request.json")["routes"]:
        assert recorded_route(c["route"]) == c["result"], c


def test_is_bot_matches_the_typescript_sdk() -> None:
    for c in _load("ts_request.json")["bots"]:
        assert is_bot(c["ua"]) is c["result"], c

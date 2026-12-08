"""The HTTP handler answers as the TypeScript SDK's does.

`fixtures/ts_http.json` was produced by the TypeScript SDK (see
`fixtures/gen-ts-http.test.ts`, regenerated with
`fixtures/regen-ts-http.sh`): 16 events, a job run, then about 220 requests
to the handler for three configurations (the whole API with every refusal,
the dashboard's files with their caching, and the collector's origins,
media types, sizes, bodies, route templates and rate limits). Here the same
events and requests go through `Zaehlwerk.handle` on SQLite and, with
`ZW_TEST_PG_URL`, PostgreSQL, and status, headers and body of every answer
must be the same.

The requests carry a `Host` header because the TypeScript handler's request
URL has the same host; `handle` has no URL and reads the header.
"""

from __future__ import annotations

import hashlib
import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from scenario_runner import BACKENDS, Clock

from zaehlwerk import HttpRequest, RecordInput, RequestContext, Zaehlwerk

FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "ts_http.json").read_text("utf-8")
)
UA = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0"
UA_MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148"
PG = os.environ.get("ZW_TEST_PG_URL")


def _ms(iso: str) -> int:
    return round(
        datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(UTC).timestamp()
        * 1000
    )


def _cases() -> list[Any]:
    out = []
    for case in FIXTURE["cases"]:
        for backend in ("sqlite", "postgres"):
            marks = (
                []
                if backend == "sqlite" or PG
                else [pytest.mark.skip(reason="ZW_TEST_PG_URL is not set")]
            )
            out.append(
                pytest.param(
                    case, backend, id=f"{case['label']}-{backend}", marks=marks
                )
            )
    return out


def _session_key(request: HttpRequest, _ctx: object) -> str | None:
    value = request.header("x-session")
    if value == "boom":
        raise RuntimeError("invented")
    return value


def _config(case: dict[str, Any], db: Any, clock: Clock) -> dict[str, Any]:
    config: dict[str, Any] = {
        "profile": case["profile"],
        "database": db.database,
        "tablePrefix": db.prefix,
        "app": "steward",
        "jobs": "manual",
        "props": {"report.exported": ["format"]},
        "eventsWithoutPerson": [],
        "authorize": lambda r, action: (
            action in (r.header("x-rights") or "").split(",")
        ),
        "now": clock,
        "onWarning": lambda _w: None,
        **case["config"],
    }
    if case["profile"] != "public-site":
        config["identify"] = lambda r: (
            r.header("x-user") if isinstance(r, HttpRequest) else r.get("user")
        )
    collector = config.get("collector")
    if isinstance(collector, dict) and collector.get("rateLimitKey") == "header":
        config["collector"] = {**collector, "rateLimitKey": _session_key}
    return config


def _seed(zw: Zaehlwerk, clock: Clock) -> None:
    for e in FIXTURE["events"]:
        clock.ms = _ms(e["at"])
        headers = {"user-agent": UA_MOBILE if e.get("mobile") else UA}
        if "route" in e:
            zw.record(
                RecordInput(
                    headers=headers,
                    remote_address="198.51.100.7",
                    request={"user": e["user"]},
                    route=e["route"],
                    content_type="text/html",
                    at=clock.ms,
                )
            )
        else:
            zw.track(
                e["name"],
                {"format": "pdf"},
                request=RequestContext(
                    headers=headers,
                    remote_address="198.51.100.7",
                    request={"user": e["user"]},
                ),
            )


@pytest.mark.parametrize(("case", "backend"), _cases())
def test_answers_are_the_typescript_handlers(
    case: dict[str, Any], backend: str
) -> None:
    with BACKENDS[backend]() as db:
        clock = Clock(_ms(FIXTURE["events"][0]["at"]))
        with Zaehlwerk(_config(case, db, clock)) as zw:
            _seed(zw, clock)
            clock.ms = _ms("2026-12-03T00:10:00Z")
            zw.run_jobs(clock.ms)
            for i, r in enumerate(case["requests"]):
                at = _ms(r.get("at", FIXTURE["now"]))
                if at != clock.ms:
                    # As in the generator: let the overdue day close finish.
                    clock.ms = at
                    zw.record(RecordInput(method="POST", route="/prime"))
                    zw.idle()
                if r.get("op") == "jobs":
                    zw.run_jobs(clock.ms)
                    continue
                headers = (
                    [tuple(p) for p in FIXTURE["request_headers"][r["h"]]]
                    if "h" in r
                    else []
                )
                res = zw.handle(
                    r["m"],
                    r["p"],
                    r.get("q", ""),
                    headers,
                    r["b"].encode("utf-8") if r["m"] == "POST" and "b" in r else b"",
                    remote_address=r.get("r"),
                )
                where = f"request {i + 1}: {r['m']} {r['p']}?{r.get('q', '')}"
                assert res.status == r["s"], where
                want = FIXTURE["response_headers"][r["rh"]]
                got = dict(res.headers)
                assert len(got) == len(res.headers), where
                assert got == want, where
                if "sha256" in r:
                    assert hashlib.sha256(res.body).hexdigest() == r["sha256"], where
                else:
                    text = FIXTURE["bodies"][r["o"]] if "o" in r else ""
                    assert res.body.decode("utf-8") == text, where

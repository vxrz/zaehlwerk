"""The query layer gives the answers the TypeScript SDK gives.

`fixtures/ts_query.json` was produced by the TypeScript SDK (see
`fixtures/gen-ts-query.test.ts`, regenerated with
`fixtures/regen-ts-query.sh`): about 200 events over three days, one job
run, then 31 questions, answers and refusals, for four configurations. The
events include non-ASCII values and an exact tie that UTF-8 and UTF-16
order break differently, and the `workforce` case hides suppressed rows.
Here the same events go through the Python SDK on SQLite and, with
`ZW_TEST_PG_URL`, PostgreSQL, and every answer must be the same JSON, key
order included, and so must the access log.
"""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from scenario_runner import BACKENDS, Clock

from zaehlwerk import RecordInput, RequestContext, Zaehlwerk

FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "ts_query.json").read_text("utf-8")
)
UA_DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0"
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


def _replay(zw: Zaehlwerk, clock: Clock) -> None:
    for e in FIXTURE["events"]:
        clock.ms = _ms(e["at"])
        ctx = RequestContext(
            headers={
                "user-agent": UA_MOBILE if e.get("mobile") else UA_DESKTOP,
                **({"referer": e["referrer"]} if "referrer" in e else {}),
            },
            remote_address=e.get("ip", "198.51.100.7"),
            request={"user": e.get("user")},
        )
        if "route" in e:
            zw.record(
                RecordInput(
                    headers=ctx.headers,
                    remote_address=ctx.remote_address,
                    request=ctx.request,
                    route=e["route"],
                    content_type="text/html",
                    at=clock.ms,
                )
            )
        else:
            zw.track(e["name"], e.get("props"), request=ctx)


@pytest.mark.parametrize(("case", "backend"), _cases())
def test_answers_are_the_typescript_sdks(case: dict[str, Any], backend: str) -> None:
    with BACKENDS[backend]() as db:
        clock = Clock(_ms(FIXTURE["events"][0]["at"]))
        config: dict[str, Any] = {
            "profile": case["profile"],
            "database": db.database,
            "tablePrefix": db.prefix,
            "app": "steward",
            "jobs": "manual",
            "props": FIXTURE["props"],
            "modules": {"depth": case["depth"]},
            "eventsWithoutPerson": ["webhook.received"],
            "onWarning": lambda _w: None,
            "now": clock,
        }
        if "k" in case:
            config["k"] = case["k"]
        if case["profile"] != "public-site":
            config["identify"] = lambda req: (req or {}).get("user")
        if case["country"]:
            config["country"] = lambda ip: "AT" if ip == "203.0.113.9" else "DE"
        with Zaehlwerk(config) as zw:
            _replay(zw, clock)
            clock.ms = _ms(FIXTURE["run"])
            zw.run_jobs(clock.ms)
            clock.ms = _ms(FIXTURE["asked"])
            for i, (question, want) in enumerate(
                zip(FIXTURE["questions"], case["answers"], strict=True)
            ):
                got = zw.ask("admin@invented.example", question)
                assert json.dumps(got) == json.dumps(want), (
                    f"question {i + 1} {json.dumps(question)}"
                )
            log = db.all(
                f"SELECT at, actor, action, question, outcome "
                f"FROM {db.prefix}access_log ORDER BY id"
            )
        assert [r["outcome"] for r in log] == case["outcomes"]
        if log:
            assert [r["question"] for r in log] == FIXTURE["access_questions"]
            assert {(int(r["at"]), r["actor"], r["action"]) for r in log} == {
                (clock.ms, "admin@invented.example", "stats")
            }

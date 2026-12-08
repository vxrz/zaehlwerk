"""The jobs give the rows the TypeScript SDK's jobs give.

`fixtures/ts_jobs.json` was produced by the TypeScript SDK (see
`fixtures/gen-ts-jobs.test.ts`): it replays one list of events and job runs
and records the tables after every run. Here the same events go through the
Python SDK on SQLite and, with `ZW_TEST_PG_URL`, PostgreSQL, and every table
must match. `rollup_day` has hundreds of rows per day, so the fixture keeps
rows in full only for the `workforce` case; for the others it keeps, per
table and run, the row count and the SHA-256 of the rows as compact JSON
(arrays in column order, SQLite's row order).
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

from zaehlwerk import RecordInput, RequestContext, Zaehlwerk

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "ts_jobs.json").read_text())
UA_DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0"
UA_MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148"
PG = os.environ.get("ZW_TEST_PG_URL")


def _ms(iso: str) -> int:
    return round(
        datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(UTC).timestamp()
        * 1000
    )


def _sort_key(row: list[Any]) -> list[tuple[int, Any]]:
    """SQLite's order: NULL, then numbers, then text by its bytes."""
    return [
        (0, 0) if v is None else (1, v) if isinstance(v, int) else (2, v.encode())
        for v in row
    ]


def _rows(db: Any, table: str, cols: str) -> list[list[Any]]:
    sql = f"SELECT {cols} FROM zw_{table}"
    out = [list(r.values()) for r in db.all(sql)]
    return sorted((list(map(_plain, r)) for r in out), key=_sort_key)


def _plain(v: Any) -> Any:
    return int(v) if isinstance(v, bool) else v


def _digest(rows: list[list[Any]]) -> dict[str, Any]:
    text = json.dumps(rows, separators=(",", ":"), ensure_ascii=False)
    return {"count": len(rows), "sha256": hashlib.sha256(text.encode()).hexdigest()}


def _check(table: str, run: Any, got: list[list[Any]], want: Any) -> None:
    """Compares one table after one run: rows in full, or their count and
    digest. A mismatch shows the table, the run and the Python rows."""
    if isinstance(want, list):
        same, shown = got == want, f"expected {want[:40]}"
    else:
        same, shown = _digest(got) == want, f"expected {want}"
    assert same, (
        f"{table} after the run at {run}: {shown}; "
        f"Python has {len(got)} rows: {got[:40]}"
    )


def _timeline() -> list[tuple[int, str, dict[str, Any] | str]]:
    items: list[tuple[int, str, dict[str, Any] | str]] = [
        (_ms(e["at"]), "event", e) for e in FIXTURE["events"]
    ]
    items += [(_ms(r), "run", r) for r in FIXTURE["runs"]]
    # A run goes after the events of its own instant, as in the generator.
    return sorted(items, key=lambda i: (i[0], i[1] == "run"))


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


@pytest.mark.parametrize(("case", "backend"), _cases())
def test_jobs_give_the_rows_of_the_typescript_sdk(
    case: dict[str, Any], backend: str
) -> None:
    cols = FIXTURE["columns"]
    hashed_col = "CASE WHEN visitor IS NULL THEN 0 ELSE 1 END AS hashed"
    with BACKENDS[backend]() as db:
        clock = Clock(_ms(FIXTURE["events"][0]["at"]))
        config: dict[str, Any] = {
            "profile": case["profile"],
            "database": db.database,
            "tablePrefix": db.prefix,
            "app": "steward",
            "jobs": "manual",
            "props": case["props"],
            "modules": {"depth": case["depth"]},
            "eventsWithoutPerson": ["webhook.received"],
            "onWarning": lambda _w: None,
            "now": clock,
        }
        if case["profile"] != "public-site":
            config["identify"] = lambda req: (req or {}).get("user")
        if case["country"]:
            config["country"] = lambda _ip: "de"
        step = 0
        with Zaehlwerk(config) as zw:
            for at, kind, item in _timeline():
                clock.ms = at
                if kind == "run":
                    zw.run_jobs(at)
                    zw.idle()
                    want = case["steps"][step]
                    assert want["run"] == item
                    for table, columns in (
                        ("rollup_hour", cols["rollup_hour"]),
                        ("rollup_day", cols["rollup_day"]),
                        ("events", "ts, kind, name, " + hashed_col),
                        ("salt", "day"),
                    ):
                        _check(table, item, _rows(db, table, columns), want[table])
                    step += 1
                    continue
                assert isinstance(item, dict)
                ctx = RequestContext(
                    headers={
                        "user-agent": UA_MOBILE if item.get("mobile") else UA_DESKTOP,
                        **({"referer": item["referrer"]} if "referrer" in item else {}),
                    },
                    remote_address=item.get("ip", "198.51.100.7"),
                    request={"user": item.get("user")},
                )
                if "route" in item:
                    zw.record(
                        RecordInput(
                            headers=ctx.headers,
                            remote_address=ctx.remote_address,
                            request=ctx.request,
                            route=item["route"],
                            content_type="text/html",
                            at=at,
                        )
                    )
                else:
                    zw.track(item["name"], item.get("props"), request=ctx)
                zw.idle()
        assert step == len(case["steps"])

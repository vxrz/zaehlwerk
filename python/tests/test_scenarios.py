"""Runs every file in spec/scenarios once per profile in its `profiles` list
and per backend: SQLite always, PostgreSQL when ZW_TEST_PG_URL is set.

Every scenario must pass; there is no pending list any more (the HTTP
handler, #138, was the last thing the SDK lacked).
"""

from __future__ import annotations

import os
from typing import Any

import pytest
from scenario_runner import (
    SCENARIOS,
    ScenarioFailure,
    load_scenario,
    profile_name,
    run_scenario,
)

FILES = sorted(p.name for p in SCENARIOS.glob("*.yaml"))
PG = os.environ.get("ZW_TEST_PG_URL")


def _load(file: str) -> dict[str, Any]:
    return load_scenario((SCENARIOS / file).read_text("utf-8"))


def _cases() -> list[Any]:
    out = []
    for file in FILES:
        for profile in _load(file)["profiles"]:
            for backend in ("sqlite", "postgres"):
                marks = (
                    []
                    if backend == "sqlite" or PG
                    else [pytest.mark.skip(reason="ZW_TEST_PG_URL is not set")]
                )
                out.append(
                    pytest.param(
                        file,
                        profile,
                        backend,
                        id=f"{file}-{profile_name(profile)}-{backend}",
                        marks=marks,
                    )
                )
    return out


@pytest.mark.parametrize(("file", "profile", "backend"), _cases())
def test_scenario(file: str, profile: Any, backend: str) -> None:
    s = _load(file)
    assert file.startswith(f"{s['id']}-")
    assert run_scenario(s, profile, backend) > 0


def test_the_runner_fails_a_wrong_expectation() -> None:
    s = load_scenario(
        """
id: Z99
title: wrong
profiles: [product]
steps:
  - at: "2026-12-01T09:00:00Z"
    view: { path: "/a/1", route: "/a/:id" }
    user_id: u-1
  - expect: { tables: { zw_events: [{ name: "/a/1" }] } }
"""
    )
    with pytest.raises(ScenarioFailure) as info:
        run_scenario(s, "product", "sqlite")
    assert info.value.kind == "tables:zw_events"
    assert info.value.step == 2


def test_the_runner_fails_a_wrong_meta_and_a_wrong_rejection() -> None:
    meta = load_scenario(
        """
id: Z99
title: wrong meta
profiles: [product]
steps:
  - expect: { meta: { collector: true } }
"""
    )
    with pytest.raises(ScenarioFailure) as info:
        run_scenario(meta, "product", "sqlite")
    assert info.value.kind == "meta"
    beacon = load_scenario(
        """
id: Z99
title: wrong rejection
profiles: [product]
config: { collector: { routes: ["/a"] } }
steps:
  - collect: { route: "/a" }
    expect: { rejected: unknown_route }
"""
    )
    with pytest.raises(ScenarioFailure) as info:
        run_scenario(beacon, "product", "sqlite")
    assert info.value.kind == "collect"

"""Runs every file in spec/scenarios once per profile in its `profiles` list
and per backend: SQLite always, PostgreSQL when ZW_TEST_PG_URL is set.

A scenario that needs a part of the SDK that a later task adds is on
PENDING with the issues that add it. It runs anyway and must fail, at an
`Unsupported` step or at a table check that needs the jobs. A listed
scenario that passes fails the run, so the list stays true. The SDK is
complete when PENDING is empty.
"""

from __future__ import annotations

import os
from typing import Any

import pytest
from scenario_runner import (
    SCENARIOS,
    ScenarioFailure,
    Unsupported,
    load_scenario,
    profile_name,
    run_scenario,
    unsupported_actions,
)

#: Scenario file to the issues that add what it still needs:
#: #136 jobs (`run`), #137 queries (`query`), #138 HTTP (`collect`, meta).
PENDING: dict[str, frozenset[str]] = {
    "Z01-same-events.product.yaml": frozenset({"#136", "#137"}),
    "Z01-same-events.workforce.yaml": frozenset({"#136", "#137"}),
    "Z03-workforce-scan.yaml": frozenset({"#136"}),
    "Z04-hourly-question.product.yaml": frozenset({"#136", "#137"}),
    "Z04-hourly-question.workforce.yaml": frozenset({"#136", "#137"}),
    "Z05-k-anonymity.product.yaml": frozenset({"#136", "#137"}),
    "Z05-k-anonymity.workforce.yaml": frozenset({"#136", "#137"}),
    "Z05-kind.product.yaml": frozenset({"#136", "#137"}),
    "Z05-kind.workforce.yaml": frozenset({"#136", "#137"}),
    "Z05-module.yaml": frozenset({"#136", "#137"}),
    "Z05-tie-break.product.yaml": frozenset({"#136", "#137"}),
    "Z05-tie-break.workforce.yaml": frozenset({"#136", "#137"}),
    "Z06-visitor-days.workforce.yaml": frozenset({"#136", "#137"}),
    "Z06-visitor-days.yaml": frozenset({"#136", "#137"}),
    "Z07-day-close.product.yaml": frozenset({"#136", "#137"}),
    "Z07-day-close.workforce.yaml": frozenset({"#136", "#137"}),
    "Z08-rollup-repeat.yaml": frozenset({"#136"}),
    "Z10-collector.workforce.yaml": frozenset({"#138"}),
    "Z11-views-none.yaml": frozenset({"#138"}),
    "Z13-day-close-overdue.yaml": frozenset({"#137", "#138"}),
    "Z14-no-browser-time.yaml": frozenset({"#138"}),
    "Z15-no-person.product.yaml": frozenset({"#136", "#137"}),
    "Z15-no-person.yaml": frozenset({"#136", "#137"}),
    "Z16-custom-profile.yaml": frozenset({"#136", "#137"}),
}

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
    pending = PENDING.get(file)
    if pending is None:
        assert run_scenario(s, profile, backend) > 0
        return
    # It fails at a step that needs a later task: an unsupported action, or
    # a check of what the jobs write (the day close a request starts).
    with pytest.raises(ScenarioFailure) as info:
        run_scenario(s, profile, backend)
    if isinstance(info.value, Unsupported):
        assert info.value.issue in pending
    else:
        assert info.value.kind.startswith("tables:")


@pytest.mark.parametrize("file", FILES)
def test_pending_list_is_exact(file: str) -> None:
    from scenario_runner import STEP_ISSUES

    needed = frozenset(STEP_ISSUES[a] for a in unsupported_actions(_load(file)))
    assert PENDING.get(file, frozenset()) == needed


def test_pending_lists_only_files_that_exist() -> None:
    assert set(PENDING) <= set(FILES)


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

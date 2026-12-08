"""Runs every file in spec/scenarios once per profile in its `profiles` list
and per backend: SQLite always, PostgreSQL when ZW_TEST_PG_URL is set.

A scenario that needs a part of the SDK that a later task adds is on
PENDING with the step where support ends and the issues that add it.
Every step before the pinned one must pass in full, and the run must fail
at or after it: at an `Unsupported` step or at a table check that needs the
jobs. A listed scenario that passes fails the run, so the list stays true.
The SDK is complete when PENDING is empty.
"""

from __future__ import annotations

import os
from typing import Any, NamedTuple

import pytest
from scenario_runner import (
    SCENARIOS,
    STEP_ISSUES,
    ScenarioFailure,
    Unsupported,
    load_scenario,
    profile_name,
    run_scenario,
    unsupported_actions,
)


class Pending(NamedTuple):
    """Where support ends in a pending scenario, and what adds it."""

    #: The 1-based step that needs a later task: every step before it must
    #: pass in full, so an ingestion, hashing or storage regression shows.
    step: int
    issues: frozenset[str]


#: Scenario file to the pinned step and the issues that add what it still needs:
#: #136 jobs (`run`), #137 queries (`query`), #138 HTTP (`collect`, meta).
PENDING: dict[str, Pending] = {
    "Z01-same-events.product.yaml": Pending(3, frozenset({"#136", "#137"})),
    "Z01-same-events.workforce.yaml": Pending(3, frozenset({"#136", "#137"})),
    "Z03-workforce-scan.yaml": Pending(5, frozenset({"#136"})),
    "Z04-hourly-question.product.yaml": Pending(3, frozenset({"#136", "#137"})),
    "Z04-hourly-question.workforce.yaml": Pending(3, frozenset({"#136", "#137"})),
    "Z05-k-anonymity.product.yaml": Pending(5, frozenset({"#136", "#137"})),
    "Z05-k-anonymity.workforce.yaml": Pending(5, frozenset({"#136", "#137"})),
    "Z05-kind.product.yaml": Pending(5, frozenset({"#136", "#137"})),
    "Z05-kind.workforce.yaml": Pending(5, frozenset({"#136", "#137"})),
    "Z05-module.yaml": Pending(5, frozenset({"#136", "#137"})),
    "Z05-tie-break.product.yaml": Pending(5, frozenset({"#136", "#137"})),
    "Z05-tie-break.workforce.yaml": Pending(5, frozenset({"#136", "#137"})),
    "Z06-visitor-days.workforce.yaml": Pending(4, frozenset({"#136", "#137"})),
    "Z06-visitor-days.yaml": Pending(4, frozenset({"#136", "#137"})),
    "Z07-day-close.product.yaml": Pending(2, frozenset({"#136", "#137"})),
    "Z07-day-close.workforce.yaml": Pending(3, frozenset({"#136", "#137"})),
    "Z08-rollup-repeat.yaml": Pending(4, frozenset({"#136"})),
    "Z10-collector.workforce.yaml": Pending(1, frozenset({"#138"})),
    "Z11-views-none.yaml": Pending(4, frozenset({"#138"})),
    "Z13-day-close-overdue.yaml": Pending(4, frozenset({"#137", "#138"})),
    "Z14-no-browser-time.yaml": Pending(1, frozenset({"#138"})),
    "Z15-no-person.product.yaml": Pending(6, frozenset({"#136", "#137"})),
    "Z15-no-person.yaml": Pending(6, frozenset({"#136", "#137"})),
    "Z16-custom-profile.yaml": Pending(4, frozenset({"#136", "#137"})),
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
    # The steps before the pinned one all pass, so the run fails at or
    # after it; failing earlier is a regression, and passing means the
    # file must come off the list.
    with pytest.raises(ScenarioFailure) as info:
        run_scenario(s, profile, backend)
    assert info.value.step >= pending.step
    if isinstance(info.value, Unsupported):
        assert info.value.issue in pending.issues
    else:
        assert info.value.kind.startswith("tables:")


#: Where a pending scenario needs a job without a step of its own: Z06's
#: request starts the day close of the day before.
IMPLICIT_JOB_STEP = {"Z06-visitor-days.workforce.yaml": 4}


@pytest.mark.parametrize("file", FILES)
def test_pending_list_is_exact(file: str) -> None:
    s = _load(file)
    needed = frozenset(STEP_ISSUES[a] for a in unsupported_actions(s))
    pending = PENDING.get(file)
    assert (pending.issues if pending else frozenset()) == needed
    if pending is not None:
        first = next(
            i + 1
            for i, st in enumerate(s["steps"])
            if any(a in st for a in STEP_ISSUES) or "meta" in (st.get("expect") or {})
        )
        assert pending.step == IMPLICIT_JOB_STEP.get(file, first)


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

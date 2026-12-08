"""The query layer: question checks, suppression and the access log.

The numbers are checked against the TypeScript SDK in
`test_query_parity.py`; these tests cover the rules one by one.
"""

from __future__ import annotations

import sqlite3
from typing import Any

import pytest

from zaehlwerk import Zaehlwerk
from zaehlwerk.profiles import load_profiles
from zaehlwerk.query.module import module_of
from zaehlwerk.query.plan import PlanRules, QueryRefusal, allowed_dimensions, plan
from zaehlwerk.query.shape import js_json, shape_of
from zaehlwerk.query.suppress import Cell, compare_members, suppress

DAY = "2026-12-01"
PROFILES = load_profiles()


def _rules(profile: str = "product", **kw: Any) -> PlanRules:
    p = PROFILES.get(profile)
    assert p is not None
    return PlanRules(
        profile=p,
        prop_keys=frozenset(kw.pop("props", ["format"])),
        country=kw.pop("country", True),
        **kw,
    )


def _q(**kw: Any) -> dict[str, Any]:
    return {"metrics": ["events"], "period": {"from": DAY, "to": DAY}, **kw}


def _refused(q: Any, rules: PlanRules | None = None) -> tuple[str, str]:
    with pytest.raises(QueryRefusal) as info:
        plan(q, rules or _rules())
    return info.value.code, info.value.detail


# --- checks ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("question", "code", "detail"),
    [
        ("x", "invalid_question", "a question must be an object"),
        (None, "invalid_question", "a question must be an object"),
        ([], "invalid_question", "metrics must be a non-empty list"),
        ({"metrics": []}, "invalid_question", "metrics must be a non-empty list"),
        ({"metrics": "events"}, "invalid_question", "metrics must be a non-empty list"),
        (_q(metrics=["clicks"]), "invalid_question", 'unknown metric "clicks"'),
        (_q(metrics=[1.0]), "invalid_question", "unknown metric 1"),
        (_q(dimensions="name"), "invalid_question", "dimensions must be a list"),
        (_q(dimensions=[1]), "invalid_question", "a dimension must be a string"),
        (_q(dimensions=["path"]), "invalid_question", "unknown dimension path"),
        (
            _q(dimensions=["prop.secret"]),
            "not_allowed_by_profile",
            "prop.secret is not an allow-listed prop",
        ),
        (
            _q(dimensions=["prop.format\n"]),
            "invalid_question",
            "unknown dimension prop.format\n",
        ),
        (
            _q(dimensions=["name", "device", "kind"]),
            "invalid_question",
            "at most two dimensions",
        ),
        (_q(granularity=None), "invalid_question", "granularity must be hour or day"),
        (_q(granularity="week"), "invalid_question", "granularity must be hour or day"),
        (
            _q(granularity="hour", metrics=["visitors"]),
            "invalid_question",
            "hour buckets answer events only",
        ),
        (
            _q(period={"from": DAY}),
            "invalid_question",
            "period needs from and to as YYYY-MM-DD",
        ),
        (
            _q(period={"from": "2026-12-٠١", "to": DAY}),
            "invalid_question",
            "period needs from and to as YYYY-MM-DD",
        ),
        (
            _q(period={"from": "2026-02-30", "to": "2026-03-01"}),
            "invalid_question",
            "period.from must be a date on or before period.to",
        ),
        (
            _q(period={"from": "2026-12-02", "to": DAY}),
            "invalid_question",
            "period.from must be a date on or before period.to",
        ),
        (
            _q(metrics=["visitors"], period={"from": DAY, "to": "2026-12-02"}),
            "invalid_question",
            "visitors needs one-day buckets; use visitor_days",
        ),
        (_q(filters=[]), "invalid_question", "filters must map dimensions to values"),
        (
            _q(filters={"device": ["a", "b"]}),
            "invalid_question",
            "filter device must hold exactly one value",
        ),
        (
            _q(filters={"route": ["/a"], "name": ["/b"]}),
            "invalid_question",
            "conflicting filters on name",
        ),
        (
            _q(dimensions=["route"], filters={"kind": ["view"]}),
            "invalid_question",
            "route already means kind = view; ask for one of them",
        ),
        (
            _q(dimensions=["module", "name"]),
            "invalid_question",
            "module already means kind = view and comes from the route; "
            "ask for one of them",
        ),
        (
            _q(
                dimensions=["route", "device"],
                filters={"country": ["DE"], "referrer_host": ["a.example"]},
            ),
            "invalid_question",
            "a question may group by at most 4 dimensions",
        ),
    ],
)
def test_a_question_is_refused(question: Any, code: str, detail: str) -> None:
    assert _refused(question) == (code, detail)


def test_the_profile_refuses_what_it_does_not_allow() -> None:
    site = _rules("public-site", country=False)
    assert _refused(_q(dimensions=["country"]), site) == (
        "not_allowed_by_profile",
        "country is not collected",
    )
    workforce = _rules("workforce")
    assert _refused(_q(dimensions=["referrer_host"]), workforce) == (
        "not_allowed_by_profile",
        "the profile keeps no referrer",
    )
    assert _refused(_q(granularity="hour"), workforce) == (
        "not_allowed_by_profile",
        "the profile answers per day at most",
    )


def test_filters_are_checked_in_javascript_key_order() -> None:
    # An index-like key comes first in a JavaScript object.
    q = _q(filters={"device": ["a", "b"], "7": ["x"]})
    assert _refused(q) == ("invalid_question", "unknown dimension 7")


def test_a_plan_lists_members_in_byte_order() -> None:
    p = plan(_q(dimensions=["route"], filters={"device": ["mobile"]}), _rules())
    assert p.members == ["device", "kind", "name"]
    assert p.columns == ["name"]
    assert p.scope == {"kind": "view"}
    assert p.filters == {"device": "mobile"}
    m = plan(_q(dimensions=["module"]), _rules(module_depth=2))
    assert m.members == ["kind", "module.2"]


def test_a_period_spans_its_days_inclusive() -> None:
    p = plan(_q(period={"from": "2028-02-28", "to": "2028-03-01"}), _rules())
    assert p.days == ["2028-02-28", "2028-02-29", "2028-03-01"]
    zero = plan(_q(period={"from": "0000-02-28", "to": "0000-03-01"}), _rules())
    assert zero.days == ["0000-02-28", "0000-02-29", "0000-03-01"]


def test_allowed_dimensions() -> None:
    assert allowed_dimensions(_rules(props=["b", "a"])) == [
        "kind",
        "name",
        "route",
        "module",
        "referrer_host",
        "country",
        "device",
        "prop.a",
        "prop.b",
    ]
    assert "country" not in allowed_dimensions(_rules(country=False))


def test_module_of() -> None:
    assert module_of("/processes/:id/runs", 1) == "/processes"
    assert module_of("/processes/:id/runs", 2) == "/processes"
    assert module_of("/a/b/c", 2) == "/a/b"
    assert module_of("/", 1) == "/"
    assert module_of("/:lang/home", 1) == "/"
    assert module_of("/files/*", 3) == "/files"


def test_question_shapes_are_written_as_javascript_writes_them() -> None:
    assert js_json({"b": 1.0, "2": [1.5, None, float("nan")], "a": True}) == (
        '{"2":[1.5,null,null],"b":1,"a":true}'
    )
    assert js_json({"f": print, "x": [print]}) == '{"x":[null]}'
    assert js_json(print) is None
    cyclic: list[Any] = []
    cyclic.append(cyclic)
    assert shape_of(cyclic) is None
    # As in JavaScript, a number above 2**53 is a double.
    assert shape_of({"n": 2**60}) == {"n": 1152921504606847000}


# --- suppression ----------------------------------------------------------


def _cell(values: list[str], visitors: int | None, events: int | None = None) -> Cell:
    return Cell(values, visitors, visitors or 0 if events is None else events)


def _reasons(cells: list[Cell], k: int, exempt: frozenset[int] = frozenset()) -> Any:
    hidden = suppress(cells, k, None, [], exempt)
    return {"|".join(cells[i].values): r for i, r in hidden.items()}


def test_the_cell_below_k_hides_the_next_smallest() -> None:
    cells = [
        _cell(["/processes"], 20),
        _cell(["/monitors"], 12),
        _cell(["/settings"], 8),
        _cell(["/audit"], 3),
    ]
    assert _reasons(cells, 5) == {"/audit": "below_k", "/settings": "complementary"}
    assert suppress(cells, 1) == {}


def test_ties_break_by_events_then_by_values() -> None:
    cells = [
        _cell(["a"], 2),
        _cell(["c"], 7, 9),
        _cell(["b"], 7, 9),
        _cell(["d"], 7, 8),
    ]
    assert _reasons(cells, 5) == {"a": "below_k", "d": "complementary"}
    tie = [_cell(["a"], 2), _cell(["c"], 7), _cell(["b"], 7)]
    assert _reasons(tie, 5) == {"a": "below_k", "b": "complementary"}
    unknown = [_cell(["a"], 9), _cell(["b"], None, 40)]
    assert _reasons(unknown, 5) == {"b": "below_k", "a": "complementary"}


def test_cells_with_no_person_are_picked_last() -> None:
    cells = [_cell(["job"], 0, 2), _cell(["a"], 20), _cell(["b"], 7), _cell(["c"], 2)]
    assert _reasons(cells, 5, frozenset({0})) == {
        "c": "below_k",
        "b": "complementary",
    }
    alone = [_cell(["job"], 0, 9), _cell(["c"], 2)]
    assert _reasons(alone, 5, frozenset({0})) == {
        "c": "below_k",
        "job": "complementary",
    }


def test_every_row_and_column_holds_zero_or_two_hidden_cells() -> None:
    cells = [
        _cell(["desktop", "/processes"], 30),
        _cell(["desktop", "/audit"], 9),
        _cell(["mobile", "/processes"], 10),
        _cell(["mobile", "/audit"], 2),
        _cell(["tablet", "/processes"], 6),
        _cell(["tablet", "/audit"], 7),
    ]
    hidden = suppress(cells, 5)
    assert hidden[3] == "below_k"
    for d in (0, 1):
        counts: dict[str, int] = {}
        for i, c in enumerate(cells):
            counts.setdefault(c.values[d], 0)
            counts[c.values[d]] += i in hidden
        assert all(n != 1 for n in counts.values())


def test_values_compare_as_utf8_bytes() -> None:
    assert compare_members(["Z"], ["a"]) < 0
    assert compare_members(["é"], ["z"]) > 0
    assert compare_members(["a"], ["a", ""]) < 0


# --- through the core -----------------------------------------------------


def _zw(profile: str = "product", **cfg: Any) -> tuple[Zaehlwerk, list[Any]]:
    seen: list[Any] = []
    db = sqlite3.connect(":memory:", check_same_thread=False)
    clock = [1_764_579_600_000]  # 2025-12-01T09:00:00Z
    zw = Zaehlwerk(
        {
            "profile": profile,
            "database": db,
            "jobs": "manual",
            "now": lambda: clock[0],
            "onAccess": seen.append,
            "onWarning": lambda w: None,
            **cfg,
        }
    )
    return zw, seen


def test_every_question_is_logged_before_it_is_answered() -> None:
    zw, seen = _zw(app="steward")
    q = {"metrics": ["events"], "period": {"from": DAY, "to": DAY}, "x": 1.0}
    answer = zw.ask("admin@invented.example", q)
    assert answer == {
        "profile": "product",
        "suppressed_rows": "show",
        "k": 5,
        "rows": [],
        "suppressed": [],
        "partial": [],
    }
    refusal = zw.ask("admin@invented.example", {"metrics": []})
    assert refusal == {
        "error": "invalid_question",
        "detail": "metrics must be a non-empty list",
    }
    assert [(e.actor, e.action, e.outcome, e.app) for e in seen] == [
        ("admin@invented.example", "stats", "answered", "steward"),
        ("admin@invented.example", "stats", "invalid_question", "steward"),
    ]
    assert seen[0].question == {**q, "x": 1}
    rows = zw.store._db.all(
        "SELECT actor, action, question, outcome FROM zw_access_log ORDER BY id"
    )
    assert rows[0]["question"] == (
        '{"metrics":["events"],"period":{"from":"2026-12-01","to":"2026-12-01"},"x":1}'
    )
    assert [r["outcome"] for r in rows] == ["answered", "invalid_question"]
    zw.close()


def test_a_failing_hook_stops_the_answer() -> None:
    def refuse(entry: Any) -> None:
        raise PermissionError("audit chain unavailable")

    zw, _ = _zw(onAccess=refuse)
    with pytest.raises(PermissionError):
        zw.ask("admin", _q())
    zw.close()


def test_the_actor_must_be_named() -> None:
    zw, seen = _zw()
    with pytest.raises(TypeError):
        zw.ask("", _q())
    assert seen == []
    zw.close()


def test_the_access_log_may_be_off_where_the_profile_allows() -> None:
    zw, seen = _zw("public-site")
    zw.ask("admin", _q())
    assert len(seen) == 1
    assert zw.store._db.all("SELECT id FROM zw_access_log") == []
    zw.close()

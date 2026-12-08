"""Checks a question against the shape rules and the profile, and plans
which day-cells answer it (port of `query/plan.ts`).

Questions arrive from Python callers and, later, from HTTP, so every field
is checked as an untyped JSON value: a list or tuple is an array, a mapping
an object. A key that is absent and a key holding None differ where they
differ in the TypeScript SDK (`dimensions` and `filters` treat None as
absent, `granularity` refuses it).
"""

from __future__ import annotations

import functools
import re
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from typing import Any

from ..ingest.props import _js_order
from ..profiles import Profile
from .module import module_member
from .shape import js_json
from .suppress import compare_bytes
from .types import RefusalCode

__all__ = [
    "MAX_GROUPED",
    "Plan",
    "PlanRules",
    "QueryRefusal",
    "allowed_dimensions",
    "members_of",
    "plan",
]

METRICS = ("events", "visitors", "visitor_days")
BASE_DIMENSIONS = (
    "kind",
    "name",
    "route",
    "module",
    "referrer_host",
    "country",
    "device",
)
#: The most members one question may group by.
MAX_GROUPED = 4
_DAY = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
# JavaScript's `.` stops at line terminators.
_PROP = re.compile("prop\\.([^\n\r  ]+)")
_ABSENT = object()


class QueryRefusal(Exception):  # noqa: N818 - the name of the TypeScript class
    """A question the query layer does not answer; `code` is the refusal."""

    def __init__(self, code: RefusalCode, detail: str) -> None:
        super().__init__(detail)
        self.code: RefusalCode = code
        self.detail = detail


def _invalid(detail: str) -> QueryRefusal:
    return QueryRefusal("invalid_question", detail)


def _forbidden(detail: str) -> QueryRefusal:
    return QueryRefusal("not_allowed_by_profile", detail)


@dataclass(frozen=True)
class PlanRules:
    profile: Profile
    #: Prop keys allow-listed for any event.
    prop_keys: frozenset[str]
    country: bool
    #: Route segments that form a module (`modules.depth`).
    module_depth: int = 1


@dataclass
class Plan:
    metrics: list[str]
    #: The question's dimensions, in the order asked.
    dimensions: list[str]
    #: The member each dimension reads, in the same order (`route` reads `name`).
    columns: list[str]
    granularity: str | None
    #: Inclusive list of UTC days.
    days: list[str]
    #: Sorted members the day-cells group by; joined, the `grouping` key.
    members: list[str]
    #: Rows outside this scope are not part of the breakdown (`kind` = `view`).
    scope: dict[str, str] = field(default_factory=dict)
    #: Filter values; they pick cells after suppression.
    filters: dict[str, str] = field(default_factory=dict)


def members_of(dim: str, module_depth: int = 1) -> list[str]:
    """The members a question dimension stands for."""
    if dim == "route":
        return ["kind", "name"]
    if dim == "module":
        return ["kind", module_member(module_depth)]
    return [dim]


def _column_of(dim: str, module_depth: int) -> str:
    if dim == "route":
        return "name"
    if dim == "module":
        return module_member(module_depth)
    return dim


def _utf16_key(s: str) -> bytes:
    # JavaScript sorts strings by UTF-16 code unit, Python by code point.
    return s.encode("utf-16-be", "surrogatepass")


def allowed_dimensions(rules: PlanRules) -> list[str]:
    """The dimensions a question may use under these rules, in a fixed order."""
    out = []
    for d in BASE_DIMENSIONS:
        if d == "referrer_host" and not rules.profile.referrer_host:
            continue
        if d == "country" and not (rules.profile.country_allowed and rules.country):
            continue
        out.append(d)
    out += [f"prop.{k}" for k in sorted(rules.prop_keys, key=_utf16_key)]
    return out


def _check_dimension(dim: object, rules: PlanRules) -> str:
    if not isinstance(dim, str):
        raise _invalid("a dimension must be a string")
    prop = _PROP.fullmatch(dim)
    if prop is not None:
        if prop.group(1) not in rules.prop_keys:
            raise _forbidden(f"{dim} is not an allow-listed prop")
        return dim
    if dim not in BASE_DIMENSIONS:
        raise _invalid(f"unknown dimension {dim}")
    if dim == "referrer_host" and not rules.profile.referrer_host:
        raise _forbidden("the profile keeps no referrer")
    if dim == "country" and not (rules.profile.country_allowed and rules.country):
        raise _forbidden("country is not collected")
    return dim


# --- dates: the proleptic Gregorian calendar of JavaScript's Date ---------


def _leap(y: int) -> bool:
    return y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)


def _days_in_month(y: int, m: int) -> int:
    if m == 2:
        return 29 if _leap(y) else 28
    return 30 if m in (4, 6, 9, 11) else 31


def _epoch_day(y: int, m: int, d: int) -> int:
    """Days since 1970-01-01 (Howard Hinnant's `days_from_civil`)."""
    y -= m <= 2
    era = y // 400
    yoe = y - era * 400
    doy = (153 * (m + (-3 if m > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def civil_day(z: int) -> str:
    """`YYYY-MM-DD` of a day number since 1970-01-01 (years 0 to 9999)."""
    z += 719468
    era = z // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    d = doy - (153 * mp + 2) // 5 + 1
    m = mp + (3 if mp < 10 else -9)
    y = yoe + era * 400 + (m <= 2)
    return f"{y:04d}-{m:02d}-{d:02d}"


def day_number(day: str) -> int | None:
    """The day number of a `YYYY-MM-DD` that is a real date, else None."""
    match = _DAY.fullmatch(day)
    if match is None:
        return None
    y, m, d = (int(x) for x in match.groups())
    if not (1 <= m <= 12 and 1 <= d <= _days_in_month(y, m)):
        return None
    return _epoch_day(y, m, d)


def _days(from_: str, to: str) -> list[str]:
    start, end = day_number(from_), day_number(to)
    if start is None or end is None or start > end:
        raise _invalid("period.from must be a date on or before period.to")
    return [civil_day(z) for z in range(start, end + 1)]


# --- the question ----------------------------------------------------------


def _is_array(v: object) -> bool:
    return isinstance(v, list | tuple)


def _unique(values: Collection[Any]) -> list[Any]:
    """`[...new Set(values)]`: first occurrences, in order. Values of
    different JSON types never match (`1` is not `true`), and lists and
    objects only match themselves."""
    seen: set[Any] = set()
    out = []
    for v in values:
        key: Any = (
            ("ref", id(v))
            if isinstance(v, list | dict | Mapping)
            else (type(v).__name__ if not isinstance(v, bool) else "bool", v)
        )
        try:
            if key in seen:
                continue
            seen.add(key)
        except TypeError:
            pass
        out.append(v)
    return out


def _get(q: Mapping[str, Any], key: str) -> Any:
    return q.get(key, _ABSENT)


def plan(q: object, rules: PlanRules) -> Plan:
    """Validates a question against the shape rules and the profile;
    raises `QueryRefusal`."""
    if _is_array(q):
        q = {}  # an array is an object without these keys in JavaScript
    if not isinstance(q, Mapping):
        raise _invalid("a question must be an object")

    asked_metrics = _get(q, "metrics")
    if not _is_array(asked_metrics) or len(asked_metrics) == 0:
        raise _invalid("metrics must be a non-empty list")
    metrics = _unique(asked_metrics)
    for m in metrics:
        if not isinstance(m, str) or m not in METRICS:
            raise _invalid(f"unknown metric {js_json(m) or 'undefined'}")

    asked_dimensions = _get(q, "dimensions")
    if asked_dimensions is _ABSENT or asked_dimensions is None:
        asked_dimensions = []
    if not _is_array(asked_dimensions):
        raise _invalid("dimensions must be a list")
    dimensions = [_check_dimension(d, rules) for d in _unique(asked_dimensions)]
    if len(dimensions) > 2:
        raise _invalid("at most two dimensions")

    granularity = _get(q, "granularity")
    if granularity is _ABSENT:
        granularity = None
    elif not (isinstance(granularity, str) and granularity in ("hour", "day")):
        raise _invalid("granularity must be hour or day")
    if granularity == "hour":
        profile = rules.profile
        if profile.time_resolution != "hour" or not profile.rollup_hour.enabled:
            raise _forbidden("the profile answers per day at most")
        if any(m != "events" for m in metrics):
            raise _invalid("hour buckets answer events only")

    period = _get(q, "period")
    if (
        not isinstance(period, Mapping)
        or not isinstance(period.get("from"), str)
        or not isinstance(period.get("to"), str)
        or _DAY.fullmatch(period["from"]) is None
        or _DAY.fullmatch(period["to"]) is None
    ):
        raise _invalid("period needs from and to as YYYY-MM-DD")
    day_list = _days(period["from"], period["to"])
    if "visitors" in metrics and granularity != "day" and len(day_list) > 1:
        raise _invalid("visitors needs one-day buckets; use visitor_days")

    scope: dict[str, str] = {}
    filters: dict[str, str] = {}

    def add_filter(m: str, v: str) -> None:
        if m in filters and filters[m] != v:
            raise _invalid(f"conflicting filters on {m}")
        filters[m] = v

    depth = rules.module_depth
    members: dict[str, None] = {}
    for d in dimensions:
        for m in members_of(d, depth):
            members[m] = None
    if "route" in dimensions or "module" in dimensions:
        scope["kind"] = "view"
    asked_filters = _get(q, "filters")
    if asked_filters is _ABSENT or asked_filters is None:
        asked_filters = {}
    if not isinstance(asked_filters, Mapping):
        raise _invalid("filters must map dimensions to values")
    # Object key order in JavaScript; a key that is not a string is refused
    # by the dimension check.
    ordered: list[Any] = _js_order([k for k in asked_filters if isinstance(k, str)])
    ordered += [k for k in asked_filters if not isinstance(k, str)]
    for dim in ordered:
        values = asked_filters[dim]
        _check_dimension(dim, rules)
        if not _is_array(values) or len(values) != 1 or not isinstance(values[0], str):
            raise _invalid(f"filter {dim} must hold exactly one value")
        value = values[0]
        if dim == "route":
            members["kind"] = None
            members["name"] = None
            scope["kind"] = "view"
            add_filter("name", value)
        elif dim == "module":
            members["kind"] = None
            members[module_member(depth)] = None
            scope["kind"] = "view"
            add_filter(module_member(depth), value)
        else:
            members[dim] = None
            add_filter(dim, value)

    def has(d: str) -> bool:
        return d in dimensions or d in asked_filters

    if has("route") and has("kind"):
        raise _invalid("route already means kind = view; ask for one of them")
    if has("module") and (has("route") or has("name") or has("kind")):
        raise _invalid(
            "module already means kind = view and comes from the route; "
            "ask for one of them"
        )
    if len(members) > MAX_GROUPED:
        raise _invalid(f"a question may group by at most {MAX_GROUPED} dimensions")

    return Plan(
        metrics=metrics,
        dimensions=dimensions,
        columns=[_column_of(d, depth) for d in dimensions],
        granularity=granularity,
        days=day_list,
        members=sorted(members, key=functools.cmp_to_key(compare_bytes)),
        scope=scope,
        filters=filters,
    )

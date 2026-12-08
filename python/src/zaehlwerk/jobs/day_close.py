"""The day-close job (port of `jobs/day-close.ts`)."""

from __future__ import annotations

import json
import re
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from ..ingest.props import js_number
from ..profiles import Profile
from ..store import Store
from ..store.jobs import DayGroup, DayPurge, DayRollupRow, canonical_props
from .keys import META_DAY_CLOSE_LAST, ROLLUP_GRACE_MS
from .rollup import check_now

__all__ = [
    "DayCloseReport",
    "build_day_rows",
    "day_close",
    "groupings",
    "module_of",
    "purge_of",
]

DAY_MS = 86_400_000
#: The most dimensions one grouping holds.
MAX_GROUPED = 4
_MIN_SAFE = -(2**53 - 1)
_MODULE = re.compile(r"module\.\d+", re.ASCII)


@dataclass(frozen=True)
class DayCloseReport:
    #: Days closed by this run that had events.
    days: int
    #: First and last day closed by this run, or None.
    from_: str | None
    to: str | None


def _to_day(ms: int) -> str:
    return datetime.fromtimestamp(ms // 1000, UTC).strftime("%Y-%m-%d")


def _day_start(day: str) -> int:
    return round(datetime.fromisoformat(day).replace(tzinfo=UTC).timestamp() * 1000)


def _bytes(s: str) -> bytes:
    return s.encode("utf-8", "surrogatepass")


def is_module_member(m: str) -> bool:
    return _MODULE.fullmatch(m) is not None


def module_of(route: str, depth: int) -> str:
    """The module of a route template: its first `depth` static segments."""
    taken: list[str] = []
    path = route[1:] if route.startswith("/") else route
    for segment in path.split("/"):
        if len(taken) >= depth:
            break
        if segment == "" or segment.startswith((":", "*")):
            break
        taken.append(segment)
    return "/" + "/".join(taken)


def purge_of(profile: Profile) -> DayPurge:
    """What day close removes besides the salt, as the profile says."""
    if profile.raw_retention == "day_close":
        return "events"
    if profile.visitor_hash_kept == "until_day_close":
        return "hashes"
    return "none"


def groupings(members: Iterable[str]) -> list[list[str]]:
    """Every grouping of up to four members, each sorted in byte order."""
    ordered = sorted(set(members), key=_bytes)
    out: list[list[str]] = []

    def walk(start: int, acc: list[str]) -> None:
        out.append(acc)
        if len(acc) == MAX_GROUPED:
            return
        for i in range(start, len(ordered)):
            walk(i + 1, [*acc, ordered[i]])

    walk(0, [])
    return out


def _prop_value(v: object) -> str:
    """A prop value as a dimension value: strings as they are, others as
    JSON text."""
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int | float):
        return js_number(v)
    raise TypeError("a stored prop is a string, number or boolean")


def _parse_props(props: str) -> dict[str, Any]:
    if props == "":
        return {}
    v = json.loads(props)
    return v if isinstance(v, dict) else {}


def _value_of(g: DayGroup, m: str, props: Mapping[str, Any], depth: int) -> str:
    if is_module_member(m):
        return module_of(g.name, depth)
    if m.startswith("prop."):
        key = m[5:]
        return _prop_value(props[key]) if key in props else ""
    return str(getattr(g, m))


@dataclass
class _Cell:
    row: DayRollupRow
    visitors: set[str]


def build_day_rows(
    groups: Sequence[DayGroup],
    base: Sequence[str],
    extra_prop_keys: Collection[str],
    hashed: bool,
    module_depth: int = 1,
) -> list[DayRollupRow]:
    """The `rollup_day` rows of one day, per the grouping contract in
    `spec/schema/README.md`: columns outside the grouping hold `''`, prop
    members are stored in `props` as canonical JSON of their dimension
    values (a value that is not a string as its JSON text, an absent or empty
    value left out), visitors are exact distinct counts. Groupings with
    `module.<depth>` hold views only, always with `kind` and never with
    `name`, and store the module in the `name` column (decision 0008)."""
    parsed = [_parse_props(g.props) for g in groups]
    keys = dict.fromkeys(extra_prop_keys)
    for p in parsed:
        keys.update(dict.fromkeys(p))
    all_groupings = [
        ms
        for ms in groupings([*base, *(f"prop.{k}" for k in keys)])
        if not any(is_module_member(m) for m in ms)
        or ("kind" in ms and "name" not in ms)
    ]
    cells: dict[tuple[str, str, str, str, str, str, str, str], _Cell] = {}
    for g, props in zip(groups, parsed, strict=True):
        for members in all_groupings:
            has_module = any(is_module_member(m) for m in members)
            if has_module and g.kind != "view":
                continue
            grouping = ",".join(members)
            dims = {
                "kind": "",
                "name": "",
                "referrer_host": "",
                "country": "",
                "device": "",
            }
            prop_out: dict[str, str] = {}
            for m in members:
                v = _value_of(g, m, props, module_depth)
                if m.startswith("prop."):
                    if v != "":
                        prop_out[m[5:]] = v
                elif is_module_member(m):
                    dims["name"] = v
                else:
                    dims[m] = v
            # Members are in byte order (the grouping); the keys of `props` are
            # in UTF-16 code-unit order, as JavaScript sorts them.
            props_text = canonical_props(prop_out) if prop_out else ""
            key = (
                g.app,
                grouping,
                dims["kind"],
                dims["name"],
                props_text,
                dims["referrer_host"],
                dims["country"],
                dims["device"],
            )
            cell = cells.get(key)
            if cell is None:
                cell = _Cell(
                    DayRollupRow(
                        app=g.app,
                        grouping=grouping,
                        kind=dims["kind"],
                        name=dims["name"],
                        props=props_text,
                        referrer_host=dims["referrer_host"],
                        country=dims["country"],
                        device=dims["device"],
                        events=0,
                        visitors=None,
                    ),
                    set(),
                )
                cells[key] = cell
            cell.row.events += g.events
            if g.visitor is not None:
                cell.visitors.add(g.visitor)
    # Sorted, so concurrent writers take row locks in the same order.
    out: list[DayRollupRow] = []
    for key in sorted(cells, key=lambda k: [_bytes(s) for s in k]):
        cell = cells[key]
        cell.row.visitors = len(cell.visitors) if hashed else None
        out.append(cell.row)
    return out


def _base_members(profile: Profile, depth: int) -> list[str]:
    """The base members the profile allows, before prop keys."""
    m = ["device", "kind", f"module.{depth}", "name"]
    if profile.referrer_host:
        m.append("referrer_host")
    if profile.country_allowed:
        m.append("country")
    return m


def day_close(
    store: Store,
    *,
    now: int,
    profile: Profile,
    props: Mapping[str, Sequence[str]] | None = None,
    modules_depth: int = 1,
) -> DayCloseReport:
    """Closes every day that has ended (plus the grace period) and is not
    closed yet: writes `rollup_day` for every grouping the profile allows,
    deletes the day's salt and purges raw events or visitor hashes where the
    profile says so, all in one transaction per day. Idempotent and safe to
    run concurrently: a day is claimed by moving the meta marker
    `job/day_close/last` forward, and a closed day is never recomputed, as
    its raw events may be gone. Each run also deletes salts and purges raw
    data that arrived late for days already closed; such events are not
    counted."""
    check_now("day_close", now)
    jobs = store.jobs
    purge = purge_of(profile)
    base = _base_members(profile, modules_depth)
    prop_keys = [k for keys in (props or {}).values() for k in keys]
    hashed = len(profile.visitor_identity) > 0

    def build(groups: list[DayGroup]) -> list[DayRollupRow]:
        return build_day_rows(groups, base, prop_keys, hashed, modules_depth)

    # The last day that is closable: its end plus the grace is not after now.
    last_closable = _to_day((now - ROLLUP_GRACE_MS) // DAY_MS * DAY_MS - DAY_MS)
    mark = jobs.get_meta(META_DAY_CLOSE_LAST)
    closed = None if mark is None or mark == "" else mark
    cursor = _MIN_SAFE if closed is None else _day_start(closed) + DAY_MS
    days = 0
    first: str | None = None
    last: str | None = None

    while True:
        ts = jobs.first_event_at_or_after(cursor)
        if ts is None:
            break
        day = _to_day(ts)
        if day > last_closable:
            break
        rows = jobs.close_day(day, META_DAY_CLOSE_LAST, build, purge, now)
        if rows is not None:
            days += 1
            if first is None:
                first = day
            last = day
        cursor = _day_start(day) + DAY_MS
    # Days without events are closed by having nothing to close.
    jobs.advance_day(META_DAY_CLOSE_LAST, last_closable, now)
    jobs.purge_through(last_closable, purge)
    return DayCloseReport(days, first, last)

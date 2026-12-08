"""The one query function every reader goes through (port of
`query/ask.ts`, spec "Query layer and API")."""

from __future__ import annotations

import functools
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from ..profiles import Profile
from ..store import AccessRow, Store
from .module import is_module_member, module_of
from .plan import (
    Plan,
    PlanRules,
    QueryRefusal,
    allowed_dimensions,
    civil_day,
    day_number,
    plan,
)
from .shape import js_json, parse_json, shape_of
from .suppress import SEP, Cell, compare_members, suppress
from .types import AccessEntry, Answer, Refusal, SuppressionReason

__all__ = ["Query", "QueryConfig"]

DAY_MS = 86_400_000
_MISSING = object()


@dataclass(frozen=True)
class QueryConfig:
    profile_id: str
    profile: Profile
    app: str
    store: Store
    #: Smallest group shown; default and floor come from the profile.
    k: int | None = None
    #: Allow-list of prop keys per event name, as for ingestion.
    props: Mapping[str, Sequence[str]] = field(default_factory=dict)
    #: Event names with no person behind them, counted without k.
    events_without_person: Sequence[str] = ()
    #: Whether the host enabled the country lookup (if the profile allows it).
    country: bool | None = None
    #: Route segments that form a module (`module` dimension).
    module_depth: int = 1
    #: Write `zw_access_log`; default and whether it may be off from the profile.
    access_log: bool | None = None
    #: Called for every question before it is answered; a raise stops it.
    on_access: Callable[[AccessEntry], Any] | None = None
    #: Clock for access-log times, integer ms UTC.
    now: Callable[[], int] | None = None


@dataclass(eq=False)
class _DayCell(Cell):
    day: str = ""
    key: str = ""


class Query:
    """Answers questions with the profile's rules applied. Every question is
    logged and handed to `on_access` before it is answered; if either fails,
    the error propagates and nothing is answered."""

    def __init__(self, config: QueryConfig) -> None:
        profile = config.profile
        k = profile.k_default if config.k is None else config.k
        # An int only: configuration validation already refuses `k=5.0`,
        # unlike TypeScript (python/README.md, "Differences from TypeScript").
        if not isinstance(k, int) or isinstance(k, bool) or k < profile.k_min:
            raise ValueError(
                f"k must be an integer of at least {profile.k_min} "
                f"for {config.profile_id}"
            )
        access_log = (
            profile.access_log_enabled
            if config.access_log is None
            else config.access_log
        )
        if not access_log and profile.access_log_required:
            raise ValueError(f"{config.profile_id} requires the access log")
        self._config = config
        self._access_log = access_log
        self._now = config.now or (lambda: time.time_ns() // 1_000_000)
        #: The profile's k as applied to every answer.
        self.k: int = k
        self._rules = PlanRules(
            profile=profile,
            prop_keys=frozenset(key for keys in config.props.values() for key in keys),
            country=profile.country_allowed
            and (profile.country_default if config.country is None else config.country),
            module_depth=config.module_depth,
        )
        #: The dimensions questions may use, by the same rules `ask` applies.
        self.dimensions: list[str] = allowed_dimensions(self._rules)

    def _record(
        self, actor: str, question: Any, outcome: str, action: str = "stats"
    ) -> None:
        c = self._config
        shape = shape_of(question)
        entry = AccessEntry(
            at=self._now(),
            app=c.app,
            actor=actor,
            action="access_log" if action == "access_log" else "stats",
            question=shape,
            outcome=outcome,
        )
        if self._access_log:
            c.store.insert_access(
                AccessRow(
                    at=entry.at,
                    app=c.app,
                    actor=actor,
                    action=entry.action,
                    question=js_json(shape) or "null",
                    outcome=outcome,
                )
            )
        if c.on_access is not None:
            c.on_access(entry)

    def log_read(self, actor: str, shape: Any, outcome: str = "answered") -> None:
        """Records a read of the access log itself (`action` `access_log`) the
        same way as a question: written to the log when it is on, handed to
        `on_access`."""
        self._record(actor, shape, outcome, "access_log")

    def ask(self, actor: str, question: Any) -> Answer | Refusal:
        """Answers one question for `actor`, or refuses it."""
        if not isinstance(actor, str) or actor == "":
            raise TypeError("actor must be a non-empty string")
        try:
            p = plan(question, self._rules)
        except QueryRefusal as e:
            self._record(actor, question, e.code)
            return {"error": e.code, "detail": e.detail}
        self._record(actor, question, "answered")
        c = self._config
        body = (
            _answer_hours(p, self.k, c)
            if p.granularity == "hour"
            else _answer_days(p, self.k, c)
        )
        rule = c.profile.suppressed_rows
        if rule == "hide":
            body = _hide_suppressed(body, p)
        return {
            "profile": c.profile_id,
            "suppressed_rows": rule,
            "k": body["k"],
            "rows": body["rows"],
            "suppressed": body["suppressed"],
            "partial": body["partial"],
        }


def _text(v: Any) -> str:
    return "" if v is None else str(v)


def _hide_suppressed(body: dict[str, Any], p: Plan) -> dict[str, Any]:
    """`suppressed_rows: hide` (decision 0007): the same suppression, but
    the fully suppressed rows (`below_k` and `complementary`) are left out,
    and neither they, their number nor `partial` days can be read."""

    def key(cell: Mapping[str, Any]) -> str:
        values = [cell.get("bucket"), *(cell.get(d) for d in p.dimensions)]
        return SEP.join(_text(v) for v in values)

    gone = {key(s["cell"]) for s in body["suppressed"]}
    return {
        "k": body["k"],
        "rows": [r for r in body["rows"] if key(r) not in gone],
        "suppressed": [],
        "partial": [],
    }


def _prop_text(v: Any) -> str:
    if v is None:
        return ""
    return v if isinstance(v, str) else js_json(v) or ""


def _value_of(
    row: Mapping[str, Any],
    member: str,
    props: Callable[[], Any],
    module_depth: int | None = None,
) -> str:
    """A member's value in a rollup row; `''` when absent. Day rows store a
    `module.<depth>` member in `name` (decision 0008); hour rows hold the
    route, so `module_depth` is given for them and the module is computed."""
    if is_module_member(member):
        if module_depth is None:
            return str(row["name"])
        return module_of(row["name"], module_depth) if row["kind"] == "view" else ""
    if not member.startswith("prop."):
        return str(row[member])
    obj = props()
    if not isinstance(obj, dict):
        return ""
    key = member[len("prop.") :]
    return _prop_text(obj[key]) if key in obj else ""


def _scoped(
    row: Mapping[str, Any], p: Plan, module_depth: int | None = None
) -> list[str] | None:
    """The row's values for every grouped member (in `p.members` order), or
    None when the row is outside the question's scope. Filters are not
    applied here: they pick cells only after suppression, so a filter can
    never reveal a cell the breakdown hides."""
    parsed: Any = _MISSING

    def props() -> Any:
        nonlocal parsed
        if parsed is _MISSING:
            try:
                parsed = None if row["props"] == "" else parse_json(row["props"])
            except ValueError:
                parsed = None
        return parsed

    for m, v in p.scope.items():
        if _value_of(row, m, props, module_depth) != v:
            return None
    return [_value_of(row, m, props, module_depth) for m in p.members]


def _module_lines(cells: Sequence[Cell], p: Plan, depth: int) -> list[list[int]]:
    """Module lines (spec "Day-cells"): when cells group by `name`, the
    names of one module that share every other value form a line."""
    if "name" not in p.members:
        return []
    at = p.members.index("name")
    by_module: dict[str, list[int]] = {}
    for i, c in enumerate(cells):
        name = c.values[at]
        if name == "":
            continue
        key = SEP.join(
            module_of(name, depth) if j == at else v for j, v in enumerate(c.values)
        )
        by_module.setdefault(key, []).append(i)
    return [line for line in by_module.values() if len(line) > 1]


def _selector(p: Plan) -> Callable[[Sequence[str]], list[str] | None]:
    """Picks the question's values from member values if the filters match."""
    filters = [(p.members.index(m), v) for m, v in p.filters.items()]
    dims = [p.members.index(m) for m in p.columns]

    def select(values: Sequence[str]) -> list[str] | None:
        for i, v in filters:
            if values[i] != v:
                return None
        return [values[i] for i in dims]

    return select


def _cell_of(
    p: Plan, values: Sequence[str], bucket: str | None = None
) -> dict[str, str]:
    cell = dict(zip(p.dimensions, values, strict=True))
    if bucket is not None:
        cell["bucket"] = bucket
    return cell


def _iso(ms: int) -> str:
    """`new Date(ms).toISOString()`, without `.000`."""
    day, rest = divmod(ms, DAY_MS)
    s, milli = divmod(rest, 1000)
    clock = f"{s // 3600:02d}:{s // 60 % 60:02d}:{s % 60:02d}"
    return f"{civil_day(day)}T{clock}" + (f".{milli:03d}Z" if milli else "Z")


def _sort_body(body: dict[str, Any], p: Plan) -> None:
    def members(cell: Mapping[str, Any]) -> list[str]:
        return [_text(cell.get("bucket")), *(_text(cell.get(d)) for d in p.dimensions)]

    def cmp(a: Mapping[str, Any], b: Mapping[str, Any]) -> int:
        return compare_members(members(a), members(b))

    def by_cell(a: Mapping[str, Any], b: Mapping[str, Any]) -> int:
        return cmp(a["cell"], b["cell"])

    body["rows"].sort(key=functools.cmp_to_key(cmp))
    for name in ("suppressed", "partial"):
        body[name].sort(key=functools.cmp_to_key(by_cell))


def _without_person(p: Plan, config: QueryConfig) -> Callable[[Cell], bool]:
    """Whether a day-cell has no person behind it (spec "Day-cells"): it
    groups by `name`, its name is in `events_without_person`, and it counts
    no visitor."""
    names = set(config.events_without_person)
    if "name" not in p.members or not names:
        return lambda c: False
    at = p.members.index("name")
    return lambda c: c.values[at] in names and (c.visitors or 0) == 0


def _day_cells(
    p: Plan, k: int, config: QueryConfig
) -> tuple[list[_DayCell], dict[_DayCell, SuppressionReason], set[_DayCell]]:
    """Day-cells of every grouped member, with their suppression, per day."""
    rows = config.store.read_rollup_day(
        config.app, p.days[0], p.days[-1], ",".join(p.members)
    )
    per_day: dict[str, list[_DayCell]] = {}
    for r in rows:
        values = _scoped(r, p)
        if values is None:
            continue
        per_day.setdefault(r["day"], []).append(
            _DayCell(
                values=values,
                visitors=r["visitors"],
                events=r["events"],
                day=r["day"],
                key=SEP.join(values),
            )
        )
    hidden: dict[_DayCell, SuppressionReason] = {}
    exempt: set[_DayCell] = set()
    depth = config.module_depth
    no_person = _without_person(p, config)
    for cells in per_day.values():
        free = set()
        for i, c in enumerate(cells):
            if no_person(c):
                free.add(i)
                exempt.add(c)
        lines = _module_lines(cells, p, depth)
        for i, reason in suppress(cells, k, None, lines, free).items():
            hidden[cells[i]] = reason
    return [c for cells in per_day.values() for c in cells], hidden, exempt


def _answer_days(p: Plan, k: int, config: QueryConfig) -> dict[str, Any]:
    cells, hidden, _ = _day_cells(p, k, config)
    select = _selector(p)
    per_day_bucket = p.granularity == "day"
    groups: dict[str, tuple[list[str], list[_DayCell]]] = {}
    for c in cells:
        values = select(c.values)
        if values is None:
            continue
        g = f"{c.day if per_day_bucket else ''}{SEP}{SEP.join(values)}"
        groups.setdefault(g, (values, []))[1].append(c)
    body: dict[str, Any] = {"k": k, "rows": [], "suppressed": [], "partial": []}
    for values, group in groups.values():
        head = group[0]
        bucket = f"{head.day}T00:00:00Z" if per_day_bucket else None
        cell = _cell_of(p, values, bucket)
        kept = [c for c in group if c not in hidden]
        row: dict[str, Any] = dict(cell)
        if not kept:
            reason = (
                "below_k"
                if any(hidden.get(c) == "below_k" for c in group)
                else "complementary"
            )
            body["suppressed"].append({"cell": cell, "reason": reason})
            for m in p.metrics:
                row[m] = None
        else:
            if len(kept) < len(group):
                body["partial"].append({"cell": cell})
            visitors = sum(c.visitors or 0 for c in kept)
            for m in p.metrics:
                row[m] = sum(c.events for c in kept) if m == "events" else visitors
        body["rows"].append(row)
    _sort_body(body, p)
    return body


def _answer_hours(p: Plan, k: int, config: QueryConfig) -> dict[str, Any]:
    first = DAY_MS * _day_index(p.days[0])
    end = first + len(p.days) * DAY_MS
    rows = config.store.read_rollup_hour(config.app, first, end)

    # Sum the hourly rows into hour cells of every grouped member.
    per_hour: dict[int, dict[str, _DayCell]] = {}
    depth = config.module_depth
    for r in rows:
        values = _scoped(r, p, depth)
        if values is None:
            continue
        key = SEP.join(values)
        hour = per_hour.setdefault(r["bucket"], {})
        c = hour.get(key)
        if c is None:
            hour[key] = _DayCell(
                values=values,
                visitors=None,
                events=r["events"],
                day=_iso(r["bucket"])[:10],
                key=key,
            )
        else:
            c.events += r["events"]

    suppressing = k > 1
    day_reason: dict[str, SuppressionReason | None] = {}
    day_exempt: set[str] = set()
    if suppressing:
        cells, hidden, exempt = _day_cells(p, k, config)
        for c in cells:
            day_reason[f"{c.day}{SEP}{c.key}"] = hidden.get(c)
            if c in exempt:
                day_exempt.add(f"{c.day}{SEP}{c.key}")

    select = _selector(p)
    body: dict[str, Any] = {"k": k, "rows": [], "suppressed": [], "partial": []}
    for bucket, hour in per_hour.items():
        hour_cells = list(hour.values())
        hidden_now: dict[int, SuppressionReason] = {}
        if suppressing:
            initial: dict[int, SuppressionReason] = {}
            free = set()
            for i, c in enumerate(hour_cells):
                at = f"{c.day}{SEP}{c.key}"
                # A day-cell that is missing (day not closed yet) counts as empty.
                reason = day_reason.get(at, _MISSING)
                if reason is not None:
                    initial[i] = "below_k" if reason is _MISSING else reason  # type: ignore[assignment]
                if at in day_exempt:
                    free.add(i)
            lines = _module_lines(hour_cells, p, depth)
            hidden_now = suppress(hour_cells, k, initial, lines, free)
        for i, c in enumerate(hour_cells):
            values = select(c.values)
            if values is None:
                continue
            cell = _cell_of(p, values, _iso(bucket))
            why = hidden_now.get(i)
            if why is not None:
                body["suppressed"].append({"cell": cell, "reason": why})
            body["rows"].append({**cell, "events": c.events if why is None else None})
    _sort_body(body, p)
    return body


def _day_index(day: str) -> int:
    n = day_number(day)
    if n is None:  # pragma: no cover - plan() checked the period
        raise ValueError(f"not a day: {day}")
    return n

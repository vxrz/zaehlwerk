"""The HTTP API (spec "Query layer and API"): `meta`, `stats` and
`access-log`, with the collector and the dashboard.

Port of `ts/packages/zaehlwerk/src/core/http.ts`.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from typing import Any
from urllib.parse import parse_qsl

from ..config import ResolvedConfig
from ..jobs import JobStatus
from ..query import Query
from ..query.shape import js_json
from ..store import Store
from ._util import (
    DAY_MS,
    days_from_civil,
    days_in_month,
    iso_day,
    js_trim,
    utf16_key,
)
from .dashboard import Dashboard
from .types import HandlerContext, HttpRequest, HttpResponse

__all__ = ["Handler", "csv_cell"]

_ENDPOINTS = ("meta", "stats", "access-log")
_DEFAULT_LIMIT = 100
_MAX_LIMIT = 1000
_MAX_SAFE_INTEGER = 9_007_199_254_740_991
_DATE = re.compile(r"(\d{4})-(\d{2})-(\d{2})", re.ASCII)
_LAST = re.compile(r"(\d{1,6})d", re.ASCII)
_RANGE = re.compile(r"(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})", re.ASCII)
_DIGITS = re.compile(r"\d{1,15}", re.ASCII)
_FORMULA = re.compile(r"[=+\-@\t\r]")
_STATS_PARAMS = ("metrics", "dimension", "granularity", "period", "from", "to")
_CSV_COLUMNS = ("at", "actor", "action", "outcome", "question")
_OUTCOMES = ("answered", "not_allowed_by_profile", "invalid_question")


class BadRequest(Exception):
    """A malformed request: answered with 400 `invalid_question`."""


Params = list[tuple[str, str]]


def _json(
    body: Any, status: int = 200, headers: Mapping[str, str] | None = None
) -> HttpResponse:
    out = {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        **(headers or {}),
    }
    return HttpResponse(
        status, list(out.items()), (js_json(body) or "").encode("utf-8")
    )


def _forbidden() -> HttpResponse:
    return _json({"error": "forbidden"}, 403)


def _not_allowed(message: str) -> HttpResponse:
    return _json({"error": "not_allowed_by_profile", "message": message}, 403)


def _invalid(message: str) -> HttpResponse:
    return _json({"error": "invalid_question", "message": message}, 400)


def _real_day(d: str) -> int:
    m = _DATE.fullmatch(d)
    if m is not None:
        y, mo, da = (int(g) for g in m.groups())
        if 1 <= mo <= 12 and 1 <= da <= days_in_month(y, mo):
            return days_from_civil(y, mo, da) * DAY_MS
    raise BadRequest(f"{d} is not a date, expected YYYY-MM-DD")


def _get(params: Params, key: str) -> str | None:
    return next((v for k, v in params if k == key), None)


def _single(params: Params, allowed: tuple[str, ...]) -> None:
    """Each parameter at most once, none unknown (`filter.*` aside)."""
    seen: set[str] = set()
    for key, _ in params:
        if key not in allowed and not key.startswith("filter."):
            raise BadRequest(f"unknown parameter {key}")
        if key in seen and key not in ("dimension", "metrics"):
            raise BadRequest(f"{key} is given more than once")
        seen.add(key)


def _list(params: Params, key: str) -> list[str]:
    out = [js_trim(s) for k, v in params if k == key for s in v.split(",")]
    if "" in out:
        raise BadRequest(f"{key} has an empty value")
    return out


def _period(params: Params, now: int, cap: int) -> dict[str, str]:
    p = _get(params, "period")
    frm = _get(params, "from")
    to = _get(params, "to")
    if (p is None) == (frm is None and to is None):
        raise BadRequest("give either period, or from and to")
    if p is not None:
        last = _LAST.fullmatch(p)
        rng = _RANGE.fullmatch(p)
        if last is not None:
            n = int(last.group(1))
            if n < 1:
                raise BadRequest("period must cover at least one day")
            today = now // DAY_MS * DAY_MS
            result = {
                "from": iso_day(today - n * DAY_MS),
                "to": iso_day(today - DAY_MS),
            }
        elif rng is not None:
            result = {"from": rng.group(1), "to": rng.group(2)}
        else:
            raise BadRequest("period must be <N>d or <from>..<to>")
    else:
        if frm is None or to is None:
            raise BadRequest("from and to go together")
        result = {"from": frm, "to": to}
    span = (_real_day(result["to"]) - _real_day(result["from"])) // DAY_MS + 1
    if span > cap:
        raise BadRequest(
            f"the period covers {span} days; "
            f"the longest allowed is {cap} (maxPeriodDays)"
        )
    return result


def _to_question(params: Params, now: int, cap: int) -> dict[str, Any]:
    _single(params, _STATS_PARAMS)
    metrics = _list(params, "metrics")
    if not metrics:
        raise BadRequest("metrics is required")
    q: dict[str, Any] = {"metrics": metrics, "period": _period(params, now, cap)}
    dimensions = _list(params, "dimension")
    if dimensions:
        q["dimensions"] = dimensions
    granularity = _get(params, "granularity")
    if granularity is not None:
        q["granularity"] = granularity
    filters: dict[str, list[str]] = {}
    for key, value in params:
        if not key.startswith("filter."):
            continue
        dimension = key[len("filter.") :]
        if dimension == "" or value == "":
            raise BadRequest(f"{key} needs a dimension and a value")
        if dimension in filters:
            raise BadRequest(f"{key} is given more than once")
        filters[dimension] = [value]
    if filters:
        q["filters"] = filters
    return q


def csv_cell(value: str) -> str:
    """RFC 4180 cell; a leading `= + - @ TAB CR` is defused against formulas."""
    safe = f"'{value}" if _FORMULA.match(value) else value
    if re.search(r'[",\r\n]', safe):
        return '"' + safe.replace('"', '""') + '"'
    return safe


def _number_param(params: Params, key: str, lo: int, hi: int) -> int | None:
    v = _get(params, key)
    if v is None:
        return None
    if not _DIGITS.fullmatch(v) or not lo <= int(v) <= hi:
        raise BadRequest(f"{key} must be an integer from {lo} to {hi}")
    return int(v)


def _query_params(query: str) -> Params:
    """`new URLSearchParams(query)`."""
    return parse_qsl(query.removeprefix("?"), keep_blank_values=True)


class Handler:
    """The framework-neutral handler for the HTTP API."""

    def __init__(
        self,
        *,
        cfg: ResolvedConfig,
        query: Query,
        store: Store,
        status: Callable[[], JobStatus],
        begin: Callable[[], None],
        is_closed: Callable[[], bool],
        collect: Callable[[HttpRequest, HandlerContext], HttpResponse] | None,
        rejected: Callable[[], int],
        now: Callable[[], int],
    ) -> None:
        self._cfg = cfg
        self._query = query
        self._store = store
        self._status = status
        self._begin = begin
        self._is_closed = is_closed
        self._collect = collect
        self._rejected = rejected
        self._now = now
        self._prefix = "" if cfg.base_path == "/" else cfg.base_path
        self._paths = {f"{self._prefix}/api/v1/{e}": e for e in _ENDPOINTS}
        self._dashboard = Dashboard(cfg.base_path, cfg.dashboard)

    def _can(self, req: Any, action: str) -> bool:
        return bool(self._cfg.authorize(req, action) is True)

    def _actor(self, req: Any, ctx: HandlerContext) -> str:
        if isinstance(ctx.actor, str) and ctx.actor != "":
            return ctx.actor
        identify = self._cfg.identify
        found = identify(req) if identify is not None else None
        return found if isinstance(found, str) and found != "" else "anonymous"

    def _meta(self, req: Any) -> HttpResponse:
        cfg = self._cfg
        profile = cfg.profile
        rights = {
            "view": True,
            "admin": self._can(req, "admin"),
            "audit": self._can(req, "audit"),
        }
        status = self._status()
        hour = profile.time_resolution == "hour" and profile.rollup_hour.enabled
        routes = None if cfg.collector is None else cfg.collector.routes
        return _json(
            {
                "profile": cfg.profile_id,
                "app": cfg.app,
                "metrics": ["events", "visitors", "visitor_days"],
                "dimensions": self._query.dimensions,
                "modules": {"depth": cfg.modules_depth},
                "granularities": ["day", "hour"] if hour else ["day"],
                "k": self._query.k,
                "max_period_days": cfg.max_period_days,
                "retention": {
                    "raw_days": cfg.retention.get("rawDays", profile.raw_retention),
                    "rollup_hour_months": (
                        cfg.retention.get(
                            "rollupHourMonths", profile.rollup_hour.retention_months
                        )
                        if hour
                        else None
                    ),
                    "rollup_day_months": cfg.retention.get(
                        "rollupDayMonths", profile.rollup_day.retention_months
                    ),
                },
                "last_day_close": status.last_day_close,
                "day_close_overdue": status.day_close_overdue,
                "rights": rights,
                "access_log": cfg.access_log,
                "access_log_exportable": cfg.access_log
                and profile.access_log_exportable,
                "collector": cfg.collector is not None,
                "collector_rejected": self._rejected(),
                "routes": list(routes) if isinstance(routes, list) else [],
                "events": sorted({*cfg.props, *cfg.events}, key=utf16_key),
            }
        )

    def _stats(self, req: Any, params: Params, ctx: HandlerContext) -> HttpResponse:
        question = _to_question(params, self._now(), self._cfg.max_period_days)
        actor = self._actor(req, ctx)
        answer = self._query.ask(actor, question)
        if "error" not in answer:
            return _json(answer)
        body = {"error": answer["error"], "message": answer["detail"]}
        return _json(body, 400 if answer["error"] == "invalid_question" else 403)

    def _access_log(
        self, req: Any, params: Params, ctx: HandlerContext
    ) -> HttpResponse:
        cfg = self._cfg
        _single(params, ("limit", "before", "format", "actor", "outcome"))
        fmt = _get(params, "format")
        if fmt is None:
            fmt = "json"
        if fmt not in ("json", "csv"):
            raise BadRequest("format must be json or csv")
        limit = _number_param(params, "limit", 1, _MAX_LIMIT)
        if limit is None:
            limit = _DEFAULT_LIMIT
        before = _number_param(params, "before", 1, _MAX_SAFE_INTEGER)
        actor_filter = _get(params, "actor")
        if actor_filter == "":
            raise BadRequest("actor must not be empty")
        outcome = _get(params, "outcome")
        if outcome is not None and outcome not in _OUTCOMES:
            raise BadRequest(f"outcome must be one of {', '.join(_OUTCOMES)}")
        actor = self._actor(req, ctx)
        shape: dict[str, Any] = {"format": fmt, "limit": limit}
        for key, value in (
            ("before", before),
            ("actor", actor_filter),
            ("outcome", outcome),
        ):
            if value is not None:
                shape[key] = value
        refused = (
            "the access log is off"
            if not cfg.access_log
            else "the profile does not offer the access-log export"
            if fmt == "csv" and not cfg.profile.access_log_exportable
            else None
        )
        if refused is not None:
            # Refused reads are handed to onAccess (and logged, when the log
            # is on) like refused questions.
            self._query.log_read(actor, shape, "not_allowed_by_profile")
            return _not_allowed(refused)
        self._query.log_read(actor, shape)
        rows = self._store.read_access(
            cfg.app, limit + 1, before, actor=actor_filter, outcome=outcome
        )
        page = rows[:limit]
        nxt = str(page[-1].id) if len(rows) > limit and page else None
        entries = [
            {
                "at": _iso_ms(r.at),
                "actor": r.actor,
                "action": r.action,
                "outcome": r.outcome,
                "question": r.question,
            }
            for r in page
        ]
        if fmt == "json":
            return _json({"entries": entries, "next": nxt})
        lines = [
            ",".join(_CSV_COLUMNS),
            *(",".join(csv_cell(e[c] or "") for c in _CSV_COLUMNS) for e in entries),
        ]
        headers = [
            ("content-type", "text/csv; charset=utf-8"),
            ("content-disposition", 'attachment; filename="zaehlwerk-access-log.csv"'),
            ("cache-control", "no-store"),
        ]
        if nxt is not None:
            headers.append(("x-zaehlwerk-next", nxt))
        return HttpResponse(200, headers, ("\r\n".join(lines) + "\r\n").encode("utf-8"))

    def __call__(self, request: HttpRequest, ctx: HandlerContext) -> HttpResponse:
        try:
            res = self._route(request, ctx)
            # Defence in depth: no header value may carry a line break.
            if any(re.search(r"[\r\n]", f"{k}{v}") for k, v in res.headers):
                raise ValueError("a response header has a line break")
            return res
        except BadRequest as e:
            return _invalid(str(e))
        except Exception:
            if self._is_closed():
                return _json({"error": "unavailable"}, 503)
            return _json({"error": "internal"}, 500)

    def _route(self, request: HttpRequest, ctx: HandlerContext) -> HttpResponse:
        path = request.path
        prefix = self._prefix
        if path == f"{prefix}/collect" and self._collect is not None:
            if self._is_closed():
                return _json({"error": "unavailable"}, 503)
            self._begin()
            return self._collect(request, ctx)
        file = self._dashboard.match(path)
        if file is not None:
            if request.method != "GET":
                return _json({"error": "method_not_allowed"}, 405, {"allow": "GET"})
            if self._is_closed():
                return _json({"error": "unavailable"}, 503)
            return self._dashboard.serve(file, request.headers, request.query)
        endpoint = self._paths.get(path)
        if endpoint is None:
            return _json({"error": "not_found"}, 404)
        if request.method != "GET":
            return _json({"error": "method_not_allowed"}, 405, {"allow": "GET"})
        if self._is_closed():
            return _json({"error": "unavailable"}, 503)
        req = request if ctx.request is None else ctx.request
        allowed = (
            (self._can(req, "audit") or self._can(req, "admin"))
            if endpoint == "access-log"
            else self._can(req, "view")
        )
        if not allowed:
            return _forbidden()
        self._begin()
        if endpoint == "meta":
            return self._meta(req)
        params = _query_params(request.query)
        if endpoint == "stats":
            return self._stats(req, params, ctx)
        return self._access_log(req, params, ctx)


def _iso_ms(ms: int) -> str:
    """`new Date(ms).toISOString()`."""
    day = iso_day(ms)
    rem = ms - ms // DAY_MS * DAY_MS
    h, rem = divmod(rem, 3_600_000)
    m, rem = divmod(rem, 60_000)
    s, milli = divmod(rem, 1000)
    return f"{day}T{h:02d}:{m:02d}:{s:02d}.{milli:03d}Z"

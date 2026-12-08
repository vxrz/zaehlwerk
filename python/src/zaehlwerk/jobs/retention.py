"""The retention job (port of `jobs/retention.ts`)."""

from __future__ import annotations

import calendar
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime

from ..profiles import Profile
from ..store import Store
from .keys import META_DAY_CLOSE_LAST, META_ROLLUP_HOUR_LAST, scoped_key
from .rollup import check_now

__all__ = ["RetentionReport", "retention", "subtract_months"]

HOUR_MS = 3_600_000
DAY_MS = 86_400_000


@dataclass(frozen=True)
class RetentionReport:
    rollup_hour: int
    rollup_day: int
    events: int


def _months(v: int | None, maximum: int, name: str) -> int:
    if v is None:
        return maximum
    if not isinstance(v, int) or isinstance(v, bool) or v < 0:
        raise ValueError(f"retention.{name} must be a non-negative integer")
    if v > maximum:
        raise ValueError(
            f"retention.{name} is {v} but the profile allows at most {maximum}; "
            "it can only be shortened"
        )
    return v


def subtract_months(ms: int, n: int) -> int:
    """`ms` minus whole calendar months in UTC. The day is clamped to the
    last day of the target month: 31 Mar minus 1 month is 28 Feb."""
    d = datetime.fromtimestamp(ms // 1000, UTC)
    total = d.year * 12 + (d.month - 1) - n
    year, month = divmod(total, 12)
    month += 1
    day = min(d.day, calendar.monthrange(year, month)[1])
    out = d.replace(year=year, month=month, day=day)
    return int(out.timestamp()) * 1000 + ms % 1000


def _day_of(ms: int) -> str:
    return datetime.fromtimestamp(ms // 1000, UTC).strftime("%Y-%m-%d")


def _day_start(day: str) -> int:
    return round(datetime.fromisoformat(day).replace(tzinfo=UTC).timestamp() * 1000)


def retention(
    store: Store,
    *,
    now: int,
    profile: Profile,
    overrides: Mapping[str, int] | None = None,
    app: str | None = None,
) -> RetentionReport:
    """Deletes rollups and raw events older than their lifetime. Raw events
    are also kept while an hour is not rolled up (after the rollup
    watermark) or a day is not closed by day close; a missing marker means
    nothing is rolled up or closed yet. `raw_retention: day_close` is day
    close's job and is left alone here."""
    check_now("retention", now)
    o = overrides or {}
    hour_months = _months(
        o.get("rollupHourMonths"),
        profile.rollup_hour.retention_months,
        "rollupHourMonths",
    )
    day_months = _months(
        o.get("rollupDayMonths"),
        profile.rollup_day.retention_months,
        "rollupDayMonths",
    )
    raw_policy = profile.raw_retention
    if "rawDays" in o:
        if raw_policy == "day_close":
            raise ValueError(
                "retention.rawDays is not allowed: the profile keeps raw events "
                "until day close"
            )
        assert isinstance(raw_policy, int)
        _months(o["rawDays"], raw_policy, "rawDays")
    raw_days = o.get("rawDays", raw_policy)

    jobs = store.jobs
    rollup_hour = jobs.delete_rollup_hour_before(subtract_months(now, hour_months), app)
    rollup_day = jobs.delete_rollup_day_before(
        _day_of(subtract_months(now, day_months)), app
    )
    events = 0
    if raw_days != "day_close":
        assert isinstance(raw_days, int)
        cutoff: float = now - raw_days * DAY_MS
        # Not rolled up yet: keep the raw events of every hour after the
        # watermark.
        if profile.rollup_hour.enabled:
            mark = jobs.get_meta(scoped_key(META_ROLLUP_HOUR_LAST, app))
            cutoff = min(cutoff, float("-inf") if mark is None else int(mark) + HOUR_MS)
        # Not closed yet: keep every day after the last closed one.
        closed = jobs.get_meta(META_DAY_CLOSE_LAST)
        # An empty marker (created, not yet claimed) is not a day: as in
        # TypeScript, where its date is NaN, nothing is deleted.
        cutoff = min(
            cutoff,
            float("-inf")
            if closed is None or closed == ""
            else _day_start(closed) + DAY_MS,
        )
        if cutoff != float("-inf"):
            events = jobs.delete_events_before(int(cutoff), app)
    return RetentionReport(rollup_hour, rollup_day, events)

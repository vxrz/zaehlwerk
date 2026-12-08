"""The hourly rollup job (port of `jobs/rollup.ts`)."""

from __future__ import annotations

from dataclasses import dataclass

from ..profiles import Profile
from ..store import Store
from .keys import META_ROLLUP_HOUR_LAST, ROLLUP_GRACE_MS, scoped_key

__all__ = ["RollupReport", "rollup"]

HOUR_MS = 3_600_000
_MIN_SAFE = -(2**53 - 1)


@dataclass(frozen=True)
class RollupReport:
    #: True when the profile keeps no hourly rollups; nothing was done.
    skipped: bool
    #: Hours for which rollup rows were written.
    hours: int
    #: First and last hour bucket (ms) the watermark moved over, or None.
    from_: int | None
    to: int | None


def check_now(job: str, now: int) -> None:
    if not isinstance(now, int) or isinstance(now, bool):
        raise TypeError(f"{job}: now must be an integer millisecond timestamp")


def rollup(
    store: Store, *, now: int, profile: Profile, app: str | None = None
) -> RollupReport:
    """Writes `rollup_hour` for every closed hour not rolled up yet.
    Idempotent and safe to run concurrently: counts are written as absolute
    upserts and the watermark only moves forward. Hours at or below the
    watermark are never recomputed, as their raw events may be gone."""
    check_now("rollup", now)
    if not profile.rollup_hour.enabled:
        return RollupReport(True, 0, None, None)

    key = scoped_key(META_ROLLUP_HOUR_LAST, app)
    jobs = store.jobs
    # The last hour that is closed: its end plus the grace is not after now.
    last_closed = (now - ROLLUP_GRACE_MS) // HOUR_MS * HOUR_MS - HOUR_MS

    mark = jobs.get_meta(key)
    watermark = None if mark is None else int(mark)
    cursor = _MIN_SAFE if watermark is None else watermark + HOUR_MS
    hours = 0
    first: int | None = None
    last: int | None = None

    while True:
        ts = jobs.first_event_at_or_after(cursor, app)
        bucket = None if ts is None else ts // HOUR_MS * HOUR_MS
        if bucket is None or bucket > last_closed:
            # No events left in closed hours. Move the watermark over the
            # empty tail, but only once it is anchored (a first run with no
            # events has nothing to start from).
            anchored = watermark is not None or hours > 0
            if anchored and last_closed >= cursor:
                jobs.advance_meta(key, last_closed, now)
                if first is None:
                    first = cursor
                last = last_closed
            break
        jobs.rollup_hour(bucket, key, now, app)
        hours += 1
        if first is None:
            first = bucket
        last = bucket
        cursor = bucket + HOUR_MS
    return RollupReport(False, hours, first, last)

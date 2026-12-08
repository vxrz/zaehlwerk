"""Time helpers: integer milliseconds UTC."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

__all__ = ["truncate_ts", "utc_day"]

_HOUR_MS = 3_600_000
_DAY_MS = 86_400_000
_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


def truncate_ts(at: int, resolution: str) -> int:
    """Floors a millisecond timestamp to the start of its UTC hour or day."""
    unit = _HOUR_MS if resolution == "hour" else _DAY_MS
    return at // unit * unit


def utc_day(at: int) -> str:
    """The UTC day (`YYYY-MM-DD`) of a millisecond timestamp."""
    return (_EPOCH + timedelta(milliseconds=at)).strftime("%Y-%m-%d")

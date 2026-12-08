"""The `<prefix>meta` keys of the jobs (port of `jobs/keys.ts`)."""

from __future__ import annotations

__all__ = [
    "META_DAY_CLOSE_LAST",
    "META_ROLLUP_HOUR_LAST",
    "ROLLUP_GRACE_MS",
    "scoped_key",
]

#: Grace after an hour ends before it counts as closed; absorbs clock skew.
ROLLUP_GRACE_MS = 5 * 60_000

#: Key of the hourly rollup watermark: the bucket (ms) of the last rolled-up
#: hour. A job scoped to one app uses `<key>/<app>`.
META_ROLLUP_HOUR_LAST = "job/rollup_hour/last"

#: Key day close writes: the last closed day as `YYYY-MM-DD`. Retention keeps
#: the raw events of every later day, and of all days while it is absent.
META_DAY_CLOSE_LAST = "job/day_close/last"


def scoped_key(key: str, app: str | None) -> str:
    """The watermark key for a job run, optionally scoped to one app."""
    return key if app is None else f"{key}/{app}"

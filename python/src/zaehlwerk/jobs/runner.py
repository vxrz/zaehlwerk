"""Leases, the in-process scheduler and the overdue check (port of
`jobs/runner.ts`).

Python is synchronous, so the scheduler is a daemon thread with a
`threading.Timer`, and the background run of an overdue day close is a
thread. Neither needs a dependency. A host connection used by these threads
must be usable from them: for `sqlite3` that means
`check_same_thread=False` (the executor's lock serialises its users).
"""

from __future__ import annotations

import sqlite3
import threading
import uuid
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Generic, Literal, TypeVar

from ..profiles import Profile
from ..store import Store
from .day_close import DayCloseReport, day_close
from .keys import META_DAY_CLOSE_LAST, ROLLUP_GRACE_MS
from .retention import RetentionReport, retention
from .rollup import RollupReport, rollup

__all__ = [
    "LEASE_DAY_CLOSE",
    "LEASE_MS",
    "LEASE_RETENTION",
    "LEASE_ROLLUP",
    "OVERDUE_AFTER_MS",
    "OVERDUE_CHECK_MS",
    "JobResult",
    "JobRunner",
    "JobStatus",
    "JobsContext",
    "RunReport",
    "must_be_closed",
]

HOUR_MS = 3_600_000
DAY_MS = 86_400_000

#: How long a job lease lasts; an expired lease may be taken over.
LEASE_MS = 10 * 60_000
#: `nudge` reads the meta table at most this often per runner.
OVERDUE_CHECK_MS = 60_000
#: Day close is overdue when its day ended longer ago than this.
OVERDUE_AFTER_MS = 2 * HOUR_MS

#: `<prefix>meta` names of the job leases.
LEASE_ROLLUP = "lease/rollup"
LEASE_DAY_CLOSE = "lease/day_close"
LEASE_RETENTION = "lease/retention"

R = TypeVar("R")


@dataclass(frozen=True)
class JobResult(Generic[R]):
    """A job's result: it ran (`report`), another process held its lease
    (`reason == "leased"`), or a driver handed it to a workflow engine
    (`reason == "queued"`, with its `run_id`)."""

    ran: bool
    report: R | None = None
    reason: Literal["leased", "queued"] | None = None
    run_id: str | None = None


@dataclass(frozen=True)
class RunReport:
    rollup: JobResult[RollupReport]
    day_close: JobResult[DayCloseReport]
    retention: JobResult[RetentionReport]


@dataclass(frozen=True)
class JobStatus:
    last_day_close: str | None
    day_close_overdue: bool


@dataclass(frozen=True)
class JobsContext:
    """What a jobs driver gets to run the jobs with."""

    store: Store
    profile: Profile
    props: Mapping[str, Sequence[str]]
    retention: Mapping[str, int]
    #: The runner's `onWarning`; never raises.
    warn: Callable[[Any], None]


def _to_day(ms: int) -> str:
    return datetime.fromtimestamp(ms // 1000, UTC).strftime("%Y-%m-%d")


def _day_start(day: str) -> int:
    return round(datetime.fromisoformat(day).replace(tzinfo=UTC).timestamp() * 1000)


def must_be_closed(now: int) -> str:
    """The last day that must be closed at `now`, as `YYYY-MM-DD`."""
    return _to_day((now - OVERDUE_AFTER_MS) // DAY_MS * DAY_MS - DAY_MS)


def _hint(e: BaseException) -> str:
    """What to do about a SQLite connection that refuses another thread."""
    if isinstance(e, sqlite3.ProgrammingError) and "thread" in str(e):
        return (
            " (open the SQLite connection with check_same_thread=False, "
            "or set jobs to 'manual')"
        )
    return ""


_LEASED: JobResult[Any] = JobResult(False, reason="leased")


class JobRunner:
    """Runs the three jobs under leases, on a timer and on demand."""

    def __init__(
        self,
        *,
        store: Store,
        profile: Profile,
        clock: Callable[[], int],
        warn: Callable[[str, str, BaseException | None, str | None], None],
        props: Mapping[str, Sequence[str]] | None = None,
        modules_depth: int = 1,
        retention_overrides: Mapping[str, int] | None = None,
        jobs: str | object = "auto",
    ) -> None:
        self._store = store
        self._profile = profile
        self._clock = clock
        self._warn = warn
        self._props = props or {}
        self._depth = modules_depth
        self._retention = retention_overrides or {}
        self._mode = jobs if isinstance(jobs, str) else "auto"
        self._hand_over: Callable[[int], RunReport] | None = None
        if not isinstance(jobs, str):
            self._hand_over = jobs.bind(  # type: ignore[attr-defined]
                JobsContext(
                    store=store,
                    profile=profile,
                    props=self._props,
                    retention=self._retention,
                    warn=lambda w: warn(w.code, w.message, w.error, None),
                )
            )
        self._cv = threading.Condition()
        self._closed = False
        self._running = False
        #: A timer tick or nudge arrived during a run: run once more after it.
        self._again = False
        self._timer: threading.Timer | None = None
        self._last_check: int | None = None
        self._warned_for: str | None = None

    # -- running ---------------------------------------------------------

    def _leased(self, name: str, now: int, fn: Callable[[], R]) -> JobResult[R]:
        jobs = self._store.jobs
        owner = str(uuid.uuid4())
        if not jobs.acquire_lease(name, owner, now, now + LEASE_MS):
            return _LEASED
        try:
            return JobResult(True, report=fn())
        finally:
            # A failed release must not hide the job's result or error; the
            # lease then simply expires.
            with suppress(Exception):
                jobs.release_lease(name, owner, now)

    def run_jobs(self, at: int | None = None) -> RunReport:
        """Runs rollup, day close and retention in this order, each under
        its own lease. A job that raises releases its lease and the
        following jobs still run; the first error is then raised."""
        now = self._clock() if at is None else at
        if self._hand_over is not None:
            return self._hand_over(now)
        errors: list[Exception] = []

        def settle(name: str, fn: Callable[[], R]) -> JobResult[R]:
            try:
                return self._leased(name, now, fn)
            except Exception as e:
                errors.append(e)
                return _LEASED

        store, profile = self._store, self._profile
        r = settle(LEASE_ROLLUP, lambda: rollup(store, now=now, profile=profile))
        d = settle(
            LEASE_DAY_CLOSE,
            lambda: day_close(
                store,
                now=now,
                profile=profile,
                props=self._props,
                modules_depth=self._depth,
            ),
        )
        t = settle(
            LEASE_RETENTION,
            lambda: retention(
                store, now=now, profile=profile, overrides=self._retention
            ),
        )
        if errors:
            raise errors[0]
        return RunReport(r, d, t)

    def status(self) -> JobStatus:
        """The last closed day and whether day close is overdue."""
        jobs = self._store.jobs
        mark = jobs.get_meta(META_DAY_CLOSE_LAST)
        last = None if mark is None or mark == "" else mark
        due = must_be_closed(self._clock())
        if last is not None:
            return JobStatus(last, last < due)
        # Never closed: overdue only if an event of a day that should be
        # closed by now is waiting (a fresh install is not overdue).
        first = jobs.first_event_at_or_after(-(2**53 - 1))
        return JobStatus(None, first is not None and first < _day_start(due) + DAY_MS)

    # -- the scheduler -----------------------------------------------------

    def _background(self) -> None:
        """Starts `run_jobs()` in a thread unless one is in flight."""
        with self._cv:
            if self._closed:
                return
            if self._running:
                self._again = True
                return
            self._running = True
        threading.Thread(target=self._loop, name="zaehlwerk-jobs", daemon=True).start()

    def _loop(self) -> None:
        while True:
            try:
                self.run_jobs()
            except Exception as e:
                self._warn(
                    "job_failed", f"Zählwerk: a job failed: {e}{_hint(e)}", e, None
                )
            with self._cv:
                if self._again and not self._closed:
                    self._again = False
                    continue
                break
        try:
            self._arm()
        except Exception as e:
            self._warn(
                "job_failed",
                "Zählwerk: could not schedule the next job run",
                e,
                None,
            )
        finally:
            with self._cv:
                self._running = False
                self._cv.notify_all()

    def _arm(self) -> None:
        with self._cv:
            if self._timer is not None:
                self._timer.cancel()
            self._timer = None
            if self._closed or self._mode != "auto":
                return
            t = self._clock()
            nxt = ((t - ROLLUP_GRACE_MS) // HOUR_MS + 1) * HOUR_MS + ROLLUP_GRACE_MS
            timer = threading.Timer(max(nxt - t, 1_000) / 1000, self._tick)
            timer.daemon = True
            self._timer = timer
            timer.start()

    def _tick(self) -> None:
        with self._cv:
            self._timer = None
        self._background()
        # If a run is in flight it re-arms when done.
        with self._cv:
            idle = not self._running
        if idle:
            self._arm()

    def start(self) -> None:
        """`'auto'`: catches up in the background and arms the timer.
        `'manual'`: nothing."""
        if self._closed or self._mode != "auto":
            return
        self._background()

    def nudge(self) -> None:
        """For ingestion and questions: at most once a minute, checks whether
        day close is overdue and, if so, warns (once per overdue day) and
        starts `run_jobs()` in the background. Never raises, never waits for
        the jobs."""
        if self._closed:
            return
        try:
            at = self._clock()
            last = self._last_check
            if last is not None and at - last < OVERDUE_CHECK_MS:
                return
            self._last_check = at
            s = self.status()
            if not s.day_close_overdue:
                return
            day = must_be_closed(at)
            if self._warned_for != day:
                self._warned_for = day
                self._warn(
                    "day_close_overdue",
                    "Zählwerk: day close is overdue; the last closed day is "
                    f"{s.last_day_close or 'none'}. Starting the jobs.",
                    None,
                    s.last_day_close,
                )
            self._background()
        except Exception as e:
            self._warn(
                "job_failed",
                f"Zählwerk: the day close check failed: {e}{_hint(e)}",
                e,
                None,
            )

    def idle(self, timeout: float | None = None) -> bool:
        """Waits until no background run is in flight; False on timeout."""
        with self._cv:
            return self._cv.wait_for(lambda: not self._running, timeout)

    def close(self) -> None:
        """Stops the timer and waits for background work; later `start` and
        `nudge` do nothing."""
        with self._cv:
            self._closed = True
            if self._timer is not None:
                self._timer.cancel()
            self._timer = None
        self.idle()

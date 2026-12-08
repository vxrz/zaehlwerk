"""Rollup, day close, retention, leases, the scheduler and the overdue check."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest

from zaehlwerk import (
    RecordInput,
    RequestContext,
    Zaehlwerk,
    ZwWarning,
    load_profiles,
)
from zaehlwerk.ingest import EventRow
from zaehlwerk.jobs import (
    LEASE_DAY_CLOSE,
    LEASE_MS,
    LEASE_ROLLUP,
    must_be_closed,
    retention,
    subtract_months,
)
from zaehlwerk.jobs import runner as runner_module

UA = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0"


def T(iso: str) -> int:
    return round(datetime.fromisoformat(iso).astimezone(UTC).timestamp() * 1000)


D1 = T("2026-12-01T09:15:00+00:00")


class Harness:
    def __init__(self, check_same_thread: bool = False, **config: Any) -> None:
        self.conn = sqlite3.connect(":memory:", check_same_thread=check_same_thread)
        self.warnings: list[ZwWarning] = []
        self.clock = D1
        full: dict[str, Any] = {
            "profile": "product",
            "database": self.conn,
            "app": "steward",
            "jobs": "manual",
            "onWarning": self.warnings.append,
            "now": lambda: self.clock,
            "identify": lambda req: (req or {}).get("user"),
            **config,
        }
        self.zw = Zaehlwerk(full)

    def view(self, route: str = "/processes/:id", user: str = "u1") -> None:
        self.zw.record(
            RecordInput(
                headers={"user-agent": UA},
                remote_address="203.0.113.7",
                request={"user": user},
                route=route,
                content_type="text/html",
            )
        )

    def all(self, sql: str) -> list[dict[str, Any]]:
        cur = self.conn.execute(sql)
        names = [d[0] for d in cur.description]
        return [dict(zip(names, r, strict=True)) for r in cur.fetchall()]


@pytest.fixture
def h() -> Iterator[Harness]:
    harness = Harness()
    yield harness
    harness.zw.close()


def test_subtract_months_goes_back_whole_months_and_clamps_the_day() -> None:
    assert subtract_months(T("2026-03-31T10:00:00+00:00"), 1) == T(
        "2026-02-28T10:00:00+00:00"
    )
    assert subtract_months(T("2026-01-15T00:00:00+00:00"), 13) == T(
        "2024-12-15T00:00:00+00:00"
    )
    assert subtract_months(T("2028-03-31T00:00:00+00:00"), 1) == T(
        "2028-02-29T00:00:00+00:00"
    )
    assert subtract_months(T("2026-12-01T00:00:00+00:00"), 0) == T(
        "2026-12-01T00:00:00+00:00"
    )
    assert subtract_months(T("2026-12-01T00:00:00.123+00:00"), 0) == T(
        "2026-12-01T00:00:00.123+00:00"
    )


def test_must_be_closed_is_the_last_day_ended_two_hours_ago() -> None:
    assert must_be_closed(T("2026-12-02T01:59:59+00:00")) == "2026-11-30"
    assert must_be_closed(T("2026-12-02T02:00:00+00:00")) == "2026-12-01"


def test_rollup_waits_for_the_grace_period_and_repeats_change_nothing(
    h: Harness,
) -> None:
    h.view()

    def hour() -> list[dict[str, Any]]:
        return h.all("SELECT bucket, events FROM zw_rollup_hour")

    h.zw.run_jobs(T("2026-12-01T10:04:00+00:00"))
    assert hour() == []
    h.zw.run_jobs(T("2026-12-01T10:05:00+00:00"))
    assert hour() == [{"bucket": T("2026-12-01T09:00:00+00:00"), "events": 1}]
    h.zw.run_jobs(T("2026-12-01T11:30:00+00:00"))
    assert len(hour()) == 1


def test_hourly_rollup_is_skipped_where_the_profile_keeps_none() -> None:
    h = Harness(profile="workforce")
    h.view()
    report = h.zw.run_jobs(T("2026-12-01T12:00:00+00:00"))
    assert report.rollup.report is not None and report.rollup.report.skipped
    assert h.all("SELECT * FROM zw_rollup_hour") == []
    h.zw.close()


def test_day_close_writes_module_cells_for_views_only(h: Harness) -> None:
    h.view("/processes/:id", "u1")
    h.view("/processes/:id", "u2")
    h.view("/audit", "u1")
    h.zw.track("report.exported", request=RequestContext(headers={"user-agent": UA}))
    h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    cells = h.all(
        "SELECT name, kind, events, visitors FROM zw_rollup_day "
        "WHERE grouping = 'kind,module.1' ORDER BY name, kind"
    )
    assert cells == [
        {"name": "/audit", "kind": "view", "events": 1, "visitors": 1},
        {"name": "/processes", "kind": "view", "events": 2, "visitors": 2},
    ]
    # No module cell is written for an event, and none holds a name too.
    assert (
        h.all(
            "SELECT 1 AS x FROM zw_rollup_day WHERE grouping LIKE '%module%' "
            "AND (kind <> 'view' OR grouping LIKE '%,name%' OR grouping LIKE 'name%')"
        )
        == []
    )


def test_events_without_a_person_count_but_have_no_visitor() -> None:
    h = Harness(eventsWithoutPerson=["webhook.received"])
    h.view()
    h.zw.track("webhook.received")
    h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    total = h.all("SELECT events, visitors FROM zw_rollup_day WHERE grouping = ''")
    assert total == [{"events": 2, "visitors": 1}]
    h.zw.close()


def test_day_close_deletes_the_salt_and_ignores_late_data(h: Harness) -> None:
    h.view()
    h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    assert h.all("SELECT * FROM zw_salt") == []
    before = h.all("SELECT * FROM zw_rollup_day ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9")
    # An event of the closed day with no visitor arrives late: it is not counted.
    h.zw.store.insert_event(
        EventRow(
            ts=D1,
            app="steward",
            kind="view",
            name="/late",
            props=None,
            visitor=None,
            referrer_host=None,
            country=None,
            device="desktop",
        )
    )
    h.zw.run_jobs(T("2026-12-02T01:00:00+00:00"))
    after = h.all("SELECT * FROM zw_rollup_day ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9")
    assert after == before


def test_workforce_day_close_purges_raw_events() -> None:
    h = Harness(profile="workforce")
    h.view()
    h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    assert h.all("SELECT * FROM zw_events") == []
    assert h.all("SELECT * FROM zw_rollup_day WHERE grouping = ''")[0]["events"] == 1
    h.zw.close()


def test_retention_deletes_rollups_after_their_lifetime(h: Harness) -> None:
    h.view()
    h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    assert h.all("SELECT * FROM zw_rollup_hour") != []
    r = h.zw.run_jobs(T("2028-01-10T00:00:00+00:00"))
    assert h.all("SELECT * FROM zw_rollup_hour") == []
    assert h.all("SELECT * FROM zw_rollup_day") != []
    assert r.retention.report is not None and r.retention.report.rollup_hour == 1
    h.zw.run_jobs(T("2029-01-20T00:00:00+00:00"))
    assert h.all("SELECT * FROM zw_rollup_day") == []


def test_retention_keeps_raw_events_that_are_not_rolled_up_or_closed(
    h: Harness,
) -> None:
    h.view()
    # Far past 30 days, but nothing is rolled up or closed yet: the event stays.
    report = retention(
        h.zw.store, now=T("2027-03-01T00:00:00+00:00"), profile=_profile()
    )
    assert report.events == 0
    assert len(h.all("SELECT * FROM zw_events")) == 1


def _profile() -> Any:
    return load_profiles().profiles["product"]


def test_retention_can_only_be_shortened() -> None:
    h = Harness()
    with pytest.raises(ValueError, match="at most"):
        retention(
            h.zw.store,
            now=D1,
            profile=_profile(),
            overrides={"rollupDayMonths": 99},
        )
    h.zw.close()


# -- leases ------------------------------------------------------------------


def test_a_leased_job_is_skipped_until_the_lease_expires(h: Harness) -> None:
    now = T("2026-12-02T00:05:00+00:00")
    assert h.zw.store.jobs.acquire_lease(
        LEASE_ROLLUP, "other-process", now, now + LEASE_MS
    )
    report = h.zw.run_jobs(now)
    assert (report.rollup.ran, report.rollup.reason) == (False, "leased")
    assert report.day_close.ran and report.retention.ran
    # The other process's lease is untouched by our release.
    row = h.all(f"SELECT value, expires_at FROM zw_meta WHERE name = '{LEASE_ROLLUP}'")
    assert row == [{"value": "other-process", "expires_at": now + LEASE_MS}]
    assert h.zw.run_jobs(now + LEASE_MS - 1).rollup.ran is False
    assert h.zw.run_jobs(now + LEASE_MS).rollup.ran is True


def test_a_job_clears_its_lease_when_it_ends(h: Harness) -> None:
    h.zw.run_jobs(D1)
    rows = h.all("SELECT name, expires_at FROM zw_meta WHERE name LIKE 'lease/%'")
    assert sorted(r["name"] for r in rows) == [
        "lease/day_close",
        "lease/retention",
        "lease/rollup",
    ]
    assert all(r["expires_at"] is None for r in rows)


def test_only_one_of_two_callers_takes_a_lease(h: Harness) -> None:
    jobs = h.zw.store.jobs
    assert jobs.acquire_lease("lease/x", "a", D1, D1 + LEASE_MS)
    assert not jobs.acquire_lease("lease/x", "b", D1 + 1, D1 + LEASE_MS)
    jobs.release_lease("lease/x", "b", D1)  # not the owner: no effect
    assert not jobs.acquire_lease("lease/x", "b", D1 + 2, D1 + LEASE_MS)
    jobs.release_lease("lease/x", "a", D1)
    assert jobs.acquire_lease("lease/x", "b", D1 + 3, D1 + LEASE_MS)


def test_a_failing_job_releases_its_lease_and_the_others_still_run(
    h: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    h.view()

    def boom(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("rollup broke")

    monkeypatch.setattr(runner_module, "rollup", boom)
    with pytest.raises(RuntimeError, match="rollup broke"):
        h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    assert h.all("SELECT * FROM zw_rollup_day") != []  # day close ran
    lease = h.all(f"SELECT expires_at FROM zw_meta WHERE name = '{LEASE_ROLLUP}'")
    assert lease == [{"expires_at": None}]


def test_the_runner_of_two_cores_on_one_database_never_runs_a_job_twice() -> None:
    a = Harness()
    b = Zaehlwerk(
        {
            "profile": "product",
            "database": a.conn,
            "app": "steward",
            "jobs": "manual",
            "now": lambda: a.clock,
            "identify": lambda r: None,
        }
    )
    a.view()
    now = T("2026-12-02T00:05:00+00:00")
    assert a.zw.store.jobs.acquire_lease(LEASE_DAY_CLOSE, "a", now, now + LEASE_MS)
    assert b.run_jobs(now).day_close.ran is False
    a.zw.store.jobs.release_lease(LEASE_DAY_CLOSE, "a", now)
    assert b.run_jobs(now).day_close.ran is True
    assert a.zw.run_jobs(now).day_close.ran is True  # idempotent: nothing left
    assert a.all("SELECT * FROM zw_rollup_day WHERE grouping = ''")[0]["events"] == 1
    a.zw.close()
    b.close()


# -- the overdue check -------------------------------------------------------


def test_a_fresh_install_is_not_overdue(h: Harness) -> None:
    h.clock = T("2030-01-01T12:00:00+00:00")
    assert h.zw.status().day_close_overdue is False
    assert h.zw.status().last_day_close is None


def test_a_request_finds_day_close_overdue_runs_it_and_warns_once(h: Harness) -> None:
    h.view()
    assert h.warnings == []
    h.clock = T("2026-12-02T03:00:00+00:00")
    assert h.zw.status().day_close_overdue is True
    h.view(user="u2")
    h.zw.idle()
    assert [w.code for w in h.warnings] == ["day_close_overdue"]
    assert h.warnings[0].last_day_close is None
    assert h.zw.status().last_day_close == "2026-12-01"
    assert h.zw.status().day_close_overdue is False
    assert h.all("SELECT events FROM zw_rollup_day WHERE grouping = ''") == [
        {"events": 1}
    ]
    assert h.all("SELECT day FROM zw_salt") == [{"day": "2026-12-02"}]
    h.view(user="u3")
    h.zw.idle()
    assert [w.code for w in h.warnings] == ["day_close_overdue"]


def test_the_check_reads_at_most_once_a_minute(h: Harness) -> None:
    h.view()
    h.clock = T("2026-12-02T03:00:00+00:00")
    calls: list[int] = []
    real = h.zw._runner.status

    def counted() -> Any:
        calls.append(1)
        return real()

    h.zw._runner.status = counted  # type: ignore[method-assign]
    h.view()
    h.clock += 59_000
    h.view()
    h.zw.idle()
    assert len(calls) == 1
    h.clock += 1_000
    h.view()
    assert len(calls) == 2


def test_track_runs_the_check_too(h: Harness) -> None:
    h.view()
    h.clock = T("2026-12-02T03:00:00+00:00")
    h.zw.track("report.exported", request=RequestContext(headers={"user-agent": UA}))
    h.zw.idle()
    assert [w.code for w in h.warnings] == ["day_close_overdue"]


def test_a_failing_background_run_warns_job_failed(
    h: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    h.view()
    h.clock = T("2026-12-02T03:00:00+00:00")

    def boom(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("no way")

    monkeypatch.setattr(runner_module, "day_close", boom)
    h.view()
    h.zw.idle()
    assert [w.code for w in h.warnings] == ["day_close_overdue", "job_failed"]
    assert "no way" in h.warnings[1].message
    assert isinstance(h.warnings[1].error, RuntimeError)


# -- the scheduler -----------------------------------------------------------


def test_auto_catches_up_in_a_thread_and_close_stops_it() -> None:
    h = Harness(jobs="auto")
    h.view()
    h.zw.close()
    # A second core over the same data, later: its start-up run closes day 1.
    h.clock = T("2026-12-03T00:10:00+00:00")
    z = Zaehlwerk(
        {
            "profile": "product",
            "database": h.conn,
            "app": "steward",
            "now": lambda: h.clock,
            "identify": lambda r: None,
        }
    )
    assert z.idle(5)
    assert z.status().last_day_close == "2026-12-02"
    assert h.all("SELECT events FROM zw_rollup_day WHERE grouping = ''") == [
        {"events": 1}
    ]
    runner = z._runner
    assert runner._timer is not None  # the next hourly run is armed
    z.close()
    assert runner._timer is None
    z.close()  # closing twice is harmless


def test_the_timer_runs_the_jobs_at_the_next_hour_and_grace_period(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    delays: list[float] = []

    class FakeTimer:
        daemon = False

        def __init__(self, interval: float, fn: Any) -> None:
            delays.append(interval)
            self.fn = fn

        def start(self) -> None:
            pass

        def cancel(self) -> None:
            pass

    monkeypatch.setattr(threading, "Timer", FakeTimer)
    h = Harness(jobs="auto")
    h.zw.idle(5)
    # 09:15:00 -> next run 10:05:00 -> 3000 s
    assert delays == [3000.0]
    h.zw.close()


def test_manual_starts_no_thread_and_runs_nothing() -> None:
    before = threading.active_count()
    h = Harness(jobs="manual")
    h.view()
    assert threading.active_count() == before
    assert h.all("SELECT * FROM zw_meta WHERE name LIKE 'lease/%'") == []
    assert h.zw._runner._timer is None
    h.zw.close()


def test_a_connection_that_refuses_threads_gives_a_job_failed_hint() -> None:
    h = Harness(check_same_thread=True, jobs="auto")
    h.zw.idle(5)
    # Migrations ran on this thread; the scheduler thread cannot use the connection.
    assert [w.code for w in h.warnings] == ["job_failed"]
    assert "check_same_thread=False" in h.warnings[0].message
    h.zw.close()


def test_the_overdue_check_gives_the_same_hint_for_a_thread_error() -> None:
    h = Harness(check_same_thread=True)
    h.view()
    h.clock = T("2026-12-02T03:00:00+00:00")
    # A request on another thread cannot use the connection.
    t = threading.Thread(target=lambda: h.zw._runner.nudge())
    t.start()
    t.join()
    assert [w.code for w in h.warnings] == ["job_failed"]
    assert "the day close check failed" in h.warnings[0].message
    assert "check_same_thread=False" in h.warnings[0].message
    h.zw.close()


def test_a_jobs_driver_takes_the_jobs_over() -> None:
    calls: list[int] = []

    class Driver:
        def bind(self, ctx: Any) -> Any:
            assert ctx.profile is not None and ctx.store is not None

            def hand_over(now: int) -> str:
                calls.append(now)
                return "queued"

            return hand_over

    h = Harness(jobs=Driver())
    h.zw.idle(5)
    assert calls == [D1]  # the start-up round goes to the driver, not to leases
    assert h.zw.run_jobs(123) == "queued"  # type: ignore[comparison-overlap]
    assert calls == [D1, 123]
    assert h.all("SELECT * FROM zw_meta WHERE name LIKE 'lease/%'") == []
    h.zw.close()


def test_integer_like_prop_keys_are_not_moved_to_the_front_in_rollups() -> None:
    h = Harness(props={"report.exported": ["10", "9", "b"]})
    h.zw.track(
        "report.exported",
        {"b": "x", "9": 2, "10": 1},
        request=RequestContext(headers={"user-agent": UA}),
    )
    # Raw events keep JavaScript's order: array indexes first.
    assert h.all("SELECT props FROM zw_events") == [{"props": '{"9":2,"10":1,"b":"x"}'}]
    h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    hour = h.all("SELECT props FROM zw_rollup_hour WHERE props <> ''")
    assert hour == [{"props": '{"10":1,"9":2,"b":"x"}'}]
    day = h.all(
        "SELECT props FROM zw_rollup_day WHERE grouping = 'prop.10,prop.9,prop.b'"
    )
    assert day == [{"props": '{"10":"1","9":"2","b":"x"}'}]
    h.zw.close()


def test_prop_keys_are_in_utf16_order_in_both_rollups() -> None:
    # U+E000 is the UTF-16 unit 0xE000; U+10000 is D800 DC00. UTF-16 order puts
    # the astral key first, UTF-8 byte order puts it last.
    bmp, astral = "", "\U00010000"
    h = Harness(props={"report.exported": [bmp, astral]})
    h.zw.track(
        "report.exported",
        {bmp: "b", astral: "a"},
        request=RequestContext(headers={"user-agent": UA}),
    )
    h.zw.run_jobs(T("2026-12-02T00:05:00+00:00"))
    want = f'{{"{astral}":"a","{bmp}":"b"}}'
    hour = h.all("SELECT props FROM zw_rollup_hour WHERE props <> ''")
    assert hour == [{"props": want}]
    both = h.all(
        "SELECT grouping, props FROM zw_rollup_day "
        f"WHERE grouping LIKE '%prop.{bmp}%' AND grouping LIKE '%prop.{astral}%'"
    )
    assert both
    assert {r["props"] for r in both} == {want}
    # The grouping stays in byte order: the astral member comes last.
    assert all(
        r["grouping"].index(f"prop.{bmp}") < r["grouping"].index(f"prop.{astral}")
        for r in both
    )
    h.zw.close()

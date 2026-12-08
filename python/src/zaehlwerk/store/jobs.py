"""What the jobs need from the database (port of
`ts/packages/zaehlwerk/src/store/jobs-storage.ts`).

The SQL is the same for both dialects. Counts go through `_num`, so a driver
that returns `BIGINT` as text still works.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from ..db import Executor, Param
from ..ingest.props import props_json

__all__ = [
    "DayGroup",
    "DayPurge",
    "DayRollupRow",
    "HourRollupRow",
    "JobStorage",
    "canonical_props",
]

HOUR_MS = 3_600_000
DAY_MS = 86_400_000
_DIMS = "kind, name, props, referrer_host, country, device"

#: What day close removes besides the salt: the closed days' raw events,
#: only their visitor hashes, or nothing.
DayPurge = Literal["events", "hashes", "none"]


@dataclass
class HourRollupRow:
    """One hourly rollup row to write: an absolute count, never an increment."""

    app: str
    kind: str
    name: str
    #: Canonical JSON (keys sorted) or `''`.
    props: str
    referrer_host: str
    country: str
    device: str
    events: int


@dataclass(frozen=True)
class DayGroup:
    """One group of a day's raw events: dimensions, visitor hash and count."""

    app: str
    kind: str
    name: str
    props: str
    referrer_host: str
    country: str
    device: str
    visitor: str | None
    events: int


@dataclass
class DayRollupRow:
    """One `rollup_day` row to write: absolute values, never increments."""

    app: str
    grouping: str
    kind: str
    name: str
    props: str
    referrer_host: str
    country: str
    device: str
    events: int
    visitors: int | None


def _num(v: Any) -> int:
    return int(v)


def _utf16_key(s: str) -> bytes:
    return s.encode("utf-16-be", "surrogatepass")


def canonical_props(props: Any) -> str:
    """Canonical JSON of stored props: keys sorted (by UTF-16 code unit, as
    JavaScript sorts them), written as `JSON.stringify` writes the object;
    `''` for none."""
    if props is None or props == "":
        return ""
    parsed = json.loads(props) if isinstance(props, str) else props
    if not isinstance(parsed, dict) or not parsed:
        return ""
    return props_json({k: parsed[k] for k in sorted(parsed, key=_utf16_key)})


def _end_of(day: str) -> int:
    start = datetime.fromisoformat(day).replace(tzinfo=UTC)
    return round(start.timestamp() * 1000) + DAY_MS


def _app_clause(app: str | None) -> str:
    return "" if app is None else " AND app = ?"


def _app_param(app: str | None) -> list[Param]:
    return [] if app is None else [app]


class JobStorage:
    """Jobs over an executor of either dialect."""

    def __init__(self, db: Executor, prefix: str) -> None:
        self._db = db
        p = prefix
        self._p = p
        self._get_meta = f"SELECT value FROM {p}meta WHERE name = ?"
        self._upsert_hour = (
            f"INSERT INTO {p}rollup_hour (bucket, app, {_DIMS}, events) VALUES "
            "(?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, bucket, kind, name, "
            "props, referrer_host, country, device) DO UPDATE SET "
            "events = excluded.events"
        )
        self._bump = (
            f"INSERT INTO {p}meta (name, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT (name) DO UPDATE SET value = CAST(CAST("
            f"{p}meta.value AS BIGINT) + CAST(excluded.value AS BIGINT) AS TEXT), "
            "updated_at = excluded.updated_at"
        )
        self._advance = (
            f"INSERT INTO {p}meta (name, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT (name) DO UPDATE SET value = CASE WHEN "
            f"CAST({p}meta.value AS BIGINT) < CAST(excluded.value AS BIGINT) "
            f"THEN excluded.value ELSE {p}meta.value END, "
            "updated_at = excluded.updated_at"
        )
        self._day_groups = (
            "SELECT app, kind, name, props, COALESCE(referrer_host, '') AS "
            "referrer_host, COALESCE(country, '') AS country, device, visitor, "
            f"COUNT(*) AS events FROM {p}events WHERE ts >= ? AND ts < ? "
            "GROUP BY app, kind, name, props, referrer_host, country, device, "
            "visitor"
        )
        self._upsert_day = (
            f"INSERT INTO {p}rollup_day (day, app, grouping, {_DIMS}, events, "
            "visitors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT "
            "(app, day, grouping, kind, name, props, referrer_host, country, "
            "device) DO UPDATE SET events = excluded.events, "
            "visitors = excluded.visitors"
        )
        self._ensure_marker = (
            f"INSERT INTO {p}meta (name, value, updated_at) VALUES (?, '', ?) "
            "ON CONFLICT (name) DO NOTHING"
        )
        # Takes the row lock: a concurrent claim of the same day waits, then
        # sees the new value and changes nothing.
        self._claim_day = (
            f"UPDATE {p}meta SET value = ?, updated_at = ? "
            "WHERE name = ? AND (value IS NULL OR value < ?)"
        )
        self._advance_day = (
            f"INSERT INTO {p}meta (name, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT (name) DO UPDATE SET value = CASE WHEN "
            f"{p}meta.value IS NULL OR {p}meta.value < excluded.value "
            f"THEN excluded.value ELSE {p}meta.value END, "
            "updated_at = excluded.updated_at"
        )
        self._delete_salts = f"DELETE FROM {p}salt WHERE day <= ?"
        # Only a free (NULL) or expired lease is taken over.
        self._acquire = (
            f"INSERT INTO {p}meta (name, value, expires_at, updated_at) "
            "VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET "
            "value = excluded.value, expires_at = excluded.expires_at, "
            f"updated_at = excluded.updated_at WHERE {p}meta.expires_at IS NULL "
            f"OR {p}meta.expires_at <= ?"
        )
        self._release = (
            f"UPDATE {p}meta SET expires_at = NULL, updated_at = ? "
            "WHERE name = ? AND value = ?"
        )
        self._null_hashes = (
            f"UPDATE {p}events SET visitor = NULL WHERE ts < ? AND visitor IS NOT NULL"
        )

    def _delete_events(self, app: str | None = None) -> str:
        return f"DELETE FROM {self._p}events WHERE ts < ?{_app_clause(app)}"

    def _purge_sql(self, purge: DayPurge) -> str | None:
        if purge == "events":
            return self._delete_events()
        if purge == "hashes":
            return self._null_hashes
        return None

    def get_meta(self, name: str) -> str | None:
        row = self._db.get(self._get_meta, [name])
        return None if row is None or row["value"] is None else str(row["value"])

    def first_event_at_or_after(
        self, from_ms: int, app: str | None = None
    ) -> int | None:
        """The smallest raw event `ts >= from_ms` (optionally of one app)."""
        sql = (
            f"SELECT MIN(ts) AS ts FROM {self._p}events WHERE ts >= ?{_app_clause(app)}"
        )
        row = self._db.get(sql, [from_ms, *_app_param(app)])
        return None if row is None or row["ts"] is None else _num(row["ts"])

    def rollup_hour(
        self, bucket: int, watermark: str, now: int, app: str | None = None
    ) -> int:
        """In one transaction: aggregates the raw events of
        `[bucket, bucket + 1h)`, upserts them into `rollup_hour` as absolute
        counts, then moves the watermark forward to `bucket` (never
        backwards). Returns the number of rollup rows written."""
        db = self._db
        sql = (
            "SELECT app, kind, name, props, COALESCE(referrer_host, '') AS "
            "referrer_host, COALESCE(country, '') AS country, device, "
            f"COUNT(*) AS events FROM {self._p}events WHERE ts >= ? AND ts < ?"
            f"{_app_clause(app)} GROUP BY app, kind, name, props, "
            "referrer_host, country, device"
        )
        with db.tx():
            groups = db.all(sql, [bucket, bucket + HOUR_MS, *_app_param(app)])
            rows = _merge_groups(groups)
            for r in rows:
                db.run(
                    self._upsert_hour,
                    [
                        bucket,
                        r.app,
                        r.kind,
                        r.name,
                        r.props,
                        r.referrer_host,
                        r.country,
                        r.device,
                        r.events,
                    ],
                )
            db.run(self._advance, [watermark, str(bucket), now])
            return len(rows)

    def bump_meta(self, name: str, by: int, now: int) -> None:
        """Adds `by` to a numeric meta value, creating it."""
        self._db.run(self._bump, [name, str(by), now])

    def advance_meta(self, name: str, value: int, now: int) -> None:
        """Moves a numeric meta value forward only (`max`)."""
        self._db.run(self._advance, [name, str(value), now])

    def delete_rollup_hour_before(self, ms: int, app: str | None = None) -> int:
        sql = f"DELETE FROM {self._p}rollup_hour WHERE bucket < ?{_app_clause(app)}"
        return self._db.run(sql, [ms, *_app_param(app)])

    def delete_rollup_day_before(self, day: str, app: str | None = None) -> int:
        sql = f"DELETE FROM {self._p}rollup_day WHERE day < ?{_app_clause(app)}"
        return self._db.run(sql, [day, *_app_param(app)])

    def delete_events_before(self, ms: int, app: str | None = None) -> int:
        return self._db.run(self._delete_events(app), [ms, *_app_param(app)])

    def close_day(
        self,
        day: str,
        marker: str,
        build: Callable[[list[DayGroup]], list[DayRollupRow]],
        purge: DayPurge,
        now: int,
    ) -> int | None:
        """In one transaction: claims `day` by moving the meta value
        `marker` forward to it, reads the day's raw events grouped by
        dimensions and visitor, upserts the rows `build` makes from them,
        deletes the salts of `day` and earlier and purges as `purge` says up
        to the end of `day`. Returns the number of rows written, or None when
        `marker` is already at or after `day` (nothing is done)."""
        db = self._db
        with db.tx():
            db.run(self._ensure_marker, [marker, now])
            if db.run(self._claim_day, [day, now, marker, day]) == 0:
                return None
            end = _end_of(day)
            groups = db.all(self._day_groups, [end - DAY_MS, end])
            rows = build([_day_group(g) for g in groups])
            for r in rows:
                db.run(
                    self._upsert_day,
                    [
                        day,
                        r.app,
                        r.grouping,
                        r.kind,
                        r.name,
                        r.props,
                        r.referrer_host,
                        r.country,
                        r.device,
                        r.events,
                        r.visitors,
                    ],
                )
            db.run(self._delete_salts, [day])
            sql = self._purge_sql(purge)
            if sql is not None:
                db.run(sql, [end])
            return len(rows)

    def advance_day(self, name: str, day: str, now: int) -> None:
        """Moves a `YYYY-MM-DD` meta value forward only."""
        self._db.run(self._advance_day, [name, day, now])

    def purge_through(self, day: str, purge: DayPurge) -> tuple[int, int]:
        """Deletes the salts of `day` and earlier and purges as `purge` says
        up to the end of `day`: late arrivals for days already closed.
        Returns (salts, events) deleted."""
        salts = self._db.run(self._delete_salts, [day])
        sql = self._purge_sql(purge)
        events = 0 if sql is None else self._db.run(sql, [_end_of(day)])
        return salts, events

    def acquire_lease(self, name: str, owner: str, now: int, expires_at: int) -> bool:
        """Takes the lease `name` for `owner` until `expires_at` when it is
        free, released or expired at `now`; one statement, so one of several
        concurrent callers wins."""
        return self._db.run(self._acquire, [name, owner, expires_at, now, now]) == 1

    def release_lease(self, name: str, owner: str, now: int) -> None:
        """Releases the lease `name` if `owner` still holds it."""
        self._db.run(self._release, [now, name, owner])


def _merge_groups(rows: list[dict[str, Any]]) -> list[HourRollupRow]:
    """Merges aggregated raw groups by canonical key, sorted for a stable
    lock order."""
    merged: dict[tuple[str, ...], HourRollupRow] = {}
    for r in rows:
        row = HourRollupRow(
            app=str(r["app"]),
            kind=str(r["kind"]),
            name=str(r["name"]),
            props=canonical_props(r["props"]),
            referrer_host=str(r["referrer_host"]),
            country=str(r["country"]),
            device=str(r["device"]),
            events=_num(r["events"]),
        )
        key = (
            row.app,
            row.kind,
            row.name,
            row.props,
            row.referrer_host,
            row.country,
            row.device,
        )
        have = merged.get(key)
        if have is None:
            merged[key] = row
        else:
            have.events += row.events
    return [merged[k] for k in sorted(merged, key=lambda k: [_utf16_key(s) for s in k])]


def _day_group(r: dict[str, Any]) -> DayGroup:
    return DayGroup(
        app=str(r["app"]),
        kind=str(r["kind"]),
        name=str(r["name"]),
        props=canonical_props(r["props"]),
        referrer_host=str(r["referrer_host"]),
        country=str(r["country"]),
        device=str(r["device"]),
        visitor=r["visitor"] if isinstance(r["visitor"], str) else None,
        events=_num(r["events"]),
    )

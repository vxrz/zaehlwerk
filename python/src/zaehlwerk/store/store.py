"""The store: migrations, day salts and raw events (spec "Storage").

The SQL is the same for both dialects; the dialect picks the schema (the
migrations). The jobs' statements are in `jobs.py`.
"""

from __future__ import annotations

import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .._resources import asset, asset_names
from ..db import Dialect, Executor, Migration, migrate, validate_prefix
from ..ingest.props import props_json
from ..ingest.types import EventRow
from .jobs import JobStorage

__all__ = [
    "META_DAY_CLOSE_LAST",
    "AccessEntryRow",
    "AccessRow",
    "Store",
    "StoreSalts",
    "load_migrations",
]

#: `<prefix>meta` key day close writes: the last closed day as `YYYY-MM-DD`.
META_DAY_CLOSE_LAST = "job/day_close/last"


def load_migrations(dialect: Dialect) -> list[Migration]:
    """Reads `schema/<dialect>/*.sql` from the generated files."""
    directory = f"schema/{dialect}"
    return [
        Migration(
            name=file[: -len(".sql")],
            sql=asset(f"{directory}/{file}").read_text(encoding="utf-8"),
        )
        for file in asset_names(directory)
        if file.endswith(".sql")
    ]


_DIMS = "kind, name, props, referrer_host, country, device"


@dataclass(frozen=True)
class AccessRow:
    """One access-log entry: the question's shape as JSON text."""

    at: int
    app: str
    actor: str
    action: str
    question: str
    outcome: str


def _dims(r: dict[str, Any]) -> dict[str, Any]:
    return {
        "kind": str(r["kind"]),
        "name": str(r["name"]),
        "props": str(r["props"]),
        "referrer_host": str(r["referrer_host"]),
        "country": str(r["country"]),
        "device": str(r["device"]),
    }


def _now_ms() -> int:
    return time.time_ns() // 1_000_000


@dataclass(frozen=True)
class AccessEntryRow:
    """An access-log row as read back."""

    id: int
    at: int
    app: str
    actor: str
    action: str
    question: str | None
    outcome: str | None


@dataclass(frozen=True)
class _Sql:
    select_salt: str
    ensure_marker: str
    lock_marker: str
    insert_salt: str
    insert_event: str
    read_day: str
    read_hour: str
    insert_access: str

    @staticmethod
    def of(prefix: str) -> _Sql:
        return _Sql(
            select_salt=f"SELECT salt FROM {prefix}salt WHERE day = ?",
            # A new salt takes the lock on the day-close marker that day close
            # holds until it commits, then inserts only for a day that is not
            # closed: a salt day close deleted cannot come back, also from
            # another process. The marker row is created as day close creates it.
            ensure_marker=(
                f"INSERT INTO {prefix}meta (name, value, updated_at) "
                "VALUES (?, '', ?) ON CONFLICT (name) DO NOTHING"
            ),
            lock_marker=f"UPDATE {prefix}meta SET value = value WHERE name = ?",
            insert_salt=(
                f"INSERT INTO {prefix}salt (day, salt, created_at) SELECT ?, ?, ? "
                f"WHERE NOT EXISTS (SELECT 1 FROM {prefix}meta "
                "WHERE name = ? AND value >= ?) "
                "ON CONFLICT (day) DO NOTHING"
            ),
            insert_event=(
                f"INSERT INTO {prefix}events "
                "(ts, app, kind, name, props, visitor, referrer_host, country, device) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
            ),
            read_day=(
                f"SELECT day, {_DIMS}, events, visitors FROM {prefix}rollup_day "
                "WHERE app = ? AND grouping = ? AND day >= ? AND day <= ?"
            ),
            read_hour=(
                f"SELECT bucket, {_DIMS}, events FROM {prefix}rollup_hour "
                "WHERE app = ? AND bucket >= ? AND bucket < ?"
            ),
            insert_access=(
                f"INSERT INTO {prefix}access_log "
                "(at, app, actor, action, question, outcome) VALUES (?, ?, ?, ?, ?, ?)"
            ),
        )


class StoreSalts:
    """Day salts shared by every process using the same database."""

    def __init__(self, db: Executor, sql: _Sql, clock: Callable[[], int]) -> None:
        self._db = db
        self._sql = sql
        self._clock = clock

    def salt_for(self, day: str) -> bytes | None:
        """The salt of `day`, created on first use; None when the day is
        closed (its salt is gone for good)."""
        db, q = self._db, self._sql
        row = db.get(q.select_salt, [day])
        if row is None:
            with db.tx():
                db.run(q.ensure_marker, [META_DAY_CLOSE_LAST, self._clock()])
                db.run(q.lock_marker, [META_DAY_CLOSE_LAST])
                db.run(
                    q.insert_salt,
                    [
                        day,
                        secrets.token_bytes(32),
                        self._clock(),
                        META_DAY_CLOSE_LAST,
                        day,
                    ],
                )
            row = db.get(q.select_salt, [day])
        return None if row is None else bytes(row["salt"])


class Store:
    """Store over an executor speaking `dialect`."""

    def __init__(
        self,
        db: Executor,
        *,
        prefix: str = "zw_",
        clock: Callable[[], int] | None = None,
    ) -> None:
        self._db = db
        self.prefix = validate_prefix(prefix)
        self._sql = _Sql.of(self.prefix)
        self._migrations = load_migrations(db.dialect)
        self.salts = StoreSalts(db, self._sql, clock or _now_ms)
        #: What the jobs need: rollups, day close, retention and leases.
        self.jobs = JobStorage(db, self.prefix)

    def migrate(self) -> list[str]:
        """Applies pending migrations; returns the names applied."""
        return migrate(self._db, self.prefix, self._migrations)

    def insert_event(self, row: EventRow) -> None:
        self._db.run(
            self._sql.insert_event,
            [
                row.ts,
                row.app,
                row.kind,
                row.name,
                None if row.props is None else props_json(row.props),
                row.visitor,
                row.referrer_host,
                row.country,
                row.device,
            ],
        )

    def read_rollup_day(
        self, app: str, from_day: str, to_day: str, grouping: str
    ) -> list[dict[str, Any]]:
        """Daily rollup rows of one grouping, days inclusive: `day`, the
        dimension columns (`''` for none), `events` and `visitors` (None
        where the profile counts no visitors)."""
        rows = self._db.all(self._sql.read_day, [app, grouping, from_day, to_day])
        return [
            {
                "day": str(r["day"]),
                **_dims(r),
                "events": int(r["events"]),
                "visitors": None if r["visitors"] is None else int(r["visitors"]),
            }
            for r in rows
        ]

    def read_rollup_hour(
        self, app: str, from_ms: int, to_ms: int
    ) -> list[dict[str, Any]]:
        """Hourly rollup rows with `from_ms <= bucket < to_ms`."""
        rows = self._db.all(self._sql.read_hour, [app, from_ms, to_ms])
        return [
            {"bucket": int(r["bucket"]), **_dims(r), "events": int(r["events"])}
            for r in rows
        ]

    def insert_access(self, row: AccessRow) -> None:
        self._db.run(
            self._sql.insert_access,
            [row.at, row.app, row.actor, row.action, row.question, row.outcome],
        )

    def read_access(
        self,
        app: str,
        limit: int,
        before: int | None = None,
        actor: str | None = None,
        outcome: str | None = None,
    ) -> list[AccessEntryRow]:
        """Access-log rows of `app`, newest first: `id < before`, optionally
        of one actor and one outcome."""
        where = ["app = ?"]
        params: list[Any] = [app]
        if before is not None:
            where.append("id < ?")
            params.append(before)
        if actor is not None:
            where.append("actor = ?")
            params.append(actor)
        if outcome is not None:
            where.append("outcome = ?")
            params.append(outcome)
        params.append(limit)
        rows = self._db.all(
            "SELECT id, at, app, actor, action, question, outcome FROM "
            f"{self.prefix}access_log WHERE {' AND '.join(where)} "
            "ORDER BY id DESC LIMIT ?",
            params,
        )
        return [
            AccessEntryRow(
                id=int(r["id"]),
                at=int(r["at"]),
                app=str(r["app"]),
                actor=str(r["actor"]),
                action=str(r["action"]),
                question=None if r["question"] is None else str(r["question"]),
                outcome=None if r["outcome"] is None else str(r["outcome"]),
            )
            for r in rows
        ]

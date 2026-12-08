"""The store: migrations, day salts and raw events (spec "Storage").

The SQL is the same for both dialects; the dialect picks the schema (the
migrations). The jobs' statements are in `jobs.py`; reads of rollups and the
access log arrive with the query layer.
"""

from __future__ import annotations

import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass

from .._resources import asset, asset_names
from ..db import Dialect, Executor, Migration, migrate, validate_prefix
from ..ingest.props import props_json
from ..ingest.types import EventRow
from .jobs import JobStorage

__all__ = [
    "META_DAY_CLOSE_LAST",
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


def _now_ms() -> int:
    return time.time_ns() // 1_000_000


@dataclass(frozen=True)
class _Sql:
    select_salt: str
    ensure_marker: str
    lock_marker: str
    insert_salt: str
    insert_event: str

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

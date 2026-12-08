"""The SQLite executor, over the standard library's `sqlite3`."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager, suppress

from .types import Dialect, Param, Row

__all__ = ["SqliteExecutor"]


class SqliteExecutor:
    """Executor over a `sqlite3.Connection`.

    A statement outside `tx()` runs in a transaction of its own. If the host
    has a transaction open on the connection (or opened the connection with
    `autocommit=False`), the executor joins it with savepoints and leaves
    the commit to the host. One lock serialises the connection's users.
    """

    dialect: Dialect = "sqlite"

    def __init__(self, connection: sqlite3.Connection) -> None:
        self._conn = connection
        self._lock = threading.RLock()
        self._depth = 0

    def _execute(self, sql: str, params: Sequence[Param]) -> sqlite3.Cursor:
        return self._conn.execute(sql, tuple(params))

    def run(self, sql: str, params: Sequence[Param] = ()) -> int:
        with self.tx():
            return max(self._execute(sql, params).rowcount, 0)

    def get(self, sql: str, params: Sequence[Param] = ()) -> Row | None:
        rows = self.all(sql, params)
        return rows[0] if rows else None

    def all(self, sql: str, params: Sequence[Param] = ()) -> list[Row]:
        with self.tx():
            cur = self._execute(sql, params)
            names = [d[0] for d in cur.description or ()]
            return [dict(zip(names, r, strict=True)) for r in cur.fetchall()]

    @contextmanager
    def tx(self) -> Iterator[None]:
        with self._lock:
            conn = self._conn
            savepoint = f"zw_sp_{self._depth}"
            outer = self._depth == 0 and not conn.in_transaction
            conn.execute("BEGIN" if outer else f"SAVEPOINT {savepoint}")
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                try:
                    if outer:
                        conn.execute("ROLLBACK")
                    else:
                        conn.execute(f"ROLLBACK TO {savepoint}")
                        conn.execute(f"RELEASE {savepoint}")
                except sqlite3.Error:
                    pass  # the original failure is the one to report
                raise
            self._depth -= 1
            try:
                conn.execute("COMMIT" if outer else f"RELEASE {savepoint}")
            except sqlite3.Error:
                if outer:
                    with suppress(sqlite3.Error):
                        conn.execute("ROLLBACK")
                raise

"""The PostgreSQL executor, over a psycopg 3 connection.

psycopg is the optional extra `zaehlwerk[postgres]`. This module imports
nothing from it: the connection is the host's, and it is used through its
public methods only, so importing `zaehlwerk` never needs psycopg.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from typing import Any

from .types import Dialect, Param, Row

__all__ = ["PostgresExecutor", "rewrite_placeholders"]


def rewrite_placeholders(sql: str) -> str:
    """Rewrites `?` placeholders to psycopg's `%s`, and a literal `%` to
    `%%`. Text inside single-quoted strings, double-quoted identifiers and
    `--` or `/* */` comments is left alone (a `%` there is doubled too).

    Limits: no `$$` dollar quoting and no `E'...'` backslash escapes are
    understood, and the jsonb operators `?`, `?|` and `?&` are taken as
    placeholders. Avoid them in statements passed to the executor.
    """
    out: list[str] = []
    i = 0
    n = len(sql)
    while i < n:
        c = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        end = -1
        if c in ("'", '"'):
            end = i + 1
            # a doubled quote is an escaped quote, so it simply re-opens
            while end < n and sql[end] != c:
                end += 1
            end += 1
        elif c == "-" and nxt == "-":
            end = sql.find("\n", i)
            end = n if end == -1 else end
        elif c == "/" and nxt == "*":
            end = sql.find("*/", i + 2)
            end = n if end == -1 else end + 2
        if end != -1:
            out.append(sql[i:end].replace("%", "%%"))
            i = end
        elif c == "?":
            out.append("%s")
            i += 1
        elif c == "%":
            out.append("%%")
            i += 1
        else:
            out.append(c)
            i += 1
    return "".join(out)


class PostgresExecutor:
    """Executor over a psycopg 3 `Connection`.

    Every call runs in `connection.transaction()`: outside `tx()` that is a
    transaction of its own, and if the host already has one open on the
    connection it becomes a savepoint inside it. One lock serialises the
    connection's users. Use one connection per thread or pool slot.
    """

    dialect: Dialect = "postgres"

    def __init__(self, connection: Any) -> None:
        self._conn = connection
        self._lock = threading.RLock()

    def _execute(self, sql: str, params: Sequence[Param]) -> Any:
        return self._conn.execute(rewrite_placeholders(sql), tuple(params))

    def run(self, sql: str, params: Sequence[Param] = ()) -> int:
        with self.tx():
            return max(int(self._execute(sql, params).rowcount), 0)

    def get(self, sql: str, params: Sequence[Param] = ()) -> Row | None:
        rows = self.all(sql, params)
        return rows[0] if rows else None

    def all(self, sql: str, params: Sequence[Param] = ()) -> list[Row]:
        with self.tx():
            cur = self._execute(sql, params)
            names = [d.name for d in cur.description or ()]
            return [dict(zip(names, r, strict=True)) for r in cur.fetchall()]

    @contextmanager
    def tx(self) -> Iterator[None]:
        with self._lock, self._conn.transaction():
            yield

"""The executor interface (decision 0010).

A small synchronous interface over DB-API 2. Statements use `?`
placeholders; an executor rewrites them for its driver. The SDK ships two
executors, `SqliteExecutor` and `PostgresExecutor`; a host may pass its own.
"""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import AbstractContextManager
from typing import Any, Literal, Protocol, runtime_checkable

__all__ = ["Dialect", "Executor", "Param", "Row"]

Dialect = Literal["sqlite", "postgres"]

#: A positional statement parameter.
Param = str | int | float | bytes | None

#: One result row, by column name.
Row = dict[str, Any]


@runtime_checkable
class Executor(Protocol):
    """What the store needs from a database.

    `tx()` is a context manager: the block commits when it ends and rolls
    back when it raises; a nested `tx()` is a savepoint. Every other method
    outside `tx()` commits by itself.
    """

    #: The schema this executor's database speaks.
    dialect: Dialect

    def run(self, sql: str, params: Sequence[Param] = ()) -> int:
        """Runs one statement; returns the rows changed."""
        ...

    def get(self, sql: str, params: Sequence[Param] = ()) -> Row | None:
        """The first row, or None."""
        ...

    def all(self, sql: str, params: Sequence[Param] = ()) -> list[Row]: ...

    def tx(self) -> AbstractContextManager[None]: ...

"""Database access: the executor interface and its two executors."""

from __future__ import annotations

import sqlite3
from typing import Any

from .migrate import Migration, migrate, split_statements
from .postgres import PostgresExecutor, rewrite_placeholders
from .prefix import StoreError, validate_prefix
from .sqlite import SqliteExecutor
from .types import Dialect, Executor, Param, Row

__all__ = [
    "Dialect",
    "Executor",
    "Migration",
    "Param",
    "PostgresExecutor",
    "Row",
    "SqliteExecutor",
    "StoreError",
    "migrate",
    "rewrite_placeholders",
    "split_statements",
    "to_executor",
    "validate_prefix",
]


def _describe(v: object) -> str:
    return "None" if v is None else type(v).__name__


def to_executor(database: object) -> Executor:
    """Turns the host's database handle into an executor.

    Recognised: a `sqlite3.Connection`, a psycopg 3 `Connection`, and a
    custom executor (an object with `dialect`, `run`, `get`, `all` and
    `tx`). Detection is structural; psycopg is never imported.
    """
    if isinstance(database, sqlite3.Connection):
        return SqliteExecutor(database)
    cls: Any = type(database)
    if cls.__module__.split(".")[0] == "psycopg" and all(
        callable(getattr(database, m, None)) for m in ("execute", "transaction")
    ):
        return PostgresExecutor(database)
    if isinstance(database, Executor) and database.dialect in ("sqlite", "postgres"):
        return database
    raise TypeError(
        f"unsupported database (got {_describe(database)}). Pass a sqlite3 "
        "Connection, a psycopg 3 Connection, or a custom executor with "
        "dialect, run, get, all and tx."
    )

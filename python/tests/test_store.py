"""Executors, migrator and store, on SQLite and (with ZW_TEST_PG_URL) PostgreSQL."""

from __future__ import annotations

import os
import secrets
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest

from zaehlwerk import StoreError
from zaehlwerk.db import (
    Executor,
    PostgresExecutor,
    SqliteExecutor,
    migrate,
    rewrite_placeholders,
    split_statements,
    to_executor,
)
from zaehlwerk.ingest import EventRow
from zaehlwerk.store import META_DAY_CLOSE_LAST, Store

PG_URL = os.environ.get("ZW_TEST_PG_URL")


@contextmanager
def _sqlite() -> Iterator[Executor]:
    conn = sqlite3.connect(":memory:")
    yield SqliteExecutor(conn)
    conn.close()


@contextmanager
def _postgres() -> Iterator[Executor]:
    import psycopg

    assert PG_URL is not None
    schema = f"zwt_{secrets.token_hex(6)}"
    with psycopg.connect(PG_URL, autocommit=True) as control:
        control.execute(f"CREATE SCHEMA {schema}")
        conn = psycopg.connect(PG_URL, options=f"-c search_path={schema}")
        try:
            yield PostgresExecutor(conn)
        finally:
            conn.close()
            control.execute(f"DROP SCHEMA {schema} CASCADE")


@pytest.fixture(
    params=[
        "sqlite",
        pytest.param(
            "postgres",
            marks=pytest.mark.skipif(PG_URL is None, reason="ZW_TEST_PG_URL not set"),
        ),
    ]
)
def db(request: pytest.FixtureRequest) -> Iterator[Executor]:
    with (_sqlite if request.param == "sqlite" else _postgres)() as ex:
        yield ex


def _row(**kw: Any) -> EventRow:
    base: dict[str, Any] = {
        "ts": 1_796_115_600_000,
        "app": "steward",
        "kind": "view",
        "name": "/p",
        "props": None,
        "visitor": None,
        "referrer_host": None,
        "country": None,
        "device": "desktop",
    }
    return EventRow(**{**base, **kw})


def test_rewrite_placeholders_leaves_quotes_and_comments_alone() -> None:
    sql = "SELECT '?' AS a, \"?\" -- ?\n, ? /* ? */ , 100 % 7, ?"
    assert rewrite_placeholders(sql) == (
        "SELECT '?' AS a, \"?\" -- ?\n, %s /* ? */ , 100 %% 7, %s"
    )


def test_split_statements_drops_comment_only_chunks() -> None:
    sql = "-- head\nCREATE TABLE a (x);\n\n-- only a comment;\nSELECT 1;"
    assert split_statements(sql) == ["-- head\nCREATE TABLE a (x)", "SELECT 1"]


def test_to_executor_recognises_what_it_can_use() -> None:
    conn = sqlite3.connect(":memory:")
    assert isinstance(to_executor(conn), SqliteExecutor)
    custom = SqliteExecutor(conn)
    assert to_executor(custom) is custom
    with pytest.raises(TypeError, match="unsupported database"):
        to_executor(object())


def test_tx_commits_rolls_back_and_nests(db: Executor) -> None:
    db.run("CREATE TABLE t (n INTEGER)")
    with db.tx():
        db.run("INSERT INTO t VALUES (?)", [1])
        with pytest.raises(ValueError), db.tx():
            db.run("INSERT INTO t VALUES (?)", [2])
            raise ValueError("inner")
        db.run("INSERT INTO t VALUES (?)", [3])
    with pytest.raises(ValueError), db.tx():
        db.run("INSERT INTO t VALUES (?)", [4])
        raise ValueError("outer")
    assert [r["n"] for r in db.all("SELECT n FROM t ORDER BY n")] == [1, 3]
    assert db.get("SELECT n FROM t WHERE n = ?", [9]) is None
    assert db.run("DELETE FROM t WHERE n = ?", [1]) == 1


def test_sqlite_executor_joins_a_transaction_of_the_host() -> None:
    conn = sqlite3.connect(":memory:")
    db = SqliteExecutor(conn)
    db.run("CREATE TABLE t (n INTEGER)")
    conn.execute("BEGIN")
    db.run("INSERT INTO t VALUES (1)")
    assert conn.in_transaction  # the host still owns the commit
    conn.rollback()
    assert db.all("SELECT n FROM t") == []


def test_migrate_applies_once_and_honours_the_prefix(db: Executor) -> None:
    store = Store(db, prefix="app_")
    first = store.migrate()
    assert first == ["0001_zw_init", "0002_zw_access_log_outcome"]
    assert store.migrate() == []
    names = {r["name"] for r in db.all("SELECT name FROM app_meta")}
    assert {"migration/0001_zw_init", "migration/0002_zw_access_log_outcome"} <= names
    for table in ("events", "salt", "rollup_hour", "rollup_day", "access_log", "meta"):
        db.all(f"SELECT * FROM app_{table}")  # exists


def test_a_bad_prefix_is_refused_before_any_sql(db: Executor) -> None:
    for bad in ("", "Zw_", "a-b", "x" * 17, "zw;drop"):
        with pytest.raises(StoreError) as info:
            Store(db, prefix=bad)
        assert info.value.code == "invalid_prefix"
    with pytest.raises(StoreError):
        migrate(db, "bad prefix", [])


def test_a_failed_migration_rolls_back(db: Executor) -> None:
    from zaehlwerk.db import Migration

    bad = Migration(
        "0001_bad", "CREATE TABLE {{prefix}}a (x INTEGER);\nSELECT * FROM nope;"
    )
    with pytest.raises(Exception):  # noqa: B017 - the driver's own error
        migrate(db, "zw_", [bad])
    with pytest.raises(Exception):  # noqa: B017
        db.all("SELECT * FROM zw_a")


def test_events_are_stored_with_props_as_text(db: Executor) -> None:
    store = Store(db)
    store.migrate()
    store.insert_event(_row(props={"format": "pdf", "n": 1.5}, visitor="ab" * 16))
    store.insert_event(_row(name="/q"))
    rows = db.all("SELECT * FROM zw_events ORDER BY id")
    assert rows[0]["props"] == '{"format":"pdf","n":1.5}'
    assert rows[0]["visitor"] == "ab" * 16
    assert rows[0]["ts"] == 1_796_115_600_000
    assert rows[1]["props"] is None


def test_a_day_has_one_salt_and_a_closed_day_none(db: Executor) -> None:
    store = Store(db, clock=lambda: 1_796_115_600_000)
    store.migrate()
    salt = store.salts.salt_for("2026-12-01")
    assert salt is not None
    assert len(salt) == 32
    assert store.salts.salt_for("2026-12-01") == salt
    assert store.salts.salt_for("2026-12-02") != salt
    # Day close writes its marker; a day up to it never gets a salt again.
    db.run(
        "UPDATE zw_meta SET value = ? WHERE name = ?",
        ["2026-12-02", META_DAY_CLOSE_LAST],
    )
    db.run("DELETE FROM zw_salt")
    assert store.salts.salt_for("2026-12-01") is None
    assert store.salts.salt_for("2026-12-02") is None
    assert store.salts.salt_for("2026-12-03") is not None
    assert db.all("SELECT day FROM zw_salt") == [{"day": "2026-12-03"}]

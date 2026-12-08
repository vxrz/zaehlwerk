"""The migrator: applies `spec/schema/<dialect>/*.sql` once each, in order."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from .prefix import StoreError, validate_prefix
from .types import Executor

__all__ = ["Migration", "migrate", "split_statements"]

_NAME = re.compile(r"[A-Za-z0-9_.\-]+")
_SPLIT = re.compile(r";[ \t]*(?:\r?\n|\Z)")
_COMMENT_LINE = re.compile(r"^\s*--.*$", re.MULTILINE)


@dataclass(frozen=True)
class Migration:
    #: File name without `.sql`, for example `0001_zw_init`.
    name: str
    #: SQL with `{{prefix}}` placeholders.
    sql: str


def split_statements(sql: str) -> list[str]:
    """Splits on a `;` at the end of a line and drops comment-only chunks."""
    chunks = (s.strip() for s in _SPLIT.split(sql))
    return [s for s in chunks if _COMMENT_LINE.sub("", s).strip() != ""]


def _is_missing_table(err: Exception) -> bool:
    """SQLite "no such table" or PostgreSQL SQLSTATE 42P01 (undefined_table)."""
    return getattr(err, "sqlstate", None) == "42P01" or "no such table" in str(err)


def migrate(db: Executor, prefix: str, migrations: Sequence[Migration]) -> list[str]:
    """Applies the migrations whose `migration/<name>` row is missing from
    `<prefix>meta`, in name order, each in one transaction. Returns the
    names applied. Each migration records itself (see spec/schema/README.md).
    """
    validate_prefix(prefix)
    ordered = sorted(migrations, key=lambda m: m.name)
    for m in ordered:
        if not _NAME.fullmatch(m.name):
            raise StoreError("invalid_migration", f"bad migration name {m.name}")
    applied: list[str] = []
    for m in ordered:
        try:
            rows = db.all(f"SELECT name FROM {prefix}meta")
            done = {r["name"] for r in rows}
        except Exception as err:
            if not _is_missing_table(err):
                raise
            done = set()  # meta does not exist yet
        if f"migration/{m.name}" in done:
            continue
        with db.tx():
            for stmt in split_statements(m.sql.replace("{{prefix}}", prefix)):
                db.run(stmt)
        applied.append(m.name)
    return applied

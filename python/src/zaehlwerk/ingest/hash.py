"""The daily visitor hash (spec "Event model", "Visitor hash")."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Sequence
from dataclasses import dataclass

from ..errors import ZaehlwerkError
from .time import utc_day
from .types import SaltSource

__all__ = ["DayClosedError", "Identity", "visitor_hash"]

_LONE_SURROGATE = re.compile("[\ud800-\udfff]")


class DayClosedError(ZaehlwerkError):
    """The event's day is closed: its salt is gone, so it is not recorded."""

    code = "day_closed"

    def __init__(self, day: str) -> None:
        super().__init__(f"ingest: day {day} is closed")
        self.day = day


@dataclass(frozen=True)
class Identity:
    user_id: str | None = None
    ip: str | None = None
    user_agent: str | None = None


def _utf8(text: str) -> bytes:
    # A lone surrogate becomes U+FFFD, as it does in JavaScript's UTF-8.
    return _LONE_SURROGATE.sub("�", text).encode("utf-8")


def _identity_bytes(order: Sequence[str], identity: Identity) -> bytes | None:
    for source in order:
        if source == "user_id" and identity.user_id is not None:
            return _utf8(f"u:{identity.user_id}")
        if source == "ip_ua" and identity.ip is not None:
            return _utf8(f"a:{identity.ip}\x00{identity.user_agent or ''}")
    return None


def visitor_hash(
    order: Sequence[str],
    identity: Identity,
    app: str,
    at: int,
    salts: SaltSource,
) -> str | None:
    """Daily visitor hash, byte layout per spec "Visitor hash":
    `sha256(salt || app || 0x00 || identity)[0..16]` as 32 lowercase hex
    characters, the identity being `u:<user id>` or `a:<ip>` || 0x00 ||
    `<user agent>`. Returns None when no allowed identity source is
    available, and raises `DayClosedError` when the day is closed.
    """
    data = _identity_bytes(order, identity)
    if data is None:
        return None
    day = utc_day(at)
    salt = salts.salt_for(day)
    if salt is None:
        raise DayClosedError(day)
    if not isinstance(salt, bytes | bytearray | memoryview) or len(salt) != 32:
        raise TypeError("ingest: salt must be exactly 32 bytes")
    h = hashlib.sha256()
    h.update(salt)
    h.update(_utf8(app))
    h.update(b"\x00")
    h.update(data)
    return h.digest()[:16].hex()

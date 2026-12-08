"""Process-local day salts."""

from __future__ import annotations

import secrets
import threading

__all__ = ["MemorySaltSource", "memory_salt_source"]


class MemorySaltSource:
    """A random 32-byte salt per UTC day, kept in memory."""

    def __init__(self) -> None:
        self._salts: dict[str, bytes] = {}
        self._lock = threading.Lock()

    def salt_for(self, day: str) -> bytes | None:
        with self._lock:
            salt = self._salts.get(day)
            if salt is None:
                salt = secrets.token_bytes(32)
                self._salts[day] = salt
            return salt


def memory_salt_source() -> MemorySaltSource:
    return MemorySaltSource()

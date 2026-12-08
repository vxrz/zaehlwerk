"""Table prefix validation."""

import re

from ..errors import ZaehlwerkError

__all__ = ["StoreError", "validate_prefix"]

_PREFIX = re.compile(r"[a-z0-9_]{1,16}")


class StoreError(ZaehlwerkError):
    """A bad table prefix or migration. `code` is `invalid_prefix` or
    `invalid_migration`."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def validate_prefix(prefix: object) -> str:
    """Validates a table prefix. Every place that pastes a prefix into SQL
    must call this first; it is what keeps the pasting safe."""
    if not isinstance(prefix, str) or not _PREFIX.fullmatch(prefix):
        raise StoreError("invalid_prefix", "table prefix must match [a-z0-9_]{1,16}")
    return prefix

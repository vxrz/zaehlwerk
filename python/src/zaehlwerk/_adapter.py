"""Helpers shared by the framework adapters; no behaviour of their own
(decision 0005). An adapter maps a request to the core, reads the route
template from the router and nothing else."""

from __future__ import annotations

import importlib
import re
from collections.abc import Iterable, Mapping, Sequence
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .core import Zaehlwerk

__all__ = [
    "in_mount",
    "join_headers",
    "record_failed",
    "require",
    "route_from_pattern",
]


def require(module: str, extra: str, adapter: str) -> Any:
    """Imports a framework when the adapter is used, not when `zaehlwerk`
    is imported, so no framework is a dependency of the package."""
    try:
        return importlib.import_module(module)
    except ImportError as e:
        raise ImportError(
            f"{adapter} needs {module}, which is not installed. "
            f"Install it with: pip install 'zaehlwerk[{extra}]'"
        ) from e


def in_mount(path: str, base_path: str) -> bool:
    """Whether a path (as sent) is `basePath` or below it."""
    if base_path == "/":
        return True
    return path == base_path or path.startswith(base_path + "/")


def record_failed(zw: Zaehlwerk, error: BaseException) -> None:
    """Reports a failed `record()` through the core's warning path."""
    from .core import ZwWarning

    zw.warn(
        ZwWarning(
            code="record_failed",
            message=f"Zählwerk: a view could not be recorded: {error}",
            error=error,
        )
    )


def join_headers(
    pairs: Iterable[tuple[str, str]],
) -> Mapping[str, str | Sequence[str]]:
    """Header lines as the core's mapping: lower-case names, a list of values
    for a name that appears more than once."""
    out: dict[str, str | list[str]] = {}
    for name, value in pairs:
        key = name.lower()
        have = out.get(key)
        if have is None:
            out[key] = value
        elif isinstance(have, list):
            have.append(value)
        else:
            out[key] = [have, value]
    return out


# `<int:id>`, `<id>` and `<int(min=1):id>` (Flask, Django) and `{id}` and
# `{id:int}` (Starlette).
_ANGLE = re.compile(r"<(?:(\w+)(?:\([^)]*\))?:)?(\w+)>")
_BRACE = re.compile(r"\{(\w+)(?::(\w+))?\}")


def route_from_pattern(pattern: str) -> str:
    """A router's path pattern as the spec's route template: `:name` for a
    parameter, `*` for one that takes the rest of the path (`path`)."""

    def angle(m: re.Match[str]) -> str:
        return "*" if m.group(1) == "path" else f":{m.group(2)}"

    def brace(m: re.Match[str]) -> str:
        return "*" if m.group(2) == "path" else f":{m.group(1)}"

    return _BRACE.sub(brace, _ANGLE.sub(angle, pattern))

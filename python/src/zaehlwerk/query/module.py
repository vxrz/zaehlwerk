"""Modules of route templates (port of `query/module.ts`)."""

from __future__ import annotations

import re

__all__ = ["is_module_member", "module_member", "module_of"]

_MODULE = re.compile(r"module\.[0-9]+")


def module_of(route: str, depth: int) -> str:
    """The module of a route template (spec "Query layer and API",
    `module`): its leading segments up to `depth`, stopping at a parameter
    (`:id`) or a wildcard (`*`); `/` when no segment is taken."""
    taken: list[str] = []
    path = route[1:] if route.startswith("/") else route
    for segment in path.split("/"):
        if len(taken) >= depth:
            break
        if segment == "" or segment.startswith((":", "*")):
            break
        taken.append(segment)
    return "/" + "/".join(taken)


def module_member(depth: int) -> str:
    """The grouping member that holds modules of this depth (`module.2`). The
    depth is part of the member, so a question reads only module cells of
    the depth it asks with (decision 0008)."""
    return f"module.{depth}"


def is_module_member(m: str) -> bool:
    return _MODULE.fullmatch(m) is not None

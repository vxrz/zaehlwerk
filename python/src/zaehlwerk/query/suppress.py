"""Suppression of the cells of one bucket (port of `query/suppress.ts`)."""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass

from .types import SuppressionReason

__all__ = ["Cell", "compare_bytes", "compare_members", "suppress"]

#: Joins values into one key, as the TypeScript SDK does.
SEP = "\x00"


@dataclass(eq=False)
class Cell:
    #: The values of the grouped members, in member order.
    values: list[str]
    #: Distinct visitors (the k check); None when not known.
    visitors: int | None
    events: int


def _bytes(s: str) -> bytes:
    # TypeScript maps a lone surrogate to U+FFFD here; stored text never holds one.
    return s.encode("utf-8", "surrogatepass")


def compare_bytes(a: str, b: str) -> int:
    """Compares two strings by their UTF-8 bytes (spec "Day-cells")."""
    x, y = _bytes(a), _bytes(b)
    return (x > y) - (x < y)


def compare_members(a: Sequence[str], b: Sequence[str]) -> int:
    """Compares value lists member by member in byte order; a prefix sorts
    first."""
    for x, y in zip(a, b, strict=False):
        c = compare_bytes(x, y)
        if c != 0:
            return c
    return len(a) - len(b)


def _smaller(a: Cell, b: Cell) -> bool:
    va, vb = a.visitors or 0, b.visitors or 0
    if va != vb:
        return va < vb
    if a.events != b.events:
        return a.events < b.events
    return compare_members(a.values, b.values) < 0


def _lines(cells: Sequence[Cell]) -> list[list[int]]:
    """All cells together and, with two or more members, every line along
    one member: the cells that share the values of all the others."""
    out = [list(range(len(cells)))]
    width = len(cells[0].values) if cells else 0
    if width < 2:
        return out
    for d in range(width):
        by_rest: dict[str, list[int]] = {}
        for i, c in enumerate(cells):
            key = SEP.join(v for j, v in enumerate(c.values) if j != d)
            by_rest.setdefault(key, []).append(i)
        out.extend(by_rest.values())
    return out


def suppress(
    cells: Sequence[Cell],
    k: int,
    initial: Mapping[int, SuppressionReason] | None = None,
    extra: Sequence[Sequence[int]] = (),
    exempt: Collection[int] = frozenset(),
) -> dict[int, SuppressionReason]:
    """Suppresses the cells of one bucket (spec "Day-cells"): cells with
    fewer than k visitors (unless `initial` already decides them), then, in
    every line holding exactly one suppressed cell, the smallest other cell,
    until no such line is left. `extra` adds lines of cell indexes (module
    lines). `exempt` holds the cells with no person behind them: never below
    k, and picked as the other cell only when a line has no other one.
    Returns the reason per suppressed cell index."""
    hidden: dict[int, SuppressionReason] = dict(initial or {})
    if initial is None and k > 1:
        for i, c in enumerate(cells):
            if i not in exempt and (c.visitors or 0) < k:
                hidden[i] = "below_k"

    def before(i: int, j: int) -> bool:
        # A cell with a person behind it goes first; then the smallest.
        if (i in exempt) != (j in exempt):
            return j in exempt
        return _smaller(cells[i], cells[j])

    if not hidden:
        return hidden
    every = [*_lines(cells), *(list(line) for line in extra)]
    changed = True
    while changed:
        changed = False
        for line in every:
            if len(line) < 2:
                continue
            if sum(1 for i in line if i in hidden) != 1:
                continue
            pick: int | None = None
            for i in line:
                if i in hidden or i >= len(cells):
                    continue
                if pick is None or before(i, pick):
                    pick = i
            if pick is not None:
                hidden[pick] = "complementary"
                changed = True
    return hidden

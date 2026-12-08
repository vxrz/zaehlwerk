"""JSON text as `JSON.stringify` writes it, for question shapes and prop
values, so the access log and answers hold the text the TypeScript SDK
writes."""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from typing import Any

from ..ingest.props import _js_order, _js_string, js_number

__all__ = ["js_json", "parse_json", "shape_of"]

#: A value `JSON.stringify` leaves out of an object and writes as `null` in
#: a list (`undefined`, a function).
_SKIP = object()


def _value(v: Any, seen: set[int]) -> str | object:
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, str):
        return _js_string(v)
    if isinstance(v, int | float):
        try:
            finite = math.isfinite(v)
        except OverflowError:
            finite = False
        return js_number(v) if finite else "null"
    if isinstance(v, list | tuple | Mapping):
        if id(v) in seen:
            raise ValueError("a cyclic value")
        seen.add(id(v))
        try:
            if isinstance(v, Mapping):
                parts = []
                keys = {str(k): k for k in v}
                for key in _js_order(list(keys)):
                    text = _value(v[keys[key]], seen)
                    if text is not _SKIP:
                        parts.append(f"{_js_string(key)}:{text}")
                return "{" + ",".join(parts) + "}"
            items = (_value(x, seen) for x in v)
            return "[" + ",".join("null" if t is _SKIP else str(t) for t in items) + "]"
        finally:
            seen.discard(id(v))
    return _SKIP


def js_json(value: Any) -> str | None:
    """`JSON.stringify(value)`: None (JavaScript's `undefined`) for a value
    it would leave out; raises `ValueError` for a cyclic value."""
    text = _value(value, set())
    return None if text is _SKIP else str(text)


def _reject(token: str) -> Any:
    raise ValueError(f"not JSON: {token}")


def parse_json(text: str) -> Any:
    """`JSON.parse`: `NaN` and `Infinity` are not JSON; raises `ValueError`."""
    return json.loads(text, parse_constant=_reject)


def shape_of(question: Any) -> Any:
    """A JSON-safe copy of the question as asked, or None."""
    try:
        text = js_json(question)
        return None if text is None else parse_json(text)
    except (ValueError, RecursionError):
        return None

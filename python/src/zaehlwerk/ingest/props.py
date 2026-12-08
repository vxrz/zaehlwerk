"""The props allow-list, and the JSON text a props column holds."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping, Sequence
from decimal import Decimal

from .types import PropValue

__all__ = ["filter_props", "js_number", "props_json", "props_json_in_order"]

MAX_STRING = 64
_MAX_SAFE = 2**53 - 1
_LONE_SURROGATE = re.compile("[\ud800-\udfff]")
# A key JavaScript treats as an array index: it comes first, in numeric order.
_INDEX_KEY = re.compile(r"0|[1-9][0-9]{0,9}")


def _utf16_length(s: str) -> int:
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def js_number(x: int | float) -> str:
    """A number as `JSON.stringify` writes it (`1.0` is `1`, `1e21` is
    `1e+21`). Integers above 2**53 go through a float, as in JavaScript."""
    if isinstance(x, int):
        if abs(x) <= _MAX_SAFE:
            return str(x)
        x = float(x)
    if x == 0:
        return "0"
    sign_, dig, exp = Decimal(repr(x)).as_tuple()
    sign = "-" if sign_ else ""
    digits = "".join(map(str, dig)).rstrip("0")
    # value = 0.<digits> * 10**point
    point = len(dig) + int(exp)
    n = len(digits)
    if n <= point <= 21:
        return sign + digits + "0" * (point - n)
    if 0 < point <= 21:
        return sign + digits[:point] + "." + digits[point:]
    if -6 < point <= 0:
        return sign + "0." + "0" * -point + digits
    e = point - 1
    body = digits if n == 1 else digits[0] + "." + digits[1:]
    return f"{sign}{body}e{'+' if e >= 0 else '-'}{abs(e)}"


def _js_string(s: str) -> str:
    text = json.dumps(s, ensure_ascii=False)
    # JSON.stringify writes a lone surrogate as an escape, never raw.
    return _LONE_SURROGATE.sub(lambda m: f"\\u{ord(m.group()):04x}", text)


def _js_order(keys: Sequence[str]) -> list[str]:
    """Object key order in JavaScript: array indexes ascending, then the
    rest in insertion order."""
    idx = sorted(
        (k for k in keys if _INDEX_KEY.fullmatch(k) and int(k) < 2**32 - 1), key=int
    )
    rest = [k for k in keys if k not in set(idx)]
    return [*idx, *rest]


def props_json(props: Mapping[str, PropValue]) -> str:
    """The JSON text stored in the `props` column, as `JSON.stringify`
    writes the same object in the TypeScript SDK."""
    return props_json_in_order(props, _js_order(list(props)))


def props_json_in_order(props: Mapping[str, PropValue], keys: Sequence[str]) -> str:
    """The JSON object of `props` with its keys written in exactly the order
    of `keys`, without JavaScript's array-index reordering."""
    parts = []
    for key in keys:
        v = props[key]
        text = (
            "true"
            if v is True
            else "false"
            if v is False
            else _js_string(v)
            if isinstance(v, str)
            else js_number(v)
        )
        parts.append(f"{_js_string(key)}:{text}")
    return "{" + ",".join(parts) + "}"


def filter_props(
    props: Mapping[str, object] | None, allowed: Sequence[str] | None
) -> dict[str, PropValue] | None:
    """Keeps only allow-listed keys with string (max 64 characters), finite
    number or boolean values. Returns None when nothing is left. The result
    lists keys in the order JavaScript would."""
    if props is None or allowed is None:
        return None
    out: dict[str, PropValue] = {}
    for key in allowed:
        # JavaScript cannot store a primitive under `__proto__`: it is dropped.
        if key == "__proto__" or key not in props:
            continue
        value = props[key]
        if isinstance(value, bool):
            out[key] = value
        elif isinstance(value, str):
            if _utf16_length(value) <= MAX_STRING:
                out[key] = value
        elif isinstance(value, int | float):
            try:
                finite = math.isfinite(value)
            except OverflowError:
                finite = False
            if finite:
                out[key] = value
    return {k: out[k] for k in _js_order(list(out))} if out else None

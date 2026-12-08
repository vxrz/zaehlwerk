"""JavaScript behaviour the HTTP layer must share with the TypeScript SDK."""

from __future__ import annotations

import re

#: What JavaScript's `\s` and `String.prototype.trim` count as white space.
JS_WS = "\t\n\v\f\r   " + "".join(chr(c) for c in range(0x2000, 0x200B)) + "    　﻿"
JS_SPACE_CLASS = "[" + re.escape(JS_WS) + "]"

DAY_MS = 86_400_000

_NUMBER = re.compile(r"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?", re.ASCII)
_MONTH_DAYS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


def js_trim(text: str) -> str:
    return text.strip(JS_WS)


def js_number(text: str) -> float:
    """`Number(text)` for the decimal forms a `Content-Length` can take;
    NaN for anything else."""
    s = js_trim(text)
    if s == "":
        return 0.0
    sign = 1.0
    body = s
    if body[:1] in ("+", "-"):
        sign = -1.0 if body[0] == "-" else 1.0
        body = body[1:]
    if body == "Infinity":
        return sign * float("inf")
    if _NUMBER.fullmatch(body):
        return sign * float(body)
    return float("nan")


def utf16_key(text: str) -> bytes:
    """Sorts like JavaScript's default `Array.prototype.sort`."""
    return text.encode("utf-16-be", "surrogatepass")


def utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def days_in_month(y: int, m: int) -> int:
    leap = y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)
    return 29 if m == 2 and leap else _MONTH_DAYS[m - 1]


def days_from_civil(y: int, m: int, d: int) -> int:
    """Days since 1970-01-01 of a proleptic Gregorian date."""
    y -= m <= 2
    era = y // 400
    yoe = y - era * 400
    doy = (153 * (m + (-3 if m > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def iso_day(ms: int) -> str:
    """`new Date(ms).toISOString().slice(0, 10)`: years outside 0..9999 are
    in the signed six-digit form, so the slice cuts the day off."""
    z = ms // DAY_MS + 719468
    era = z // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    y = yoe + era * 400
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    d = doy - (153 * mp + 2) // 5 + 1
    m = mp + (3 if mp < 10 else -9)
    y += m <= 2
    year = f"{y:04d}" if 0 <= y <= 9999 else f"{'-' if y < 0 else '+'}{abs(y):06d}"
    return f"{year}-{m:02d}-{d:02d}"[:10]

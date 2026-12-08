"""What the handler takes and gives: plain data, no framework."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

__all__ = ["HandlerContext", "HttpRequest", "HttpResponse", "merge_headers"]

_STANDARD_METHODS = ("DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT")


def merge_headers(
    headers: Iterable[tuple[str, str]] | Mapping[str, str] | None,
) -> dict[str, str]:
    """Header lines to one mapping with lower-case names. Lines with the
    same name, in any case, are joined with `, ` in the order given, and a
    value loses its leading and trailing space, tab and line breaks, as the
    web `Headers` class does (so `X-Forwarded-For` lines become one list)."""
    pairs = headers.items() if isinstance(headers, Mapping) else (headers or ())
    out: dict[str, str] = {}
    for name, raw in pairs:
        key = name.lower()
        value = raw.strip(" \t\r\n")
        out[key] = f"{out[key]}, {value}" if key in out else value
    return out


def normalize_method(method: str) -> str:
    """The six standard methods in upper case, anything else as given."""
    upper = method.upper()
    return upper if upper in _STANDARD_METHODS else method


@dataclass(frozen=True)
class HttpRequest:
    """The request as the handler sees it. This is what `authorize`,
    `identify` and `collector.rateLimitKey` receive when the adapter gives
    no request object of its own."""

    method: str
    #: The path, as sent (percent-encoded), without the query.
    path: str
    #: The query string without the leading `?`.
    query: str
    #: Lower-case names; repeated lines are joined with `, `.
    headers: Mapping[str, str]
    body: bytes = b""

    def header(self, name: str) -> str | None:
        return self.headers.get(name.lower())


@dataclass(frozen=True)
class HandlerContext:
    """What an adapter hands the handler besides the request."""

    #: The framework's own request; `authorize` and `identify` get it.
    request: Any = None
    #: The actor for the access log; default `identify(...)`, else `anonymous`.
    actor: str | None = None
    #: The connection's address; the collector needs it (with `trust_proxy`).
    remote_address: str | None = None


@dataclass(frozen=True)
class HttpResponse:
    status: int
    #: Lower-case names, in the order set.
    headers: list[tuple[str, str]]
    body: bytes = b""

    def header(self, name: str) -> str | None:
        lower = name.lower()
        for k, v in self.headers:
            if k == lower:
                return v
        return None

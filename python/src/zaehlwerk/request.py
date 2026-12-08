"""What the core reads from a request: headers, client address, view rules.

Port of `ts/packages/zaehlwerk/src/core/request.ts`.
"""

from __future__ import annotations

import ipaddress
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

__all__ = [
    "RecordInput",
    "RequestContext",
    "client_ip",
    "header",
    "is_bot",
    "is_excluded",
    "is_view",
    "recorded_route",
]

Headers = Mapping[str, "str | Sequence[str] | None"]


@dataclass(frozen=True)
class RequestContext:
    """What the core needs to know about the request behind an event."""

    headers: Headers | None = None
    #: The address of the connection (the socket's remote address).
    remote_address: str | None = None
    #: The framework's own request object, handed to `identify`.
    request: Any = None


@dataclass(frozen=True)
class RecordInput(RequestContext):
    """A finished server request, as an adapter passes it to `record()`."""

    method: str = "GET"
    #: The matched route template with `:name` parameters, or None.
    route: str | None = None
    status: int = 200
    #: The response's `Content-Type`.
    content_type: str | None = None
    #: When the request happened, integer ms UTC; default now.
    at: int | None = None


def header(headers: Headers | None, name: str) -> str | None:
    """Reads one header, whatever the case of its name; a list of values is
    joined with `, `."""
    if headers is None:
        return None
    lower = name.lower()
    for key, value in headers.items():
        if key.lower() == lower:
            if value is None:
                return None
            return value if isinstance(value, str) else ", ".join(value)
    return None


_BRACKETED = re.compile(r"\[([^\]]+)\](?::\d+)?", re.ASCII)
_V4_PORT = re.compile(r"(\d{1,3}(?:\.\d{1,3}){3}):\d+", re.ASCII)


def _is_ip(text: str) -> int:
    try:
        return ipaddress.ip_address(text).version
    except ValueError:
        return 0


def _normalize_ip(ip: str) -> str:
    """One address as the hash sees it: lower case, without brackets, port
    or IPv4-mapped prefix; `''` for anything that is not an IP address."""
    s = ip.strip().lower()
    m = _BRACKETED.fullmatch(s)
    if m is not None:
        s = m.group(1)
    m = _V4_PORT.fullmatch(s)
    if m is not None:
        s = m.group(1)
    if s.startswith("::ffff:") and _is_ip(s[7:]) == 4:
        s = s[7:]
    return s if _is_ip(s) != 0 else ""


def client_ip(
    forwarded_for: str | None,
    remote_address: str | None,
    trust: bool | int | Sequence[str],
) -> str | None:
    """The client address. The chain is the `X-Forwarded-For` addresses
    followed by the connection's; with a hop count the client is that many
    places from the end, with a list of proxies it is the last address not
    in the list. Without `trust_proxy` the header is ignored."""
    normalized = "" if remote_address is None else _normalize_ip(remote_address)
    remote = normalized or None
    if trust is False or forwarded_for is None or remote is None:
        return remote
    chain = [
        *(a for a in (_normalize_ip(s) for s in forwarded_for.split(",")) if a != ""),
        remote,
    ]
    # Fewer addresses than hops: the request did not come through the
    # proxies, so the header is the client's own claim.
    if isinstance(trust, int):
        index = len(chain) - 1 - trust
        return remote if index < 0 else chain[index]
    proxies = {_normalize_ip(p) for p in trust}
    for addr in reversed(chain):
        if addr not in proxies:
            return addr
    return chain[0]


def _prefetch(headers: Headers | None) -> bool:
    purpose = header(headers, "sec-purpose")
    if purpose is None:
        purpose = header(headers, "purpose") or ""
    purpose = purpose.lower()
    return "prefetch" in purpose or header(headers, "next-router-prefetch") is not None


# JavaScript's `\s`, which is wider than Python's ASCII `\s`.
_JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_HTML = re.compile(rf"[{_JS_SPACE}]*text/html\b", re.IGNORECASE | re.ASCII)


def is_view(r: RecordInput, views: str | Callable[[RecordInput], bool]) -> bool:
    """Whether a finished request counts as a page view under `views`."""
    if views == "none":
        return False
    if r.method.upper() != "GET" or _prefetch(r.headers):
        return False
    if r.status < 200 or r.status > 299:
        return False
    if views == "all":
        return True
    if views == "html":
        return _HTML.match(r.content_type or "") is not None
    assert callable(views)
    return bool(views(r))


# A segment that matches the rest of the path: `*`, `{*splat}`, `:path(*)`, `[...slug]`.
_CATCH_ALL = re.compile(
    r"(\*\w*|\{\*\w*\}|:\w+(\(\.?\*\)|\*)|\[\[?\.\.\.\w+\]\]?)", re.ASCII
)


def recorded_route(route: str) -> str | None:
    """The template to record: a route that is only a catch-all is None; a
    catch-all after a fixed prefix becomes the prefix and `*`."""
    segments = route.split("/")
    if not _CATCH_ALL.fullmatch(segments[-1]):
        return route
    prefix = "/".join(segments[:-1])
    return None if prefix == "" else f"{prefix}/*"


def is_excluded(route: str, exclude: Sequence[str | re.Pattern[str]]) -> bool:
    """`routes.exclude`: a template, a prefix ending in `*`, or a regular
    expression."""
    for p in exclude:
        if isinstance(p, str):
            if p.endswith("*"):
                if route.startswith(p[:-1]):
                    return True
            elif route == p:
                return True
        elif p.search(route):
            return True
    return False


# Crawlers, link previews, monitors, headless browsers and HTTP libraries.
_BOT = re.compile(
    r"\bbot\b|bot/|crawl|spider|slurp|scrape|archiver|facebookexternalhit|embedly"
    r"|preview|headless|lighthouse|pingdom|uptime|monitor|python-requests"
    r"|python-urllib|aiohttp|httpx|go-http-client|okhttp|java/|curl/|wget/|libwww"
    r"|axios/|node-fetch|undici|postman",
    re.IGNORECASE | re.ASCII,
)


def is_bot(user_agent: str | None) -> bool:
    """Known bots and crawlers, by user agent."""
    return user_agent is not None and _BOT.search(user_agent) is not None

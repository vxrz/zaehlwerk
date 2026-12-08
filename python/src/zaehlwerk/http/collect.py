"""The collector: `POST <basePath>/collect` (spec "Collector").

Port of `ts/packages/zaehlwerk/src/core/collect.ts`.
"""

from __future__ import annotations

import re
import threading
from collections.abc import Callable
from typing import Any, Literal, NamedTuple

from ..config import CollectorConfig
from ..query.shape import js_json, parse_json
from ._util import JS_SPACE_CLASS, js_number, utf16_length
from .types import HandlerContext, HttpRequest, HttpResponse

__all__ = [
    "COLLECT_BODY_LIMIT",
    "COLLECT_MAX_BODY_LIMIT",
    "COLLECT_RATE_LIMIT",
    "Collector",
    "RateLimiter",
    "is_allowed_route",
    "is_route_template",
    "parse_beacon",
]

#: Default largest beacon body in bytes.
COLLECT_BODY_LIMIT = 1024
#: The largest `collector.bodyLimit` allowed.
COLLECT_MAX_BODY_LIMIT = 65_536
#: Default beacons per client address and minute, per process.
COLLECT_RATE_LIMIT = 60
_WINDOW_MS = 60_000
#: At most this many addresses are tracked; the oldest window gives way.
_MAX_KEYS = 10_000
#: Longest `rateLimitKey` that counts; a longer one is treated as no key.
_MAX_HOST_KEY = 256

_MAX_ROUTE = 200
_MAX_SEGMENTS = 16
_PARAM = re.compile(r":[A-Za-z_][A-Za-z0-9_]*", re.ASCII)
_LITERAL = re.compile(r"[A-Za-z0-9._~!$&'()*+,;=:-]+", re.ASCII)
_DIGITS = re.compile(r"\d+", re.ASCII)
_UUID = re.compile(
    r"[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}",
    re.ASCII | re.IGNORECASE,
)
_LONG_HEX = re.compile(r"[0-9a-f]{16,}", re.ASCII | re.IGNORECASE)
_FORBIDDEN = re.compile(rf"[?#@%]|{JS_SPACE_CLASS}")
_CONTENT_TYPE = re.compile(
    rf"(?:text/plain|application/json){JS_SPACE_CLASS}*(?:;|\Z)", re.ASCII
)

CollectRejection = Literal["malformed", "invalid_route", "unknown_route"]


def is_route_template(route: str) -> bool:
    """Whether `route` looks like a route template (spec "Collector"):
    starts with `/`, at most 200 characters and 16 segments, parameters only
    as `:name`, no query, fragment, `@` or `%`, and no segment that looks
    like a value (only digits, a UUID, 16 or more hex digits). `*` is
    allowed only as the last segment."""
    if utf16_length(route) > _MAX_ROUTE or not route.startswith("/"):
        return False
    if _FORBIDDEN.search(route):
        return False
    if route == "/":
        return True
    segments = route[1:].split("/")
    if len(segments) > _MAX_SEGMENTS:
        return False
    last = len(segments) - 1
    for i, s in enumerate(segments):
        if s == "":
            if not (i == last and i > 0):  # trailing slash
                return False
        elif s == "*":
            if i != last:
                return False
        elif s.startswith(":"):
            if not _PARAM.fullmatch(s):
                return False
        elif (
            not _LITERAL.fullmatch(s)
            or _DIGITS.fullmatch(s)
            or _UUID.fullmatch(s)
            or _LONG_HEX.fullmatch(s)
        ):
            return False
    return True


def is_allowed_route(route: str, routes: list[str] | Callable[..., Any] | None) -> bool:
    """Whether the allow-list accepts `route`; a raising predicate rejects."""
    if routes is None:
        return True
    if callable(routes):
        try:
            return routes(route) is True
        except Exception:
            return False
    return route in routes


def parse_beacon(text: str) -> dict[str, str] | CollectRejection:
    """The beacon body `{route, referrer?}`, or a rejection."""
    try:
        body = parse_json(text)
    except (ValueError, RecursionError):
        return "malformed"
    if not isinstance(body, dict):
        return "malformed"
    if any(key not in ("route", "referrer") for key in body):
        return "malformed"
    route = body.get("route")
    if not isinstance(route, str):
        return "malformed"
    referrer = body.get("referrer")
    if referrer is not None:
        if not isinstance(referrer, str):
            return "malformed"
        return {"route": route, "referrer": referrer}
    return {"route": route}


class RateLimiter:
    """Fixed one-minute windows per client address, in memory and per
    process. Addresses are held only until their window ends and never
    stored."""

    def __init__(self, limit: int, max_keys: int = _MAX_KEYS) -> None:
        self._limit = limit
        self._max_keys = max_keys
        # Insertion order is start order: a window is re-inserted when it restarts.
        self._windows: dict[str, list[int]] = {}
        self._lock = threading.Lock()

    def take(self, key: str, now: int) -> int | None:
        """Counts one request; returns the seconds to wait when over the
        limit."""
        with self._lock:
            windows = self._windows
            # Drop expired windows from the front; stops at the first live one.
            while windows:
                first = next(iter(windows))
                if now - windows[first][0] < _WINDOW_MS:
                    break
                del windows[first]
            w = windows.get(key)
            if w is None or now - w[0] >= _WINDOW_MS:
                windows.pop(key, None)
                # Bounded memory: under a flood of new addresses the oldest
                # window gives way (its address may then send again early).
                if len(windows) >= self._max_keys:
                    del windows[next(iter(windows))]
                windows[key] = [now, 1]
                return None
            w[1] += 1
            if w[1] <= self._limit:
                return None
            return max(1, -((now - w[0] - _WINDOW_MS) // 1000))


class _Origin(NamedTuple):
    ok: bool
    cors: str | None = None


_DEFAULT_PORTS = {"http": "80", "https": "443", "ws": "80", "wss": "443", "ftp": "21"}
_SCHEME = re.compile(r"([A-Za-z][A-Za-z0-9+.\-]*):", re.ASCII)
_C0_AND_SPACE = "".join(chr(c) for c in range(0x21))
_PORT = re.compile(r"(.*?)(?::([0-9]*))?", re.DOTALL)


def _url_host(url: str) -> str | None:
    """`new URL(url).host.toLowerCase()`, or None where the URL would not
    parse (no scheme, or a web scheme without a host). The default port of
    the scheme is dropped, as in a URL."""
    s = re.sub(r"[\t\n\r]", "", url.strip(_C0_AND_SPACE))
    m = _SCHEME.match(s)
    if m is None:
        return None
    scheme = m.group(1).lower()
    rest = s[m.end() :]
    special = scheme in ("http", "https", "ws", "wss", "ftp", "file")
    if special:
        rest = rest.lstrip("/\\")
    elif rest.startswith("//"):
        rest = rest[2:]
    else:
        return ""  # no authority: the host is empty
    end = len(rest)
    for ch in "/?#" + ("\\" if special else ""):
        i = rest.find(ch)
        if i != -1:
            end = min(end, i)
    authority = rest[:end].rpartition("@")[2]
    pm = _PORT.fullmatch(authority)
    host, port = (authority, None) if pm is None else (pm.group(1), pm.group(2))
    if host == "" and special and scheme != "file":
        return None
    if port is not None and port != "":
        if int(port) > 65535:
            return None
        if _DEFAULT_PORTS.get(scheme) != str(int(port)):
            return f"{host.lower()}:{int(port)}"
    return host.lower()


def origin_of(headers: dict[str, str], origins: list[str], hosts: list[str]) -> _Origin:
    """Whether a browser request comes from the page's own origin, or from
    one on the allow-list (returned so the response can name it).
    `Sec-Fetch-Site: same-origin` is the browser's own verdict and wins.
    Without it, `Origin` is compared by host with `hosts` (the `Host` header
    and, behind a trusted proxy, `X-Forwarded-Host`), so a TLS-terminating
    proxy does not make the page look foreign. Requests without `Origin`
    and `Sec-Fetch-Site` (not from a browser) pass: they can forge either
    header anyway."""
    origin = headers.get("origin")
    site = headers.get("sec-fetch-site")
    if site == "same-origin":
        return _Origin(True)
    if origin is not None and origin != "null":
        if origin in origins:
            return _Origin(True, origin)
        if site is not None and site != "none":
            return _Origin(False)
        host = _url_host(origin)
        if host is None:
            return _Origin(False)
        return _Origin(host in hosts)
    if site is None or site == "none":
        return _Origin(True)
    return _Origin(False)


def own_hosts(headers: dict[str, str], trust_proxy: bool) -> list[str]:
    """The hosts a same-origin page may have, as `origin_of` compares them."""
    names: list[str] = []
    host = headers.get("host")
    if host is not None:
        names.append(host)
    forwarded = headers.get("x-forwarded-host")
    if trust_proxy and forwarded is not None:
        names.extend(forwarded.split(","))
    out: list[str] = []
    for name in names:
        h = name.strip().lower()
        out.append(h)
        # A URL's host has no default port: `example.com:443` is also
        # `example.com` (the scheme is the origin's, so both are accepted).
        for port in _DEFAULT_PORTS.values():
            if h.endswith(f":{port}"):
                out.append(h[: -len(port) - 1])
    return out


def _reply(
    status: int, body: Any = None, headers: dict[str, str] | None = None
) -> HttpResponse:
    out: dict[str, str] = {"cache-control": "no-store"}
    if body is not None:
        out["content-type"] = "application/json; charset=utf-8"
    out.update(headers or {})
    text = "" if body is None else (js_json(body) or "")
    return HttpResponse(status, list(out.items()), text.encode("utf-8"))


def read_limited(request: HttpRequest, limit: int) -> str | None:
    """The body as UTF-8, or None when it is longer than `limit` bytes."""
    length = request.header("content-length")
    if length is not None and js_number(length) > limit:
        return None
    if len(request.body) > limit:
        return None
    data = request.body
    if data.startswith(b"\xef\xbb\xbf"):  # a TextDecoder drops the BOM
        data = data[3:]
    return data.decode("utf-8", errors="replace")


class Collector:
    """`POST <basePath>/collect`; public, not behind `authorize`."""

    def __init__(
        self,
        config: CollectorConfig,
        *,
        record: Callable[[dict[str, str], HttpRequest, HandlerContext], object],
        reject: Callable[[str], None],
        client: Callable[[HttpRequest, HandlerContext], str],
        trust_proxy: bool,
        fail: Callable[[BaseException], None],
        now: Callable[[], int],
    ) -> None:
        self._config = config
        self._record = record
        self._reject = reject
        self._client = client
        self._trust_proxy = trust_proxy
        self._fail = fail
        self._now = now
        self._origins = config.origins
        self._body_limit = config.body_limit or COLLECT_BODY_LIMIT
        per_key = config.rate_limit or COLLECT_RATE_LIMIT
        self._key_limiter = RateLimiter(per_key)
        self._address_limiter = RateLimiter(per_key)
        # With a host key the address only bounds one abusive client, whose
        # key can rotate: a higher ceiling (spec "Collector").
        self._ceiling_limiter = RateLimiter(
            config.rate_limit_per_address or per_key * 10
        )

    def __call__(self, request: HttpRequest, ctx: HandlerContext) -> HttpResponse:
        origins = self._origins
        h = dict(request.headers)
        src = origin_of(h, origins, own_hosts(h, self._trust_proxy))
        cors: dict[str, str] = (
            {"access-control-allow-origin": src.cors, "vary": "origin"}
            if src.ok and src.cors is not None
            else {"vary": "origin"}
            if origins
            else {}
        )
        if request.method == "OPTIONS":
            if not src.ok or src.cors is None:
                return _reply(403, {"error": "forbidden_origin"})
            return _reply(
                204,
                None,
                {
                    **cors,
                    "access-control-allow-methods": "POST",
                    "access-control-allow-headers": "content-type",
                    "access-control-max-age": "86400",
                },
            )
        if request.method != "POST":
            return _reply(
                405,
                {"error": "method_not_allowed"},
                {"allow": "POST, OPTIONS" if origins else "POST"},
            )
        if not src.ok:
            return _reply(403, {"error": "forbidden_origin"})
        host_key: Any = None
        key_fn = self._config.rate_limit_key
        if key_fn is not None:
            try:
                host_key = key_fn(request if ctx.request is None else ctx.request, ctx)
            except Exception:
                # A failing callback means the address alone limits; never the key.
                host_key = None
        address = self._client(request, ctx)
        now = self._now()
        # With a key, the key bucket decides first: a refused request is not
        # counted in the address ceiling, so one noisy key cannot drain it.
        if (
            isinstance(host_key, str)
            and host_key != ""
            and utf16_length(host_key) <= _MAX_HOST_KEY
        ):
            wait = self._key_limiter.take(host_key, now)
            if wait is None:
                wait = self._ceiling_limiter.take(address, now)
        else:
            wait = self._address_limiter.take(address, now)
        if wait is not None:
            return _reply(
                429,
                {"error": "rate_limited"},
                {**cors, "retry-after": str(wait)},
            )
        content_type = (request.header("content-type") or "").lower()
        if not _CONTENT_TYPE.match(content_type):
            return _reply(415, {"error": "unsupported_media_type"}, cors)
        text = read_limited(request, self._body_limit)
        if text is None:
            return _reply(413, {"error": "payload_too_large"}, cors)

        beacon = parse_beacon(text)
        try:
            reason: CollectRejection | None
            if isinstance(beacon, str):
                reason = beacon
            elif not is_route_template(beacon["route"]):
                reason = "invalid_route"
            elif not is_allowed_route(beacon["route"], self._config.routes):
                reason = "unknown_route"
            else:
                reason = None
            if reason is not None or isinstance(beacon, str):
                # Counted without content: the route is never kept.
                self._reject(reason or "malformed")
                return _reply(400, {"error": "invalid_beacon", "reason": reason}, cors)
            self._record(beacon, request, ctx)
            return _reply(204, None, cors)
        except Exception as error:
            self._fail(error)
            return _reply(500, {"error": "internal"}, cors)

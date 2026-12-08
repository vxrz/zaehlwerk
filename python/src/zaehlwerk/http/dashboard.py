"""The dashboard's own paths (spec "Dashboard").

Port of `ts/packages/zaehlwerk/src/core/dashboard.ts`: the page, the
prebuilt bundle (from the generated `_assets`), the theme and the redirect
to the page. Public static files: the data stays behind `authorize`.
"""

from __future__ import annotations

import base64
import hashlib
import re
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

from .._resources import asset
from ..query.shape import js_json
from ._util import JS_WS
from .types import HttpResponse

__all__ = ["Dashboard", "escape_html", "page_html", "theme_css"]

DashboardFile = Literal["page", "script", "theme", "redirect"]

_BUNDLE = "zaehlwerk-dashboard.js"
_ESCAPES = {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}
_CSP = "; ".join(
    [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "connect-src 'self'",
        "img-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
    ]
)
_NOSCRIPT = {
    "de": "Dieses Dashboard braucht JavaScript.",
    "en": "This dashboard needs JavaScript.",
}


@dataclass(frozen=True)
class _Asset:
    body: bytes
    type: str
    etag: str


def _make_asset(body: bytes, type_: str) -> _Asset:
    digest = base64.urlsafe_b64encode(hashlib.sha256(body).digest()).rstrip(b"=")
    return _Asset(body, type_, f'"{digest.decode("ascii")[:32]}"')


def escape_html(text: str) -> str:
    """Escapes text for HTML content and double-quoted attribute values."""
    return re.sub(r"[&<>\"']", lambda m: _ESCAPES[m.group(0)], text)


def page_html(dashboard: Mapping[str, Any]) -> str:
    """The HTML page: no inline script or style, relative URLs only."""
    locale = dashboard.get("locale") or "en"
    title = escape_html(dashboard.get("title") or "Analytics")
    theme = bool(dashboard.get("theme"))
    return "\n".join(
        [
            "<!doctype html>",
            f'<html lang="{locale}">',
            "<head>",
            '<meta charset="utf-8">',
            '<meta name="viewport" content="width=device-width, initial-scale=1">',
            '<meta name="color-scheme" content="light dark">',
            f"<title>{title}</title>",
            *(['<link rel="stylesheet" href="theme.css">'] if theme else []),
            '<script type="module" src="dashboard.js"></script>',
            "</head>",
            "<body>",
            f'<zaehlwerk-dashboard api="api/v1" heading="{title}" '
            f'locale="{locale}" sync-url></zaehlwerk-dashboard>',
            f"<noscript>{_NOSCRIPT[locale]}</noscript>",
            "</body>",
            "</html>",
            "",
        ]
    )


def theme_css(theme: Mapping[str, str]) -> str:
    """`dashboard.theme` as custom properties; values were checked at startup."""
    lines = "\n".join(f"  {k}: {v};" for k, v in theme.items())
    return f"zaehlwerk-dashboard {{\n{lines}\n}}\n"


def _matches(header: str | None, etag: str) -> bool:
    """`If-None-Match` names `etag` (weak comparison, RFC 9110 13.1.2)."""
    if header is None:
        return False
    for token in header.split(","):
        t = token.strip(JS_WS)
        t = t[2:] if t.startswith("W/") else t
        if t == "*" or t == etag:
            return True
    return False


def _serve_asset(headers: Mapping[str, str], file: _Asset) -> HttpResponse:
    common = [
        ("etag", file.etag),
        ("cache-control", "no-cache"),
        ("x-content-type-options", "nosniff"),
    ]
    if _matches(headers.get("if-none-match"), file.etag):
        return HttpResponse(304, common)
    return HttpResponse(200, [("content-type", file.type), *common], file.body)


class Dashboard:
    """The dashboard's paths for one configuration, and how to answer them.
    The handler applies the method and `close()` rules before `serve`."""

    def __init__(
        self,
        base_path: str,
        dashboard: Mapping[str, Any],
        bundle: Callable[[], bytes] | None = None,
    ) -> None:
        prefix = "" if base_path == "/" else base_path
        self._prefix = prefix
        self._bundle = bundle or (lambda: asset(_BUNDLE).read_bytes())
        self._script: _Asset | None = None
        self._lock = threading.Lock()
        theme = dashboard.get("theme")
        self._theme = (
            _make_asset(theme_css(theme).encode("utf-8"), "text/css; charset=utf-8")
            if theme
            else None
        )
        self._page = page_html(dashboard).encode("utf-8")
        self._paths: dict[str, DashboardFile] = {
            f"{prefix}/": "page",
            f"{prefix}/dashboard.js": "script",
        }
        if self._theme is not None:
            self._paths[f"{prefix}/theme.css"] = "theme"
        if prefix != "":
            self._paths[prefix] = "redirect"

    def match(self, path: str) -> DashboardFile | None:
        return self._paths.get(path)

    def _script_asset(self) -> _Asset | None:
        """The bundle, read once per process (on the first request for it),
        or None when the package was built without it."""
        with self._lock:
            if self._script is None:
                try:
                    body = self._bundle()
                except FileNotFoundError:
                    return None
                self._script = _make_asset(body, "text/javascript; charset=utf-8")
            return self._script

    def serve(
        self, file: DashboardFile, headers: Mapping[str, str], query: str
    ) -> HttpResponse:
        if file == "page":
            return HttpResponse(
                200,
                [
                    ("content-type", "text/html; charset=utf-8"),
                    ("cache-control", "no-cache"),
                    ("x-content-type-options", "nosniff"),
                    ("referrer-policy", "no-referrer"),
                    ("content-security-policy", _CSP),
                ],
                self._page,
            )
        if file == "script":
            found = self._script_asset()
            if found is not None:
                return _serve_asset(headers, found)
            return HttpResponse(
                500,
                [
                    ("content-type", "application/json; charset=utf-8"),
                    ("cache-control", "no-store"),
                ],
                (js_json({"error": "dashboard_missing"}) or "").encode("utf-8"),
            )
        if file == "theme":
            assert self._theme is not None  # only in `paths` with a theme
            return _serve_asset(headers, self._theme)
        # A URL drops tab and line breaks, so a query cannot inject headers.
        query = re.sub(r"[\t\r\n]", "", query)
        search = f"?{query}" if query else ""
        return HttpResponse(308, [("location", f"{self._prefix}/{search}")])

"""Coarse device class from the user agent."""

from __future__ import annotations

import re

from .types import Device

__all__ = ["classify_device"]

# ASCII only, like JavaScript's case-insensitive matching of these patterns.
_FLAGS = re.IGNORECASE | re.ASCII
_TABLET = re.compile(r"iPad|Tablet|Kindle|Silk", _FLAGS)
_WINDOWS_PHONE = re.compile(r"Windows Phone", _FLAGS)
_ANDROID = re.compile(r"Android", _FLAGS)
_MOBILE = re.compile(r"Mobile", _FLAGS)
_MOBI = re.compile(r"Mobi|iPhone|iPod|Windows Phone", _FLAGS)


def classify_device(user_agent: str | None) -> Device:
    """Coarse device class from the user agent; no browser versions kept."""
    ua = user_agent or ""
    if _TABLET.search(ua):
        return "tablet"
    if _WINDOWS_PHONE.search(ua):
        return "mobile"
    if _ANDROID.search(ua):
        return "mobile" if _MOBILE.search(ua) else "tablet"
    if _MOBI.search(ua):
        return "mobile"
    return "desktop"

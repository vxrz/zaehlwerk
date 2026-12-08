"""Ingestion: turns one view or event into the row that is stored."""

from __future__ import annotations

import re

from .device import classify_device
from .hash import Identity, visitor_hash
from .props import filter_props
from .referrer import referrer_host
from .time import truncate_ts
from .types import EventRow, IngestContext, TrackInput, ViewInput

__all__ = ["ingest"]

_COUNTRY = re.compile(r"[A-Z]{2}")
_MAX_SAFE = 2**53 - 1


def _non_empty(v: object) -> str | None:
    return v if isinstance(v, str) and v != "" else None


def _normalize_country(code: object) -> str | None:
    if not isinstance(code, str):
        return None
    upper = code.upper()
    return upper if _COUNTRY.fullmatch(upper) else None


def ingest(input_: ViewInput | TrackInput, ctx: IngestContext) -> EventRow | None:
    """The only place IP address, user agent, user id and raw path are read.
    The returned row carries none of them; None means "not recorded".

    Raises `DayClosedError` when the event needs a visitor hash and its day
    is closed.
    """
    profile = ctx.profile
    at: object = input_.at
    if not isinstance(at, int) or isinstance(at, bool) or abs(at) > _MAX_SAFE:
        raise TypeError("ingest: at must be an integer millisecond timestamp")
    user_id = _non_empty(input_.user_id)
    ip = _non_empty(input_.ip)
    user_agent = input_.user_agent if isinstance(input_.user_agent, str) else ""

    props = None
    if isinstance(input_, ViewInput):
        route: object = input_.route
        if route is not None and not isinstance(route, str):
            raise TypeError("ingest: route must be a string or None")
        if route is None or route == "":
            return None
        name = route
    else:
        n: object = input_.name
        if not isinstance(n, str) or n == "":
            raise TypeError("ingest: event name must be a non-empty string")
        name = n
        props = filter_props(input_.props, ctx.props.get(name))

    visitor = visitor_hash(
        profile.visitor_identity,
        Identity(user_id=user_id, ip=ip, user_agent=user_agent),
        ctx.app,
        input_.at,
        ctx.salts,
    )

    country = None
    lookup = ctx.country
    if profile.country_allowed and lookup is not None and lookup.enabled and ip:
        country = _normalize_country(lookup.lookup(ip))

    return EventRow(
        ts=truncate_ts(input_.at, profile.time_resolution),
        app=ctx.app,
        kind=input_.kind,
        name=name,
        props=props,
        visitor=visitor,
        referrer_host=(
            referrer_host(input_.referrer)
            if profile.referrer_host and isinstance(input_, ViewInput)
            else None
        ),
        country=country,
        device=classify_device(user_agent),
    )

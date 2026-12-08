"""Inputs, context and result of ingestion."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, Protocol

from ..profiles import Profile

__all__ = [
    "CountryLookup",
    "Device",
    "EventRow",
    "IngestContext",
    "PropValue",
    "SaltSource",
    "TrackInput",
    "ViewInput",
]

Device = Literal["desktop", "mobile", "tablet"]
PropValue = str | int | float | bool


@dataclass(frozen=True)
class ViewInput:
    #: Route template (`/processes/:id`), or None when no route matched.
    route: str | None
    #: Milliseconds since the epoch.
    at: int
    referrer: str | None = None
    ip: str | None = None
    user_agent: str | None = None
    user_id: str | None = None
    kind: Literal["view"] = "view"


@dataclass(frozen=True)
class TrackInput:
    name: str
    at: int
    props: Mapping[str, object] | None = None
    ip: str | None = None
    user_agent: str | None = None
    user_id: str | None = None
    kind: Literal["event"] = "event"


class SaltSource(Protocol):
    def salt_for(self, day: str) -> bytes | None:
        """32 random bytes for the given UTC day (`YYYY-MM-DD`), or None
        when the day is closed: its salt is gone for good."""
        ...


@dataclass(frozen=True)
class CountryLookup:
    enabled: bool
    lookup: Callable[[str], str | None]


@dataclass(frozen=True)
class IngestContext:
    profile: Profile
    app: str
    #: Allow-list of prop keys per event name.
    props: Mapping[str, list[str]]
    salts: SaltSource
    country: CountryLookup | None = None


@dataclass(frozen=True)
class EventRow:
    ts: int
    app: str
    kind: Literal["view", "event"]
    name: str
    props: dict[str, PropValue] | None
    visitor: str | None
    referrer_host: str | None
    country: str | None
    device: Device

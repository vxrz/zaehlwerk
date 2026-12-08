"""Privacy profiles: the built-in ones from `profiles.json`, and custom ones.

Port of `ts/packages/zaehlwerk/src/profiles.ts`. The rules (defaults, floors,
consistency) live in `spec/profiles.yaml`; this module only reads and
validates them (spec "Privacy profiles and legal framing", decision 0009).
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, NoReturn

from ._resources import asset
from .errors import ZaehlwerkError

__all__ = [
    "PROFILE_FIELDS",
    "CustomResult",
    "Profile",
    "ProfileError",
    "Profiles",
    "Rollup",
    "custom_profile",
    "load_profiles",
    "parse_profiles",
]


class ProfileError(ZaehlwerkError):
    """A profile field that is missing, of the wrong type or inconsistent."""

    def __init__(self, path: str, expected: str) -> None:
        super().__init__(f"profiles: {path} must be {expected}")
        self.path = path
        self.expected = expected


@dataclass(frozen=True)
class Rollup:
    enabled: bool
    retention_months: int


@dataclass(frozen=True)
class Profile:
    for_: str  # `for` in spec/profiles.yaml
    device_storage: str
    visitor_identity: tuple[str, ...]
    visitor_hash_kept: str
    referrer_host: bool
    utm_source: bool
    country_allowed: bool
    country_default: bool
    time_resolution: str
    raw_retention: int | str  # days, or "day_close"
    rollup_hour: Rollup
    rollup_day: Rollup
    k_default: int
    k_min: int
    per_person_views: bool
    access_log_enabled: bool
    access_log_required: bool
    access_log_exportable: bool
    events_without_person_allowed: bool
    collector_routes_required: bool
    suppressed_rows: str


@dataclass(frozen=True)
class Profiles:
    """The built-in profiles, and the aliases that stand for their ids."""

    profiles: Mapping[str, Profile]
    aliases: Mapping[str, str]

    @property
    def ids(self) -> list[str]:
        return list(self.profiles)

    def canonical(self, name: object) -> str | None:
        """The built-in id a name stands for (an id or an alias), or None."""
        if not isinstance(name, str):
            return None
        if name in self.profiles:
            return name
        return self.aliases.get(name)

    def get(self, name: object) -> Profile | None:
        canonical = self.canonical(name)
        return None if canonical is None else self.profiles[canonical]


@dataclass(frozen=True)
class CustomResult:
    id: str
    profile: Profile
    #: The built-in profile it extends, as the host wrote the name.
    extends: str | None = None


Obj = dict[str, Any]

PROFILE_FIELDS = (
    "for",
    "device_storage",
    "visitor",
    "referrer_host",
    "utm_source",
    "country",
    "time_resolution",
    "raw_retention",
    "rollups",
    "k",
    "per_person_views",
    "access_log",
    "events_without_person",
    "collector",
    "query",
)

_NESTED: dict[str, tuple[str, ...]] = {
    "visitor": ("identity", "hash_kept"),
    "country": ("allowed", "default"),
    "rollups": ("hour", "day"),
    "k": ("default", "min"),
    "access_log": ("enabled", "required", "exportable"),
    "events_without_person": ("allowed",),
    "collector": ("routes_required",),
    "query": ("suppressed_rows",),
}


def _fail(path: str, expected: str) -> NoReturn:
    raise ProfileError(path, expected)


def _only(o: Mapping[str, Any], allowed: Sequence[str], path: str) -> None:
    """Refuses keys a mapping does not know, so a typo cannot pass silently."""
    for key in o:
        if key not in allowed:
            _fail(f"{path}.{key}", "a known field")


def _obj(v: object, path: str) -> Obj:
    if not isinstance(v, dict):
        _fail(path, "a mapping")
    return v


def _str(v: object, path: str) -> str:
    if not isinstance(v, str):
        _fail(path, "a string")
    return v


def _bool(v: object, path: str) -> bool:
    if not isinstance(v, bool):
        _fail(path, "a boolean")
    return v


def _int(v: object, path: str) -> int:
    if not isinstance(v, int) or isinstance(v, bool) or v < 0:
        _fail(path, "a non-negative integer")
    return v


def _one_of(v: object, path: str, allowed: Sequence[str]) -> str:
    if not isinstance(v, str) or v not in allowed:
        _fail(path, f"one of {', '.join(allowed)}")
    return v


def _rollup(v: object, path: str) -> Rollup:
    o = _obj(v, path)
    _only(o, ("enabled", "retention_months"), path)
    return Rollup(
        _bool(o.get("enabled"), f"{path}.enabled"),
        _int(o.get("retention_months"), f"{path}.retention_months"),
    )


def _profile(v: object, p: str) -> Profile:
    o = _obj(v, p)
    _only(o, PROFILE_FIELDS, p)
    nested = {name: _obj(o.get(name), f"{p}.{name}") for name in _NESTED}
    for name, keys in _NESTED.items():
        _only(nested[name], keys, f"{p}.{name}")
    visitor, country, rollups, k = (
        nested[n] for n in ("visitor", "country", "rollups", "k")
    )
    log, without, collector, query = (
        nested[n] for n in ("access_log", "events_without_person", "collector", "query")
    )
    identity = visitor.get("identity")
    if not isinstance(identity, list):
        _fail(f"{p}.visitor.identity", "a list")
    raw = o.get("raw_retention")
    out = Profile(
        for_=_str(o.get("for"), f"{p}.for"),
        device_storage=_one_of(
            o.get("device_storage"), f"{p}.device_storage", ["none"]
        ),
        visitor_identity=tuple(
            _one_of(s, f"{p}.visitor.identity[{i}]", ["user_id", "ip_ua"])
            for i, s in enumerate(identity)
        ),
        visitor_hash_kept=_one_of(
            visitor.get("hash_kept"),
            f"{p}.visitor.hash_kept",
            ["with_raw_events", "until_day_close"],
        ),
        referrer_host=_bool(o.get("referrer_host"), f"{p}.referrer_host"),
        utm_source=_bool(o.get("utm_source"), f"{p}.utm_source"),
        country_allowed=_bool(country.get("allowed"), f"{p}.country.allowed"),
        country_default=_bool(country.get("default"), f"{p}.country.default"),
        time_resolution=_one_of(
            o.get("time_resolution"), f"{p}.time_resolution", ["hour", "day"]
        ),
        raw_retention="day_close"
        if raw == "day_close"
        else _int(raw, f"{p}.raw_retention"),
        rollup_hour=_rollup(rollups.get("hour"), f"{p}.rollups.hour"),
        rollup_day=_rollup(rollups.get("day"), f"{p}.rollups.day"),
        k_default=_int(k.get("default"), f"{p}.k.default"),
        k_min=_int(k.get("min"), f"{p}.k.min"),
        per_person_views=_bool(o.get("per_person_views"), f"{p}.per_person_views"),
        access_log_enabled=_bool(log.get("enabled"), f"{p}.access_log.enabled"),
        access_log_required=_bool(log.get("required"), f"{p}.access_log.required"),
        access_log_exportable=_bool(
            log.get("exportable"), f"{p}.access_log.exportable"
        ),
        events_without_person_allowed=_bool(
            without.get("allowed"), f"{p}.events_without_person.allowed"
        ),
        collector_routes_required=_bool(
            collector.get("routes_required"), f"{p}.collector.routes_required"
        ),
        suppressed_rows=_one_of(
            query.get("suppressed_rows"), f"{p}.query.suppressed_rows", ["show", "hide"]
        ),
    )
    _consistent(out, p)
    return out


def _consistent(out: Profile, p: str) -> None:
    """The rules every profile meets, built-in or custom (spec "Custom profiles")."""
    if out.per_person_views:
        _fail(f"{p}.per_person_views", "false: no profile shows one person")
    ids = out.visitor_identity
    if not ids or len(set(ids)) != len(ids):
        _fail(f"{p}.visitor.identity", "a non-empty list without repeats")
    if out.k_min < 1:
        _fail(f"{p}.k.min", "at least 1")
    if out.k_default < out.k_min:
        _fail(f"{p}.k.default", f"at least k.min ({out.k_min})")
    if isinstance(out.raw_retention, int) and out.raw_retention < 1:
        _fail(f"{p}.raw_retention", "at least 1 day, or day_close")
    if not out.rollup_day.enabled:
        _fail(f"{p}.rollups.day.enabled", "true: answers come from daily figures")
    for name, r in (("hour", out.rollup_hour), ("day", out.rollup_day)):
        if r.enabled and r.retention_months < 1:
            _fail(f"{p}.rollups.{name}.retention_months", "at least 1")
    if out.rollup_hour.enabled and out.time_resolution != "hour":
        _fail(f"{p}.rollups.hour.enabled", "false when time_resolution is day")
    # Day close would delete raw events an hourly rollup may not have read.
    if out.rollup_hour.enabled and out.raw_retention == "day_close":
        _fail(f"{p}.rollups.hour.enabled", "false when raw_retention is day_close")
    if out.country_default and not out.country_allowed:
        _fail(f"{p}.country.default", "false when country.allowed is false")
    if (
        out.access_log_required or out.access_log_exportable
    ) and not out.access_log_enabled:
        _fail(f"{p}.access_log.enabled", "true when the log is required or exportable")


_UNSAFE = {"__proto__", "constructor", "prototype"}


def _merge(base: object, over: object, path: str) -> object:
    """Fills `over` into `base` key by key; lists and values replace."""
    if not isinstance(over, dict):
        return over  # a given value, even None, replaces; validation then refuses it
    frm: Obj = base if isinstance(base, dict) else {}
    out: Obj = dict(frm)
    for key, value in over.items():
        if key in _UNSAFE:
            _fail(f"{path}.{key}", "a known field")
        out[key] = _merge(frm.get(key), value, f"{path}.{key}")
    return out


def _to_dict(p: Profile) -> Obj:
    return {
        "for": p.for_,
        "device_storage": p.device_storage,
        "visitor": {
            "identity": list(p.visitor_identity),
            "hash_kept": p.visitor_hash_kept,
        },
        "referrer_host": p.referrer_host,
        "utm_source": p.utm_source,
        "country": {"allowed": p.country_allowed, "default": p.country_default},
        "time_resolution": p.time_resolution,
        "raw_retention": p.raw_retention,
        "rollups": {
            "hour": {
                "enabled": p.rollup_hour.enabled,
                "retention_months": p.rollup_hour.retention_months,
            },
            "day": {
                "enabled": p.rollup_day.enabled,
                "retention_months": p.rollup_day.retention_months,
            },
        },
        "k": {"default": p.k_default, "min": p.k_min},
        "per_person_views": p.per_person_views,
        "access_log": {
            "enabled": p.access_log_enabled,
            "required": p.access_log_required,
            "exportable": p.access_log_exportable,
        },
        "events_without_person": {"allowed": p.events_without_person_allowed},
        "collector": {"routes_required": p.collector_routes_required},
        "query": {"suppressed_rows": p.suppressed_rows},
    }


def custom_profile(
    input_: object, built_in: Profiles, path: str = "profile"
) -> CustomResult:
    """Validates a custom profile under `path` and resolves it over the
    profile it extends. Raises `ProfileError` naming the field."""
    o = _obj(input_, path)
    _only(o, ["id", "extends", *PROFILE_FIELDS], path)
    id_ = _str(o.get("id"), f"{path}.id")
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", id_):
        _fail(f"{path}.id", "lowercase letters, digits and -, at most 32")
    if built_in.canonical(id_) is not None:
        _fail(f"{path}.id", "different from the built-in profiles")
    for_ = o.get("for")
    if (
        not isinstance(for_, str)
        or for_.strip() == ""
        or len(for_.encode("utf-16-le", "surrogatepass")) // 2
        > 120  # JavaScript counts UTF-16 units
        or any(unicodedata.category(c) == "Cc" for c in for_)
    ):
        _fail(f"{path}.for", "one line of text, at most 120 characters")
    ext = o.get("extends")
    base: Profile | None = None
    if ext is not None:
        base = built_in.get(ext)
        if base is None:
            names = [*built_in.ids, *built_in.aliases]
            _fail(f"{path}.extends", f"one of {', '.join(names)}")
    fixed = {"device_storage": "none", "per_person_views": False}
    rest = {k: v for k, v in o.items() if k not in ("id", "extends")}
    merged = _merge(_merge(_to_dict(base) if base else fixed, fixed, path), rest, path)
    return CustomResult(
        id_, _profile(merged, path), ext if isinstance(ext, str) else None
    )


def parse_profiles(input_: object) -> Profiles:
    """Validates the profiles document: the object parsed from
    `profiles.json`, or its JSON text. The runtime reads JSON only.

    An optional top-level `aliases` mapping (alias to id) names a built-in
    profile a second way; it is accepted wherever the id is.
    """
    doc = input_
    if isinstance(input_, str | bytes):
        try:
            doc = json.loads(input_)
        except ValueError as err:
            _fail("document", f"valid JSON ({err})")
    top = _obj(doc, "document")
    profiles = _obj(top.get("profiles"), "profiles")
    parsed = {id_: _profile(v, f"profiles.{id_}") for id_, v in profiles.items()}
    if not parsed:
        _fail("profiles", "a mapping with at least one profile")
    aliases: dict[str, str] = {}
    for alias, target in _obj(top.get("aliases", {}), "aliases").items():
        if alias in parsed:
            _fail(f"aliases.{alias}", "different from the profile ids")
        if not isinstance(target, str) or target not in parsed:
            _fail(f"aliases.{alias}", f"one of {', '.join(parsed)}")
        aliases[alias] = target
    return Profiles(parsed, aliases)


def load_profiles() -> Profiles:
    """Reads and validates the generated `profiles.json`."""
    return parse_profiles(asset("profiles.json").read_text("utf-8"))

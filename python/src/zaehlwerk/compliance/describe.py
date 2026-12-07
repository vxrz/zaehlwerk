"""The compliance description (spec "Compliance description").

Port of `ts/packages/zaehlwerk/src/compliance/describe.ts`. The result is
plain data, the same in every SDK; the JSON text of a case must match
`JSON.stringify` of the TypeScript result byte for byte.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from typing import Any

from .. import __version__
from ..config import ZaehlwerkConfigError, resolve_config

__all__ = ["canonical_json", "describe_configuration", "to_json"]


def _utf16_key(s: str) -> bytes:
    # JavaScript sorts strings by UTF-16 code unit, Python by code point.
    return s.encode("utf-16-be", "surrogatepass")


def _sorted(items: Iterable[str]) -> list[str]:
    return sorted(set(items), key=_utf16_key)


def to_json(value: object) -> str:
    """JSON as `JSON.stringify` writes it: no white space, keys in insertion
    order, non-ASCII characters left as they are.

    Raises `ZaehlwerkConfigError` for text that cannot be encoded as UTF-8
    (a lone surrogate).

    Python and JavaScript write some floats differently: `-0.0`, exponent
    form, `1.0` (JavaScript writes `1`) and integers above 2**53. A
    description never holds one, because configuration validation refuses
    every number that is not an integer within its bounds, and the
    description's numbers come from those or from the profiles.
    """
    text = json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    try:
        text.encode("utf-8")
    except UnicodeEncodeError as err:
        raise ZaehlwerkConfigError(
            "config", "contains text that cannot be encoded as UTF-8 (a lone surrogate)"
        ) from err
    return text


def canonical_json(value: object) -> str:
    """JSON with keys sorted at every level and no white space."""
    if isinstance(value, list | tuple):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, Mapping):
        keys = sorted(value, key=_utf16_key)
        return (
            "{"
            + ",".join(f"{to_json(k)}:{canonical_json(value[k])}" for k in keys)
            + "}"
        )
    return to_json(value)


def _route_text(route: str | re.Pattern[str]) -> str:
    if isinstance(route, str):
        return route
    flags = "i" if route.flags & re.IGNORECASE else ""
    return f"/{route.pattern}/{flags}"


def describe_configuration(config: Mapping[str, Any]) -> dict[str, Any]:
    """Describes what this configuration records, keeps, shows and refuses.

    Validates like startup does and raises `ZaehlwerkConfigError` for a
    configuration it would refuse. `database` may be left out. Opens nothing
    and calls no callback.
    """
    c = resolve_config(config, database_required=False)
    p = c.profile
    country = p.country_allowed and c.country is not None
    referrer = p.referrer_host

    collector_routes: list[str] | str | None
    if c.collector is None:
        collector_routes = None
    elif c.collector.routes is None:
        collector_routes = "any"
    elif callable(c.collector.routes):
        collector_routes = "host_rule"
    else:
        collector_routes = _sorted(c.collector.routes)

    props = {name: _sorted(c.props[name]) for name in sorted(c.props, key=_utf16_key)}
    raw_events: dict[str, int] | str = "day_close"
    if isinstance(p.raw_retention, int):
        raw_events = {"days": c.retention.get("rawDays", p.raw_retention)}

    events: dict[str, Any] = {
        "declared": _sorted([*c.events, *c.props]),
        "props": props,
        "other_names": "recorded_without_props",
        "other_props": "dropped",
    }
    if c.events_without_person:
        events["without_person"] = _sorted(c.events_without_person)

    body: dict[str, Any] = {
        "format": 1,
        "app": c.app,
        "profile": {
            "id": c.profile_id,
            "for": p.for_,
            **({"custom": True} if c.is_custom else {}),
            **({"extends": c.extends} if c.extends is not None else {}),
            "weakening_refused": True,
        },
        "page_views": {
            "name": "route_template",
            "server": "host_rule" if callable(c.views) else c.views,
            "excluded_routes": _sorted(_route_text(r) for r in c.exclude),
            "bots": "excluded",
            "collector": {
                "enabled": c.collector is not None,
                "routes": collector_routes,
                "routes_required": p.collector_routes_required,
                "origins": [] if c.collector is None else _sorted(c.collector.origins),
            },
        },
        "fields": {
            "time": p.time_resolution,
            "kind_and_name": True,
            "props": "allow_listed",
            "visitor_hash": True,
            "referrer_host": referrer,
            # No SDK records utm_source yet, whatever the profile allows; when
            # one does, this and never_recorded follow p.utm_source.
            "utm_source": False,
            "country": country,
            "device_class": True,
        },
        "visitor": {
            "identity": [
                s
                for s in p.visitor_identity
                if s != "user_id" or c.identify is not None
            ],
            "hash": "sha256_daily_salt",
            "hash_kept": p.visitor_hash_kept,
            "salt_kept": "until_day_close",
            "linkable_across_days": False,
            "device_storage": p.device_storage,
        },
        "events": events,
        "retention": {
            "raw_events": raw_events,
            "rollup_hour_months": (
                c.retention.get("rollupHourMonths", p.rollup_hour.retention_months)
                if p.rollup_hour.enabled
                else False
            ),
            "rollup_day_months": (
                c.retention.get("rollupDayMonths", p.rollup_day.retention_months)
                if p.rollup_day.enabled
                else False
            ),
            "access_log": "host",
            "jobs": c.jobs if isinstance(c.jobs, str) else "host_driver",
        },
        "answers": {
            "time_resolution": p.time_resolution,
            "k": {"value": c.k, "default": p.k_default, "min": p.k_min},
            "rows_below_k": "left_out"
            if p.suppressed_rows == "hide"
            else "shown_without_numbers",
            "per_person_views": p.per_person_views,
            "max_period_days": c.max_period_days,
            "visitors_across_days": "visitor_days",
        },
        "access": {
            "authorize": "host_callback",
            "actor": "host_id_or_anonymous",
            "access_log": {
                "enabled": c.access_log,
                "required": p.access_log_required,
                "exportable": c.access_log and p.access_log_exportable,
            },
            "access_log_entry": ["at", "app", "actor", "action", "question", "outcome"],
        },
        "never_recorded": [
            "full_urls",
            "query_strings",
            "ip_addresses",
            "user_agents",
            "visitor_user_ids",
            "cookies_or_device_storage",
            *([] if referrer else ["referrer_host"]),
            "utm_source",
            *([] if country else ["country"]),
        ],
        **({"clock": "host"} if c.now is not None else {}),
    }
    digest = hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()
    return {
        **body,
        "software": {"name": "zaehlwerk", "version": __version__},
        "fingerprint": f"sha256:{digest}",
    }

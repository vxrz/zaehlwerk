"""Configuration validation (spec "Configuration").

Port of the validation half of `ts/packages/zaehlwerk/src/core/config.ts`.
A configuration is a mapping with the spec's setting names (`tablePrefix`,
`eventsWithoutPerson`, ...), so errors name the same setting in every SDK.
Settings that need a database or a framework are validated for their shape
only; the parts that use them arrive with the ingestion and query tasks.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, NoReturn

from .errors import ZaehlwerkError
from .profiles import Profile, ProfileError, Profiles, custom_profile, load_profiles

__all__ = [
    "CONFIG_SETTINGS",
    "ResolvedConfig",
    "ZaehlwerkConfigError",
    "resolve_config",
]

#: Every setting, in the order of the spec's configuration table.
CONFIG_SETTINGS = (
    "profile",
    "database",
    "app",
    "tablePrefix",
    "basePath",
    "maxPeriodDays",
    "k",
    "retention",
    "props",
    "events",
    "eventsWithoutPerson",
    "modules",
    "routes",
    "views",
    "bots",
    "identify",
    "country",
    "trustProxy",
    "collector",
    "jobs",
    "authorize",
    "accessLog",
    "onAccess",
    "onWarning",
    "now",
    "dashboard",
)

#: Largest collector body in bytes (`COLLECT_MAX_BODY_LIMIT` in the TypeScript core).
COLLECT_MAX_BODY_LIMIT = 65_536


class ZaehlwerkConfigError(ZaehlwerkError):
    """Startup refused: `setting` names the offending setting."""

    code = "invalid_config"

    def __init__(self, setting: str, detail: str) -> None:
        super().__init__(f"zaehlwerk: invalid configuration: {setting}: {detail}")
        self.setting = setting


@dataclass(frozen=True)
class ResolvedConfig:
    """The configuration with every default applied."""

    #: The id the host wrote: a built-in id, an alias, or the custom profile's id.
    profile_id: str
    is_custom: bool
    #: For a custom profile: the built-in profile it extends, as written.
    extends: str | None
    profile: Profile
    #: The host's database handle, or None when only describing.
    database: Any
    app: str
    table_prefix: str
    base_path: str
    max_period_days: int
    k: int
    #: `rawDays`, `rollupHourMonths`, `rollupDayMonths` overrides that were given.
    retention: Mapping[str, int]
    props: Mapping[str, list[str]]
    #: Known event names, including `eventsWithoutPerson`.
    events: list[str]
    events_without_person: list[str]
    exclude: list[str | re.Pattern[str]]
    views: str | Callable[..., Any]
    identify: Callable[..., Any] | None
    country: Callable[..., Any] | None
    #: None when the collector is off; else its routes (a list, a callable, or None
    #: for any) and its origins.
    collector: CollectorConfig | None
    jobs: str | object
    access_log: bool
    #: False (ignore `X-Forwarded-For`), a hop count, or a list of proxy addresses.
    trust_proxy: bool | int | list[str]
    on_warning: Callable[..., Any] | None
    now: Callable[..., Any] | None
    dashboard: Mapping[str, Any] = field(default_factory=dict)
    #: `authorize(request, action)` for `"view"`, `"audit"` and `"admin"`;
    #: only the value `True` allows. The default allows nothing.
    authorize: Callable[[Any, str], Any] = lambda _request, _action: False
    #: Called with every access-log entry before the question is answered.
    on_access: Callable[..., Any] | None = None
    #: Route segments that form a module (`modules.depth`).
    modules_depth: int = 1


@dataclass(frozen=True)
class CollectorConfig:
    routes: list[str] | Callable[..., Any] | None
    origins: list[str]
    #: Largest beacon body in bytes; None for the default (1024).
    body_limit: int | None = None
    #: Beacons per client address (or key) and minute; None for the default (60).
    rate_limit: int | None = None
    #: `rateLimitKey(request, ctx)`: a key for the rate limit, or None.
    rate_limit_key: Callable[..., Any] | None = None
    #: Beacons per address and minute when a key is used; None for 10 x the rate.
    rate_limit_per_address: int | None = None


_THEME_KEY = re.compile(r"--zw-[a-z0-9-]+")
_THEME_VALUE = re.compile(r"(?!.*/\*)[^;{}<>\\\"'\x00-\x1f]{1,200}")


def _err(setting: str, detail: str) -> NoReturn:
    raise ZaehlwerkConfigError(setting, detail)


def _is_int(v: object) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _non_empty(v: object) -> bool:
    return isinstance(v, str) and v != ""


def _string_list(v: object, setting: str) -> list[str]:
    if not isinstance(v, list | tuple) or not all(_non_empty(s) for s in v):
        _err(setting, "must be a list of non-empty strings")
    return list(v)


def _one_of(v: object, setting: str, allowed: Sequence[str], fallback: str) -> str:
    if v is None:
        return fallback
    if not isinstance(v, str) or v not in allowed:
        _err(setting, f"must be one of {', '.join(repr(a) for a in allowed)}")
    return v


def _months(v: object, maximum: int, setting: str) -> int | None:
    if v is None:
        return None
    if not _is_int(v) or v < 0:  # type: ignore[operator]
        _err(setting, "must be a non-negative integer")
    assert isinstance(v, int)
    if v > maximum:
        _err(
            setting,
            f"is {v} but the profile allows at most {maximum}; "
            "it can only be shortened",
        )
    return v


def _retention(v: object, profile: Profile) -> dict[str, int]:
    if v is None:
        return {}
    if not isinstance(v, Mapping):
        _err("retention", "must be an object")
    for key in v:
        if key not in ("rollupHourMonths", "rollupDayMonths", "rawDays"):
            _err(f"retention.{key}", "is not a setting")
    out: dict[str, int] = {}
    hour = _months(
        v.get("rollupHourMonths"),
        profile.rollup_hour.retention_months,
        "retention.rollupHourMonths",
    )
    if hour is not None:
        out["rollupHourMonths"] = hour
    day = _months(
        v.get("rollupDayMonths"),
        profile.rollup_day.retention_months,
        "retention.rollupDayMonths",
    )
    if day is not None:
        out["rollupDayMonths"] = day
    if v.get("rawDays") is not None:
        if profile.raw_retention == "day_close":
            _err(
                "retention.rawDays", "the profile keeps raw events only until day close"
            )
        assert isinstance(profile.raw_retention, int)
        raw = _months(v["rawDays"], profile.raw_retention, "retention.rawDays")
        if raw is not None:
            out["rawDays"] = raw
    return out


def _base_path(v: object) -> str:
    if v is None:
        return "/zw"
    if (
        not isinstance(v, str)
        or not re.fullmatch(r"/[A-Za-z0-9._~\-/]*", v)
        or "//" in v
    ):
        _err("basePath", "must be a path such as /zw (letters, digits, . _ ~ - and /)")
    trimmed = v.rstrip("/")
    return trimmed or "/"


def _trust_proxy(v: object) -> bool | int | list[str]:
    if v is None or v is False:
        return False
    if _is_int(v):
        assert isinstance(v, int)
        if not 1 <= v <= 16:
            _err("trustProxy", "a hop count must be 1 to 16")
        return v
    if isinstance(v, list | tuple):
        return _string_list(v, "trustProxy")
    _err("trustProxy", "must be false, a hop count or a list of proxy addresses")


def _collector(v: object, profile: Profile) -> CollectorConfig | None:
    if v is None or v is False:
        return None
    if v is not True and not isinstance(v, Mapping):
        _err("collector", "must be true, false or an object")
    c: Mapping[str, Any] = {} if v is True else v
    known = (
        "routes",
        "origins",
        "bodyLimit",
        "rateLimit",
        "rateLimitKey",
        "rateLimitPerAddress",
    )
    for key in c:
        if key not in known:
            _err(f"collector.{key}", "is not a setting")
    routes: list[str] | Callable[..., Any] | None = None
    if c.get("routes") is not None:
        r = c["routes"]
        routes = r if callable(r) else _string_list(r, "collector.routes")
    if profile.collector_routes_required and routes is None:
        _err(
            "collector",
            "this profile accepts the collector only with collector.routes, "
            "the allow-list of routes",
        )
    origins = (
        _string_list(c["origins"], "collector.origins")
        if c.get("origins") is not None
        else []
    )
    for key in ("bodyLimit", "rateLimit", "rateLimitPerAddress"):
        n = c.get(key)
        if n is not None and (not _is_int(n) or n < 1):
            _err(f"collector.{key}", "must be a positive integer")
    if c.get("rateLimitKey") is not None and not callable(c["rateLimitKey"]):
        _err("collector.rateLimitKey", "must be a function")
    body = c.get("bodyLimit")
    if body is not None and body > COLLECT_MAX_BODY_LIMIT:
        _err("collector.bodyLimit", f"must be at most {COLLECT_MAX_BODY_LIMIT}")
    return CollectorConfig(
        routes,
        origins,
        body_limit=body,
        rate_limit=c.get("rateLimit"),
        rate_limit_key=c.get("rateLimitKey"),
        rate_limit_per_address=c.get("rateLimitPerAddress"),
    )


def _resolve_profile(
    v: object, built_in: Profiles
) -> tuple[str, Profile, bool, str | None]:
    """A built-in id or alias, or a custom profile resolved over its base."""
    if not isinstance(v, Mapping):
        profile = built_in.get(v)
        if profile is None or not isinstance(v, str):
            names = ", ".join([*built_in.ids, *built_in.aliases])
            _err("profile", f"must be one of {names}, or a custom profile")
        return v, profile, False, None
    try:
        c = custom_profile(dict(v), built_in)
    except ProfileError as err:
        raise ZaehlwerkConfigError(err.path, f"must be {err.expected}") from err
    return c.id, c.profile, True, c.extends


def resolve_config(input_: object, *, database_required: bool = True) -> ResolvedConfig:
    """Validates the host's configuration against the spec's table and the
    profile. Raises `ZaehlwerkConfigError` naming the first bad setting."""
    if not isinstance(input_, Mapping):
        _err("config", "must be an object")
    cfg: Mapping[str, Any] = input_
    for key in cfg:
        if key not in CONFIG_SETTINGS:
            _err(str(key), "is not a setting")

    id_, profile, is_custom, extends = _resolve_profile(
        cfg.get("profile"), load_profiles()
    )

    if database_required and cfg.get("database") is None:
        _err("database", "is required")

    app = cfg.get("app")
    if app is None:
        app = "default"
    if not _non_empty(app) or len(app.encode("utf-16-le", "surrogatepass")) // 2 > 64:
        _err("app", "must be a string of 1 to 64 characters")

    prefix = "zw_" if cfg.get("tablePrefix") is None else cfg["tablePrefix"]
    if not isinstance(prefix, str) or not re.fullmatch(r"[a-z0-9_]{1,16}", prefix):
        _err("tablePrefix", "must match [a-z0-9_]{1,16}")

    k = profile.k_default if cfg.get("k") is None else cfg["k"]
    if not _is_int(k) or k < profile.k_min:
        _err("k", f"must be an integer of at least {profile.k_min} under {id_}")

    max_period = 366 if cfg.get("maxPeriodDays") is None else cfg["maxPeriodDays"]
    if not _is_int(max_period) or max_period < 1:
        _err("maxPeriodDays", "must be a positive integer")

    props: dict[str, list[str]] = {}
    if cfg.get("props") is not None:
        if not isinstance(cfg["props"], Mapping):
            _err("props", "must map event names to lists of keys")
        for name, keys in cfg["props"].items():
            if name == "":
                _err("props", "an event name is empty")
            props[name] = _string_list(keys, f"props.{name}")
    known = [] if cfg.get("events") is None else _string_list(cfg["events"], "events")
    without = (
        []
        if cfg.get("eventsWithoutPerson") is None
        else _string_list(cfg["eventsWithoutPerson"], "eventsWithoutPerson")
    )
    if without and not profile.events_without_person_allowed:
        _err("eventsWithoutPerson", f"{id_} does not allow events without a person")
    if any(n.startswith("/") for n in without):
        _err(
            "eventsWithoutPerson",
            "a name starting with / is a route, and a view always has a person",
        )
    events = list(dict.fromkeys([*known, *without]))

    modules_depth = 1
    if cfg.get("modules") is not None:
        m = cfg["modules"]
        d = m.get("depth") if isinstance(m, Mapping) else None
        if not _is_int(d) or not 1 <= d <= 8:  # type: ignore[operator]
            _err("modules.depth", "must be an integer from 1 to 8")
        modules_depth = int(d)  # type: ignore[arg-type]

    exclude: list[str | re.Pattern[str]] = []
    if cfg.get("routes") is not None:
        r = cfg["routes"]
        if not isinstance(r, Mapping):
            _err("routes", "must be an object such as { exclude: [...] }")
        for key in r:
            if key != "exclude":
                _err(f"routes.{key}", "is not a setting")
        ex = r.get("exclude") or []
        if not isinstance(ex, list | tuple) or not all(
            _non_empty(p) or isinstance(p, re.Pattern) for p in ex
        ):
            _err(
                "routes.exclude",
                "must be a list of templates, prefixes ending in * "
                "or regular expressions",
            )
        exclude = list(ex)

    views: str | Callable[..., Any] = (
        cfg["views"]
        if callable(cfg.get("views"))
        else _one_of(cfg.get("views"), "views", ["html", "all", "none"], "html")
    )
    if (
        _one_of(cfg.get("bots"), "bots", ["exclude", "separate"], "exclude")
        == "separate"
    ):
        _err("bots", "'separate' is not available yet")

    identify = cfg.get("identify")
    if identify is not None:
        if not callable(identify):
            _err("identify", "must be a function (request) => userId")
        if "user_id" not in profile.visitor_identity:
            _err("identify", f"{id_} uses no user ids")
    country = cfg.get("country")
    if country is not None:
        if not callable(country):
            _err("country", "must be a lookup function (ip) => country code")
        if not profile.country_allowed:
            _err("country", f"{id_} keeps no country")

    jobs = cfg.get("jobs")
    if jobs is not None and not isinstance(jobs, str):
        if not callable(getattr(jobs, "bind", None)):
            _err(
                "jobs",
                "must be 'auto', 'manual' or a jobs driver such as laufzettel(lz)",
            )
    else:
        jobs = _one_of(jobs, "jobs", ["auto", "manual"], "auto")

    if cfg.get("authorize") is not None and not callable(cfg["authorize"]):
        _err("authorize", "must be a function (request, action) => boolean")

    access_log = (
        profile.access_log_enabled if cfg.get("accessLog") is None else cfg["accessLog"]
    )
    if not isinstance(access_log, bool):
        _err("accessLog", "must be true or false")
    if not access_log and profile.access_log_required:
        _err("accessLog", f"{id_} requires the access log")
    for key in ("onAccess", "onWarning", "now"):
        if cfg.get(key) is not None and not callable(cfg[key]):
            _err(key, "must be a function")

    dashboard = _dashboard(cfg.get("dashboard"))
    trust_proxy = _trust_proxy(cfg.get("trustProxy"))

    return ResolvedConfig(
        profile_id=id_,
        is_custom=is_custom,
        extends=extends,
        profile=profile,
        database=cfg.get("database"),
        app=app,
        table_prefix=prefix,
        base_path=_base_path(cfg.get("basePath")),
        max_period_days=max_period,
        k=k,
        retention=_retention(cfg.get("retention"), profile),
        props=props,
        events=events,
        events_without_person=list(dict.fromkeys(without)),
        exclude=exclude,
        views=views,
        identify=identify,
        country=country,
        collector=_collector(cfg.get("collector"), profile),
        jobs=jobs,
        access_log=access_log,
        trust_proxy=trust_proxy,
        on_warning=cfg.get("onWarning"),
        on_access=cfg.get("onAccess"),
        now=cfg.get("now"),
        dashboard=dashboard,
        authorize=cfg.get("authorize") or (lambda _request, _action: False),
        modules_depth=modules_depth,
    )


def _dashboard(v: object) -> Mapping[str, Any]:
    if v is None:
        return {}
    if not isinstance(v, Mapping):
        _err("dashboard", "must be an object")
    for key in v:
        if key not in ("title", "locale", "theme"):
            _err(f"dashboard.{key}", "is not a setting")
    _one_of(v.get("locale"), "dashboard.locale", ["de", "en"], "en")
    title, theme = v.get("title"), v.get("theme")
    if title is not None and (
        not isinstance(title, str)
        or title.strip() == ""
        or len(title.encode("utf-16-le", "surrogatepass")) // 2 > 200
    ):
        _err("dashboard.title", "must be a non-empty string of at most 200 characters")
    if theme is not None:
        if not isinstance(theme, Mapping):
            _err("dashboard.theme", "must be an object")
        for key, value in theme.items():
            if not _THEME_KEY.fullmatch(key):
                _err(f"dashboard.theme.{key}", "is not a --zw- custom property name")
            if not isinstance(value, str) or not _THEME_VALUE.fullmatch(value):
                _err(
                    f"dashboard.theme.{key}",
                    "must be a CSS value of at most 200 characters without "
                    "; { } < > \\ /* quotes or control characters",
                )
    return v

import re
from typing import Any

import pytest

from zaehlwerk import ZaehlwerkConfigError, resolve_config
from zaehlwerk.config import CONFIG_SETTINGS

SPEC = (__import__("pathlib").Path(__file__).parents[2] / "spec" / "SPEC.md").read_text(
    "utf-8"
)


def fn(*_: object) -> None:
    return None


def refused(config: dict[str, Any], setting: str, text: str | None = None) -> None:
    with pytest.raises(
        ZaehlwerkConfigError, match=None if text is None else re.escape(text)
    ) as e:
        resolve_config({"profile": "product", "database": object(), **config})
    assert e.value.setting == setting


def test_defaults_come_from_the_profile() -> None:
    c = resolve_config({"profile": "product", "database": object()})
    assert (c.app, c.table_prefix, c.base_path, c.max_period_days) == (
        "default",
        "zw_",
        "/zw",
        366,
    )
    assert c.k == c.profile.k_default
    assert c.collector is None and c.jobs == "auto" and c.views == "html"


def test_every_setting_is_in_the_spec_table() -> None:
    for name in CONFIG_SETTINGS:
        assert f"`{name}`" in SPEC


@pytest.mark.parametrize(
    ("config", "setting"),
    [
        ({"nope": 1}, "nope"),
        ({"database": None}, "database"),
        ({"app": ""}, "app"),
        ({"app": "x" * 65}, "app"),
        ({"tablePrefix": "Zw"}, "tablePrefix"),
        ({"k": 0}, "k"),
        ({"k": True}, "k"),
        ({"maxPeriodDays": 0}, "maxPeriodDays"),
        ({"props": {"a": [""]}}, "props.a"),
        ({"events": "a"}, "events"),
        ({"eventsWithoutPerson": ["/a"]}, "eventsWithoutPerson"),
        ({"modules": {"depth": 9}}, "modules.depth"),
        ({"routes": {"nope": 1}}, "routes.nope"),
        ({"routes": {"exclude": [1]}}, "routes.exclude"),
        ({"views": "some"}, "views"),
        ({"bots": "separate"}, "bots"),
        ({"identify": 1}, "identify"),
        ({"country": 1}, "country"),
        ({"trustProxy": 17}, "trustProxy"),
        ({"collector": 3}, "collector"),
        ({"collector": {"bodyLimit": 10**9}}, "collector.bodyLimit"),
        ({"collector": {"nope": 1}}, "collector.nope"),
        ({"jobs": "later"}, "jobs"),
        ({"jobs": object()}, "jobs"),
        ({"authorize": "yes"}, "authorize"),
        ({"accessLog": "yes"}, "accessLog"),
        ({"now": 5}, "now"),
        ({"retention": {"rawDays": 10**6}}, "retention.rawDays"),
        ({"retention": {"nope": 1}}, "retention.nope"),
        ({"dashboard": {"theme": {"x": "red"}}}, "dashboard.theme.x"),
        ({"dashboard": {"theme": {"--zw-a": "red;"}}}, "dashboard.theme.--zw-a"),
        ({"dashboard": {"title": " "}}, "dashboard.title"),
    ],
)
def test_bad_settings_are_named(config: dict[str, Any], setting: str) -> None:
    refused(config, setting)


def test_the_profile_bounds_settings() -> None:
    refused(
        {"profile": "internal-betrvg", "accessLog": False},
        "accessLog",
        "requires the access log",
    )
    refused(
        {"profile": "internal-betrvg", "country": fn}, "country", "keeps no country"
    )
    refused(
        {"profile": "internal-betrvg", "collector": True},
        "collector",
        "collector.routes",
    )
    refused({"profile": "public-site", "identify": fn}, "identify", "uses no user ids")


def test_accepts_valid_values() -> None:
    c = resolve_config(
        {
            "profile": "product",
            "database": object(),
            "basePath": "/api/zw/",
            "events": ["a"],
            "props": {"b": ["x"]},
            "routes": {"exclude": ["/health", re.compile("^/x")]},
            "collector": {"routes": ["/"], "origins": ["https://a.example"]},
            "dashboard": {"theme": {"--zw-accent": "#123456"}, "locale": "de"},
            "trustProxy": ["192.0.2.1"],
        }
    )
    assert c.base_path == "/api/zw" and c.events == ["a"]
    assert c.collector is not None and c.collector.origins == ["https://a.example"]

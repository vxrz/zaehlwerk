import copy
import json
from typing import Any

import pytest

from zaehlwerk import (
    ProfileError,
    ZaehlwerkConfigError,
    ZaehlwerkError,
    describe_configuration,
    load_profiles,
    render_compliance,
)
from zaehlwerk._resources import asset
from zaehlwerk.profiles import custom_profile, parse_profiles


def raw() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(asset("profiles.json").read_text("utf-8"))
    return data


def test_loads_the_generated_profiles() -> None:
    profiles = load_profiles()
    assert {"public-site", "product"} <= set(profiles.ids)
    product = profiles.profiles["product"]
    assert product.k_default >= product.k_min >= 1
    assert product.per_person_views is False


def test_parse_accepts_json_text_and_names_a_bad_document() -> None:
    assert parse_profiles(json.dumps(raw())).ids == load_profiles().ids
    with pytest.raises(ProfileError, match="document must be valid JSON"):
        parse_profiles("{")
    with pytest.raises(ProfileError, match="profiles must be a mapping"):
        parse_profiles({})


@pytest.mark.parametrize(
    ("edit", "path"),
    [
        (lambda p: p.update(per_person_views=True), "per_person_views"),
        (lambda p: p["k"].update(min=0), "k.min"),
        (lambda p: p["k"].update({"default": 0, "min": 1}), "k.default"),
        (lambda p: p["rollups"]["day"].update(enabled=False), "rollups.day.enabled"),
        (
            lambda p: (
                p.update(raw_retention="day_close", time_resolution="hour")
                or p["rollups"]["hour"].update(enabled=True)
            ),
            "rollups.hour.enabled",
        ),
        (
            lambda p: p["visitor"].update(identity=["ip_ua", "ip_ua"]),
            "visitor.identity",
        ),
        (
            lambda p: p["country"].update({"allowed": False, "default": True}),
            "country.default",
        ),
        (
            lambda p: p["access_log"].update({"enabled": False, "required": True}),
            "access_log.enabled",
        ),
        (lambda p: p.update(typo=1), "typo"),
        (lambda p: p.update(device_storage="cookie"), "device_storage"),
    ],
)
def test_consistency_rules_name_the_field(edit: Any, path: str) -> None:
    doc = raw()
    edit(doc["profiles"]["product"])
    with pytest.raises(ProfileError) as e:
        parse_profiles(doc)
    assert e.value.path == f"profiles.product.{path}"
    assert str(e.value).startswith("profiles: ")


def custom(**fields: Any) -> dict[str, Any]:
    return {
        "id": "small-team",
        "for": "A team of eight",
        "extends": "product",
        **fields,
    }


def test_custom_profile_merges_over_its_base() -> None:
    built_in = load_profiles()
    c = custom_profile(custom(k={"default": 7}), built_in)
    base = built_in.profiles["product"]
    assert (c.id, c.extends) == ("small-team", "product")
    assert c.profile.k_default == 7 and c.profile.k_min == base.k_min
    assert c.profile.rollup_day == base.rollup_day


def test_custom_profile_without_extends_needs_every_field() -> None:
    with pytest.raises(ProfileError, match="profile.visitor must be a mapping"):
        custom_profile({"id": "x", "for": "y"}, load_profiles())


@pytest.mark.parametrize(
    ("bad", "path"),
    [
        ({"id": "Product"}, "profile.id"),
        ({"id": "product"}, "profile.id"),
        ({"for": "a\nb"}, "profile.for"),
        ({"for": "x" * 121}, "profile.for"),
        ({"extends": "nope"}, "profile.extends"),
        ({"per_person_views": True}, "profile.per_person_views"),
        ({"device_storage": "cookie"}, "profile.device_storage"),
        ({"k": {"typo": 1}}, "profile.k.typo"),
        ({"__proto__": {}}, "profile.__proto__"),
    ],
)
def test_custom_profile_refusals(bad: dict[str, Any], path: str) -> None:
    with pytest.raises(ProfileError) as e:
        custom_profile(custom(**bad), load_profiles())
    assert e.value.path == path


def test_a_config_error_names_the_setting() -> None:
    with pytest.raises(ZaehlwerkConfigError) as e:
        describe_configuration({"profile": custom(k={"default": 0, "min": 0})})
    assert e.value.setting == "profile.k.min"
    with pytest.raises(ZaehlwerkConfigError, match="profile: must be one of"):
        describe_configuration({"profile": "nope"})


# Aliases (decision 0011): the same profile under a second name.


def with_alias() -> dict[str, Any]:
    doc = copy.deepcopy(raw())
    doc["aliases"] = {"staff": "product"}
    return doc


def test_an_alias_is_accepted_where_an_id_is(monkeypatch: pytest.MonkeyPatch) -> None:
    profiles = parse_profiles(with_alias())
    assert profiles.aliases == {"staff": "product"}
    assert profiles.get("staff") is profiles.profiles["product"]
    assert profiles.canonical("nope") is None
    monkeypatch.setattr("zaehlwerk.config.load_profiles", lambda: profiles)

    d = describe_configuration({"profile": "staff"})
    assert d["profile"]["id"] == "staff"  # the name the host wrote
    assert d["profile"]["for"] == profiles.profiles["product"].for_
    same = describe_configuration({"profile": "product"})
    assert d["answers"] == same["answers"] and d["retention"] == same["retention"]

    c = describe_configuration({"profile": custom(extends="staff")})
    assert c["profile"]["extends"] == "staff"
    assert "`staff`" in render_compliance(c, locale="de")
    with pytest.raises(ProfileError, match="profile.id must be different"):
        custom_profile(custom(id="staff"), profiles)


def test_a_bad_alias_is_refused() -> None:
    doc = raw()
    doc["aliases"] = {"x": "missing"}
    with pytest.raises(ProfileError, match=r"aliases\.x"):
        parse_profiles(doc)
    doc["aliases"] = {"product": "public-site"}
    with pytest.raises(ProfileError, match=r"aliases\.product"):
        parse_profiles(doc)


def test_errors_share_a_base_class() -> None:
    assert issubclass(ProfileError, ZaehlwerkError)
    assert issubclass(ZaehlwerkConfigError, ZaehlwerkError)
    with pytest.raises(ZaehlwerkError):
        parse_profiles({})
    with pytest.raises(ZaehlwerkError):
        describe_configuration({"profile": "nope"})

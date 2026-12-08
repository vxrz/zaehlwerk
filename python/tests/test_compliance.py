import json
import re
from pathlib import Path
from typing import Any

import pytest

from zaehlwerk import (
    ComplianceLocale,
    ZaehlwerkConfigError,
    __version__,
    canonical_json,
    describe_configuration,
    render_compliance,
)
from zaehlwerk.compliance import to_json

ROOT = Path(__file__).parents[2]
CASES = sorted((ROOT / "spec" / "compliance").glob("*.json"))
SNAPSHOTS = (
    ROOT / "ts" / "packages" / "zaehlwerk" / "src" / "compliance" / "__snapshots__"
)
LOCALES: list[ComplianceLocale] = ["en", "de"]


def never_called(*_: object) -> None:
    raise AssertionError("a host function was called")


def live(v: Any) -> Any:
    """Replaces the cases' "<function>" with a function."""
    if v == "<function>":
        return never_called
    if isinstance(v, list):
        return [live(x) for x in v]
    if isinstance(v, dict):
        return {k: live(x) for k, x in v.items()}
    return v


def case(name: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(
        (ROOT / "spec" / "compliance" / name).read_text("utf-8")
    )
    return live(data["config"])  # type: ignore[no-any-return]


def pinned(config: dict[str, Any]) -> dict[str, Any]:
    d = describe_configuration(config)
    return {**d, "software": {**d["software"], "version": "0.0.0-test"}}


@pytest.mark.parametrize("path", CASES, ids=lambda p: p.name)
def test_case_matches_byte_for_byte(path: Path) -> None:
    data = json.loads(path.read_text("utf-8"))
    d = describe_configuration(live(data["config"]))
    assert d["software"] == {"name": "zaehlwerk", "version": __version__}
    d.pop("software")
    assert to_json(d) == to_json(data["description"])


def test_cases_cover_every_built_in_profile_and_a_custom_one() -> None:
    configs = [json.loads(p.read_text("utf-8"))["config"]["profile"] for p in CASES]
    assert {c for c in configs if isinstance(c, str)} >= {"public-site", "product"}
    assert any(isinstance(c, dict) for c in configs)


def test_describe_is_independent_of_key_order() -> None:
    config = case("steward.internal-betrvg.json")
    reversed_ = dict(reversed(list(config.items())))
    assert describe_configuration(reversed_) == describe_configuration(config)


def test_canonical_json_sorts_keys_and_keeps_text() -> None:
    assert canonical_json({"b": [1, True, None], "a": {"é": 'ü\u2028"', "1": 2}}) == (
        '{"a":{"1":2,"é":"ü\u2028\\""},"b":[1,true,null]}'
    )
    # JavaScript sorts by UTF-16 unit: U+FF5E (BMP) after U+1F600 (surrogate D83D).
    assert (
        canonical_json({"\uff5e": 1, "\U0001f600": 2}) == '{"\U0001f600":2,"\uff5e":1}'
    )
    assert to_json("\x1f\x7f") == '"\\u001f\x7f"'


def test_rejects_what_startup_rejects() -> None:
    with pytest.raises(
        ZaehlwerkConfigError, match="k: must be an integer of at least 5"
    ):
        describe_configuration({"profile": "internal-betrvg", "k": 1})
    with pytest.raises(ZaehlwerkConfigError, match="profile.k.default") as e:
        describe_configuration(
            {
                "profile": {
                    "id": "x",
                    "for": "y",
                    "extends": "product",
                    "k": {"default": 0},
                }
            }
        )
    assert e.value.setting == "profile.k.default"
    assert e.value.code == "invalid_config"


def test_host_functions_are_never_called() -> None:
    d = describe_configuration(
        {
            "profile": "product",
            "identify": never_called,
            "now": never_called,
            "views": never_called,
        }
    )
    assert d["page_views"]["server"] == "host_rule"
    assert d["clock"] == "host"
    assert "user_id" in d["visitor"]["identity"]


# ---------------------------------------------------------------- annex


def snapshot(name: str) -> str:
    return (SNAPSHOTS / name).read_text("utf-8")


SNAPSHOT_CASES: list[tuple[str, dict[str, Any]]] = [
    (
        "without-person.internal-betrvg",
        {
            **case("steward.internal-betrvg.json"),
            "eventsWithoutPerson": ["monitor.check_ran"],
        },
    ),
    # The TypeScript test uses the profile alone, without the case's app and events.
    ("custom.small-team", {"profile": case("custom.small-team.json")["profile"]}),
    ("steward.internal-betrvg", case("steward.internal-betrvg.json")),
]


@pytest.mark.parametrize("locale", LOCALES)
@pytest.mark.parametrize(
    ("name", "config"), SNAPSHOT_CASES, ids=[n for n, _ in SNAPSHOT_CASES]
)
def test_annex_equals_the_typescript_snapshot(
    name: str, config: dict[str, Any], locale: ComplianceLocale
) -> None:
    assert render_compliance(pinned(config), locale=locale) == snapshot(
        f"{name}.{locale}.md"
    )


def test_annex_snapshots_with_overrides() -> None:
    config = {
        "profile": "product",
        "app": "shop",
        "k": 10,
        "retention": {"rawDays": 1, "rollupHourMonths": 1, "rollupDayMonths": 12},
        "identify": never_called,
        "country": never_called,
        "jobs": "manual",
        "collector": {"routes": []},
    }
    md = render_compliance(pinned(config), locale="de")
    assert md == snapshot("overrides.product.de.md")
    assert "für keine Route" in md
    pub = render_compliance(
        pinned({"profile": "public-site", "collector": True}), locale="en"
    )
    assert pub == snapshot("defaults.public-site.en.md")


def headings(md: str) -> list[str]:
    return [
        re.sub(r"^#+ ", "", line) for line in md.split("\n") if line.startswith("#")
    ]


@pytest.mark.parametrize("locale", LOCALES)
def test_same_headings_for_every_profile(locale: ComplianceLocale) -> None:
    all_ = [
        headings(
            render_compliance(
                describe_configuration({"profile": p, "accessLog": True}), locale=locale
            )
        )
        for p in ("public-site", "product", "internal-betrvg")
    ]
    assert len(all_[0]) == 8
    assert all(h == all_[0] for h in all_)


def test_events_without_person_are_marked_only_when_declared() -> None:
    plain = render_compliance(
        describe_configuration(case("steward.internal-betrvg.json")), locale="en"
    )
    assert "no person behind" not in plain
    config = {**case("without-person.product.json")}
    md = render_compliance(describe_configuration(config), locale="de")
    assert "ohne Person dahinter" in md


def test_unknown_locale_is_refused() -> None:
    with pytest.raises(ValueError, match="locale"):
        render_compliance(describe_configuration({"profile": "product"}), locale="fr")  # type: ignore[arg-type]


def test_a_lone_surrogate_is_a_config_error_not_a_unicode_error() -> None:
    with pytest.raises(ZaehlwerkConfigError, match="UTF-8"):
        to_json("\ud800")
    with pytest.raises(ZaehlwerkConfigError, match="UTF-8"):
        describe_configuration({"profile": "product", "app": "a\ud800"})

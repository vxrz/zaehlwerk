import json
import tomllib
from pathlib import Path

import pytest

import zaehlwerk
from zaehlwerk._resources import asset


def test_version_matches_pyproject() -> None:
    pyproject = Path(__file__).parents[1] / "pyproject.toml"
    project = tomllib.loads(pyproject.read_text("utf-8"))["project"]
    assert zaehlwerk.__version__ == project["version"]


def test_profiles_are_generated_from_the_spec() -> None:
    profiles = json.loads(asset("profiles.json").read_text("utf-8"))
    # Only ids that keep their name: internal-betrvg is being renamed to
    # workforce (#106), and this test must pass before and after.
    assert {"public-site", "product"} <= set(profiles["profiles"])


def test_migrations_and_dashboard_are_present() -> None:
    for dialect in ("sqlite", "postgres"):
        assert asset(f"schema/{dialect}/0001_zw_init.sql").read_text("utf-8")
    assert asset("zaehlwerk-dashboard.js").read_text("utf-8")


def test_a_missing_file_names_the_script() -> None:
    with pytest.raises(FileNotFoundError, match="sdk-assets.sh"):
        asset("missing.json")

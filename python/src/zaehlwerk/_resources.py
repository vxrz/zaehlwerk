"""Files generated from spec/ and the dashboard (decision 0010).

scripts/sdk-assets.sh writes them into the `_assets` directory; the
wheel includes them. They are not committed.
"""

from importlib.resources import files
from importlib.resources.abc import Traversable


def asset(name: str) -> Traversable:
    """Return a generated file by its path inside `_assets`, such as
    `profiles.json` or `schema/sqlite/0001_zw_init.sql`."""
    path = files("zaehlwerk").joinpath("_assets", *name.split("/"))
    if not path.is_file():
        raise FileNotFoundError(
            f"zaehlwerk: generated file {name!r} is missing; run scripts/sdk-assets.sh"
        )
    return path


def asset_names(directory: str) -> list[str]:
    """The sorted file names inside a generated directory such as
    `schema/sqlite`."""
    path = files("zaehlwerk").joinpath("_assets", *directory.split("/"))
    if not path.is_dir():
        raise FileNotFoundError(
            f"zaehlwerk: generated directory {directory!r} is missing; "
            "run scripts/sdk-assets.sh"
        )
    return sorted(p.name for p in path.iterdir() if p.is_file())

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

"""Checks the built Python sdist and wheel (called by scripts/python-dist.sh).

Standard library only. The wheel must carry the generated files and the
licence, declare no required dependency, expose the optional extras and
work in a clean environment; the sdist must carry what the wheel is built
from.
"""

from __future__ import annotations

import email
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

EXTRAS = {"postgres", "fastapi", "starlette", "django", "flask"}
ASSETS = [
    "profiles.json",
    "zaehlwerk-dashboard.js",
    "schema/sqlite/0001_zw_init.sql",
    "schema/postgres/0001_zw_init.sql",
]
MODULES = [
    "__init__.py",
    "py.typed",
    "starlette.py",
    "django.py",
    "flask.py",
    "http/gateway.py",
]


def fail(message: str) -> None:
    print(f"python-dist: {message}", file=sys.stderr)
    sys.exit(1)


def main(out: Path) -> None:
    wheels = sorted(out.glob("*.whl"))
    sdists = sorted(out.glob("*.tar.gz"))
    if len(wheels) != 1 or len(sdists) != 1:
        fail(f"expected one wheel and one sdist in {out}, found {wheels} {sdists}")
    wheel, sdist = wheels[0], sdists[0]

    with zipfile.ZipFile(wheel) as z:
        names = set(z.namelist())
        for rel in MODULES:
            if f"zaehlwerk/{rel}" not in names:
                fail(f"{wheel.name} lacks zaehlwerk/{rel}")
        for rel in ASSETS:
            if f"zaehlwerk/_assets/{rel}" not in names:
                fail(f"{wheel.name} lacks the generated file {rel}")
        stray = [n for n in names if n.startswith(("tests/", "scripts/", "ts/"))]
        if stray:
            fail(f"{wheel.name} carries files that are not part of the package: {stray}")
        meta_name = next(n for n in names if n.endswith(".dist-info/METADATA"))
        if not any(n.endswith("licenses/LICENSE") for n in names):
            fail(f"{wheel.name} lacks the licence file")
        meta = email.message_from_bytes(z.read(meta_name))

    required = [r for r in meta.get_all("Requires-Dist") or [] if "extra ==" not in r]
    if required:
        fail(f"required dependencies are not allowed (decision 0010): {required}")
    extras = set(meta.get_all("Provides-Extra") or [])
    if extras != EXTRAS:
        fail(f"extras are {sorted(extras)}, expected {sorted(EXTRAS)}")
    if meta["License-Expression"] != "Apache-2.0":
        fail(f"license is {meta['License-Expression']!r}")

    with tarfile.open(sdist) as t:
        members = {m.name.split("/", 1)[1] for m in t.getmembers() if "/" in m.name}
    for rel in ["pyproject.toml", "LICENSE", "README.md"]:
        if rel not in members:
            fail(f"{sdist.name} lacks {rel}")
    for rel in ASSETS:
        if f"src/zaehlwerk/_assets/{rel}" not in members:
            fail(f"{sdist.name} lacks the generated file {rel}")

    # The wheel in a clean environment, with no framework installed: the
    # package works, serves the bundled dashboard, and an adapter says what
    # to install.
    probe = (
        "import sqlite3\n"
        "from zaehlwerk import Zaehlwerk\n"
        "zw = Zaehlwerk({'profile': 'product', 'app': 'probe', 'jobs': 'manual',\n"
        "  'database': sqlite3.connect(':memory:', check_same_thread=False)})\n"
        "assert zw.handle('GET', '/zw/dashboard.js').status == 200\n"
        "assert zw.handle('GET', '/zw/').status == 200\n"
        "zw.close()\n"
        "try:\n"
        "    import zaehlwerk.flask as f; f.init_app(object(), zw)\n"
        "except ImportError as e:\n"
        "    assert \"zaehlwerk[flask]\" in str(e), e\n"
        "else:\n"
        "    raise SystemExit('the Flask adapter did not need Flask')\n"
    )
    run = subprocess.run(
        ["uv", "run", "--quiet", "--isolated", "--no-project",
         "--with", str(wheel), "python", "-I", "-c", probe],
        capture_output=True,
        text=True,
    )
    if run.returncode != 0:
        fail(f"the wheel does not work in a clean environment:\n{run.stdout}{run.stderr}")
    print(f"python-dist: {wheel.name} and {sdist.name} are complete")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        fail("usage: python-dist-check.py <dist-dir>")
    main(Path(sys.argv[1]))

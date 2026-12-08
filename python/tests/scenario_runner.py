"""Runs the conformance scenarios of `spec/scenarios` (format: its README
and `scenario.schema.json`) through the Python core.

Port of `ts/packages/zaehlwerk/src/scenarios/harness.fixture.ts`. It runs every
step: `view` (through `record`), `track`, `collect` (a beacon through
`handle`), `run` (through `run_jobs`), `query` (through `ask`), `configure`,
`scan` and `expect` of tables, warnings and `meta` (the `/api/v1/meta`
answer). Work the jobs start in the background (the overdue check) is
awaited after every step, as the TypeScript harness does.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml

from zaehlwerk import (
    RecordInput,
    RequestContext,
    Zaehlwerk,
    ZaehlwerkConfigError,
    load_profiles,
)
from zaehlwerk.profiles import custom_profile

SCENARIOS = Path(__file__).resolve().parents[2] / "spec" / "scenarios"

Row = dict[str, Any]

_CONFIG_KEYS = {
    "app",
    "k",
    "jobs",
    "views",
    "collector",
    "props",
    "modules",
    "events_without_person",
}
_STEP_KEYS = {
    "at",
    "ip",
    "user_agent",
    "user_id",
    "as_users",
    "expect",
    "view",
    "track",
    "collect",
    "run",
    "query",
    "scan",
    "configure",
}
_ACTIONS = ["view", "track", "collect", "run", "query", "scan", "configure"]
_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$")
_DEFAULT_START = "2026-12-01T00:00:00Z"
_USER_KEY = "zwScenarioUser"


class ScenarioFailure(Exception):
    """A failed check. `kind` names what failed (`tables:zw_events`, `scan`,
    `warnings`, `configure`, ...); `step` is the 1-based step."""

    def __init__(self, kind: str, message: str) -> None:
        super().__init__(message)
        self.kind = kind
        self.step = 0


class _Loader(yaml.SafeLoader):  # type: ignore[misc]
    """YAML with JSON's booleans only: `no`, `on` and `y` stay strings."""


_Loader.yaml_implicit_resolvers = {
    k: [(tag, rx) for tag, rx in v if tag != "tag:yaml.org,2002:bool"]
    for k, v in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
_Loader.add_implicit_resolver(
    "tag:yaml.org,2002:bool", re.compile(r"^(?:true|false)$"), list("tf")
)


def iso_ms(text: str) -> int:
    d = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return round(d.astimezone(UTC).timestamp() * 1000)


def _answer_keys() -> list[str]:
    schema = json.loads((SCENARIOS / "scenario.schema.json").read_text("utf-8"))
    return list(schema["$defs"]["answer"]["properties"])


def load_scenario(text: str) -> dict[str, Any]:
    """Parses a scenario file and checks its shape: known keys only, one
    action per step, and the expect keys each action allows."""
    s = yaml.load(text, Loader=_Loader)  # noqa: S506 - restricted loader
    if not isinstance(s.get("id"), str) or not isinstance(s.get("steps"), list):
        raise ValueError("scenario needs an id and steps")
    if not s.get("profiles"):
        raise ValueError(f"{s['id']}: profiles is empty")
    for k in s.get("config") or {}:
        if k not in _CONFIG_KEYS:
            raise ValueError(f"{s['id']}: the runner does not pass config.{k} on")
    answer_keys = _answer_keys()

    def only(allowed: list[str], keys: list[str], where: str, what: str) -> None:
        for k in keys:
            if k not in allowed:
                raise ValueError(f"{where}: {what} cannot hold {k}")

    for i, st in enumerate(s["steps"]):
        where = f"{s['id']} step {i + 1}"
        for k in st:
            if k not in _STEP_KEYS:
                raise ValueError(f"{where}: unknown key {k}")
        actions = [a for a in _ACTIONS if a in st]
        if len(actions) > 1:
            raise ValueError(f"{where}: more than one action")
        e = st.get("expect")
        if not actions:
            if e is None:
                raise ValueError(f"{where}: no action")
            only(["tables", "warnings", "meta"], list(e), where, "expect")
            if not e:
                raise ValueError(f"{where}: empty expect")
        elif e is not None:
            a = actions[0]
            if a == "query":
                only(["answer", "error"], list(e), where, "query expect")
                if ("answer" in e) == ("error" in e):
                    raise ValueError(f"{where}: a query expects answer or error")
                only(answer_keys, list(e.get("answer") or {}), where, "answer")
            elif a == "configure":
                only(
                    ["error", "setting", "started"], list(e), where, "configure expect"
                )
            elif a == "collect":
                only(["rejected"], list(e), where, "collect expect")
            else:
                raise ValueError(f"{where}: {a} cannot have expect")
        elif actions[0] in ("query", "configure"):
            raise ValueError(f"{where}: a {actions[0]} needs an expect")
    assert isinstance(s, dict)
    return s


def profile_name(p: Any) -> str:
    return p if isinstance(p, str) else str(p["id"])


# --- comparing -----------------------------------------------------------


def canon(v: Any) -> str:
    """Canonical JSON with sorted keys, for exact comparison."""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, list):
        return "[" + ",".join(canon(x) for x in v) + "]"
    if isinstance(v, dict):
        return (
            "{"
            + ",".join(
                f"{json.dumps(k, ensure_ascii=False)}:{canon(v[k])}" for k in sorted(v)
            )
            + "}"
        )
    if isinstance(v, bytes):
        return json.dumps(v.hex())
    return json.dumps(v, ensure_ascii=False)


def _same(e: Any, a: Any) -> bool:
    """Whether a stored value equals the expected one. Times are integer ms
    in storage and ISO strings in files; JSON columns compare as values."""
    if e is None:
        return a is None
    if isinstance(e, bool):
        return a is e or a == (1 if e else 0)
    if isinstance(e, int | float):
        return isinstance(a, int | float | str) and str(a) != "" and float(a) == e
    if isinstance(e, str):
        if _ISO.match(e):
            if isinstance(a, int) or (isinstance(a, str) and a.isdigit()):
                return int(a) == iso_ms(e)
            return isinstance(a, str) and (a == e or iso_ms(a) == iso_ms(e))
        return bool(a == e)
    value = a
    if isinstance(a, str):
        try:
            value = json.loads(a)
        except ValueError:
            return False
    return canon(value) == canon(e)


def _bind_row(e: Row, a: Row, bind: dict[str, Any]) -> dict[str, Any] | None:
    """Extends `bind` with one stored row matched against one expected row.
    A `~name` placeholder matches any non-null value; one name always means
    one value, and one value never serves two names."""
    nxt = dict(bind)
    for col, ev in e.items():
        av = a.get(col)
        if isinstance(ev, str) and ev.startswith("~"):
            if av is None:
                return None
            if ev in nxt:
                if canon(nxt[ev]) != canon(av):
                    return None
                continue
            if any(canon(v) == canon(av) for v in nxt.values()):
                return None
            nxt[ev] = av
        elif not _same(ev, av):
            return None
    return nxt


def _match_tables(tables: list[tuple[str, list[Row], list[Row]]]) -> bool:
    """One-to-one matching of every expected row of one `expect` step."""
    items = [(ti, row) for ti, (_, want, _) in enumerate(tables) for row in want]
    used = [[False] * len(have) for _, _, have in tables]

    def solve(i: int, bind: dict[str, Any]) -> bool:
        if i == len(items):
            return True
        ti, row = items[i]
        have = tables[ti][2]
        for j, h in enumerate(have):
            if used[ti][j]:
                continue
            nxt = _bind_row(row, h, bind)
            if nxt is None:
                continue
            used[ti][j] = True
            if solve(i + 1, nxt):
                return True
            used[ti][j] = False
        return False

    return solve(0, {})


def _as_text(v: Any) -> str:
    if isinstance(v, str):
        return v
    if isinstance(v, bytes | bytearray | memoryview):
        return bytes(v).decode("utf-8", "replace")
    return json.dumps(v, default=str)


# --- databases -------------------------------------------------------------


@dataclass
class ScenarioDb:
    kind: str
    database: Any
    prefix: str
    all: Callable[[str], list[Row]]
    all_tables: Callable[[], list[str]]
    drop: Callable[[], None]


def _dict_rows(cur: Any) -> list[Row]:
    names = [d[0] if isinstance(d, tuple) else d.name for d in cur.description or ()]
    return [dict(zip(names, r, strict=True)) for r in cur.fetchall()]


@contextmanager
def open_sqlite() -> Iterator[ScenarioDb]:
    # The scheduler and the overdue check use the connection from threads.
    conn = sqlite3.connect(":memory:", check_same_thread=False)

    def all_(sql: str) -> list[Row]:
        return _dict_rows(conn.execute(sql))

    yield ScenarioDb(
        "sqlite",
        conn,
        "zw_",
        all_,
        lambda: [
            str(r["name"])
            for r in all_("SELECT name FROM sqlite_master WHERE type = 'table'")
        ],
        lambda: None,
    )
    conn.close()


@contextmanager
def open_postgres() -> Iterator[ScenarioDb]:
    import psycopg

    url = os.environ["ZW_TEST_PG_URL"]
    schema = f"zwscn_{secrets.token_hex(6)}"
    with psycopg.connect(url, autocommit=True) as control:
        control.execute(f"CREATE SCHEMA {schema}")
        try:
            conn = psycopg.connect(url, options=f"-c search_path={schema}")
            try:

                def all_(sql: str) -> list[Row]:
                    with conn.transaction():
                        return _dict_rows(conn.execute(sql))

                yield ScenarioDb(
                    "postgres",
                    conn,
                    "zw_",
                    all_,
                    lambda: [
                        str(r["name"])
                        for r in all_(
                            "SELECT table_name AS name FROM information_schema.tables "
                            "WHERE table_schema = current_schema()"
                        )
                    ],
                    lambda: None,
                )
            finally:
                conn.close()
        finally:
            control.execute(f"DROP SCHEMA IF EXISTS {schema} CASCADE")


BACKENDS: dict[str, Callable[[], Any]] = {
    "sqlite": open_sqlite,
    "postgres": open_postgres,
}


# --- running -------------------------------------------------------------


class Clock:
    def __init__(self, start: int) -> None:
        self.ms = start

    def __call__(self) -> int:
        return self.ms


@dataclass
class Who:
    user_id: str | None
    ip: str | None
    ua: str | None


def _whoes(st: dict[str, Any], s: dict[str, Any]) -> list[Who]:
    defaults = s.get("defaults") or {}
    ua = st.get("user_agent", defaults.get("user_agent"))
    if "as_users" in st:
        prefix, count = st["as_users"]["prefix"], st["as_users"]["count"]
        return [
            Who(f"{prefix}{i:02d}", f"198.51.100.{i}", ua) for i in range(1, count + 1)
        ]
    return [Who(st.get("user_id"), st.get("ip", defaults.get("ip")), ua)]


def _request(w: Who, headers: dict[str, str] | None = None) -> RequestContext:
    h = {**({} if w.ua is None else {"user-agent": w.ua}), **(headers or {})}
    return RequestContext(
        headers=h, remote_address=w.ip, request={_USER_KEY: w.user_id}
    )


def _base_config(
    s: dict[str, Any], profile: Any, db: ScenarioDb, clock: Clock, warnings: list[str]
) -> dict[str, Any]:
    c = s.get("config") or {}
    base: dict[str, Any] = {
        "profile": profile,
        "database": db.database,
        "tablePrefix": db.prefix,
        "app": c.get("app", "test"),
        "jobs": c.get("jobs", "auto"),
        "views": c.get("views", "html"),
        "authorize": lambda *_: True,
        "onWarning": lambda w: warnings.append(w.code),
        "now": clock,
    }
    for src, dst in (
        ("k", "k"),
        ("props", "props"),
        ("modules", "modules"),
        ("events_without_person", "eventsWithoutPerson"),
    ):
        if src in c:
            base[dst] = c[src]
    if "collector" in c:
        base["collector"] = {
            k: v
            for k, v in {
                "routes": c["collector"].get("routes"),
                "origins": c["collector"].get("origins"),
            }.items()
            if v is not None
        }
    built_in = load_profiles()
    rules = (
        built_in.get(profile)
        if isinstance(profile, str)
        else custom_profile(dict(profile), built_in).profile
    )
    assert rules is not None
    # Only profiles that identify by user id accept the callback (Z12).
    if "user_id" in rules.visitor_identity:
        base["identify"] = lambda req: (req or {}).get(_USER_KEY)
    return base


class _Env:
    def __init__(
        self,
        s: dict[str, Any],
        db: ScenarioDb,
        base: dict[str, Any],
        zw: Zaehlwerk,
        warnings: list[str],
    ) -> None:
        self.s, self.db, self.base, self.zw, self.warnings = s, db, base, zw, warnings
        self.checks = 0


def _physical(logical: str, prefix: str) -> str:
    if not re.fullmatch(r"zw_[a-z_]+", logical):
        raise ScenarioFailure("tables", f"{logical} is not a Zählwerk table name")
    return prefix + logical[3:]


def _check_tables(tables: dict[str, list[Row]], env: _Env) -> None:
    loaded: list[tuple[str, list[Row], list[Row]]] = []
    for name, want in tables.items():
        have = env.db.all(f"SELECT * FROM {_physical(name, env.db.prefix)}")
        env.checks += 1
        if len(have) != len(want):
            raise ScenarioFailure(
                f"tables:{name}",
                f"{name}: expected {len(want)} rows, found {len(have)}: "
                f"expected {canon(want)}, found {canon(have)}",
            )
        for row in want:
            for col in row:
                if have and col not in have[0]:
                    raise ScenarioFailure(
                        f"tables:{name}", f"{name} has no column {col}"
                    )
        loaded.append((name, want, have))
    if not _match_tables(loaded):
        raise ScenarioFailure(
            f"tables:{','.join(tables)}",
            f"no one-to-one match: expected {canon(tables)}, "
            f"found {canon({n: h for n, _, h in loaded})}",
        )


def _check_only_own_tables(env: _Env) -> None:
    foreign = [
        n
        for n in env.db.all_tables()
        if not n.startswith(env.db.prefix) and not n.startswith("sqlite_")
    ]
    if foreign:
        raise ScenarioFailure(
            "scan",
            f"table {', '.join(foreign)} without the prefix {env.db.prefix} exists",
        )


def scan_tables(db: ScenarioDb, forbid: list[str]) -> int:
    """The forbidden-value scan over every table of the database."""
    checked = 0
    for t in db.all_tables():
        text = "\n".join(
            "\n".join(_as_text(v) for v in r.values())
            for r in db.all(f"SELECT * FROM {t}")
        ).lower()
        for f in forbid:
            checked += 1
            if f.lower() in text:
                raise ScenarioFailure("scan", f"forbidden value {f} is stored in {t}")
    return checked


def _configure(st: dict[str, Any], env: _Env) -> None:
    exp = st["expect"]
    extra = {
        k: (lambda *_: None) if v == "function" else v
        for k, v in st["configure"].items()
    }
    # Its own warnings: they do not go to the scenario's expect steps.
    config = {**env.base, **extra, "onWarning": lambda _w: None}
    outcome: dict[str, Any]
    try:
        with Zaehlwerk(config):
            pass
        outcome = {"started": True}
    except ZaehlwerkConfigError as e:
        outcome = {"error": e.code, "setting": e.setting}
    env.checks += 1
    if exp.get("started") is True:
        if "started" not in outcome:
            raise ScenarioFailure("configure", f"expected start, got {canon(outcome)}")
        return
    if outcome.get("error") != exp.get("error") or outcome.get("setting") != exp.get(
        "setting"
    ):
        raise ScenarioFailure(
            "configure",
            f"expected {exp.get('error')} naming {exp.get('setting')}, "
            f"got {canon(outcome)}",
        )


def _view(st: dict[str, Any], env: _Env) -> None:
    v = st["view"]
    for w in _whoes(st, env.s):
        headers: dict[str, str] = {}
        if "referrer" in v:
            headers["referer"] = v["referrer"]
        if v.get("prefetch") is True:
            headers["sec-purpose"] = "prefetch"
        ctx = _request(w, headers)
        # `path` is the raw path: the core never receives it.
        env.zw.record(
            RecordInput(
                headers=ctx.headers,
                remote_address=ctx.remote_address,
                request=ctx.request,
                method=v.get("method", "GET"),
                route=v["route"],
                status=v.get("status", 200),
                content_type=v.get("content_type", "text/html; charset=utf-8"),
            )
        )


ORIGIN = "https://scenario.example"


def _collect(st: dict[str, Any], env: _Env) -> None:
    c = st["collect"]
    for w in _whoes(st, env.s):
        headers = [
            ("content-type", "text/plain;charset=UTF-8"),
            ("origin", c.get("origin", ORIGIN)),
            ("sec-fetch-site", "same-origin" if "origin" not in c else "cross-site"),
        ]
        if w.ua is not None:
            headers.append(("user-agent", w.ua))
        body = {k: c[k] for k in ("route", "referrer", "at") if k in c}
        res = env.zw.handle(
            "POST",
            f"{env.zw.base_path}/collect",
            "",
            headers,
            json.dumps(body).encode("utf-8"),
            remote_address=w.ip,
            request={_USER_KEY: w.user_id},
        )
        rejected = (st.get("expect") or {}).get("rejected")
        env.checks += 1
        if rejected is None:
            if res.status != 204:
                raise ScenarioFailure("collect", f"beacon refused with {res.status}")
        else:
            got = json.loads(res.body) if res.body else {}
            if (
                res.status == 204
                or got.get("error") != "invalid_beacon"
                or got.get("reason") != rejected
            ):
                raise ScenarioFailure(
                    "collect",
                    f"expected rejected {rejected}, got {res.status} {canon(got)}",
                )


def _check_meta(want: dict[str, Any], env: _Env) -> None:
    res = env.zw.handle("GET", f"{env.zw.base_path}/api/v1/meta")
    body = json.loads(res.body)
    for key, value in want.items():
        env.checks += 1
        if key not in body:
            raise ScenarioFailure("meta", f"meta has no key {key}")
        if canon(body[key]) != canon(value):
            raise ScenarioFailure(
                "meta", f"meta.{key}: expected {canon(value)}, got {canon(body[key])}"
            )


def _multiset(xs: list[Any]) -> list[str]:
    """Multiset equality is comparing these sorted canonical forms."""
    return sorted(canon(x) for x in xs)


def _check_query(st: dict[str, Any], env: _Env) -> None:
    q, exp = st["query"], st["expect"]
    got = env.zw.ask(q["actor"], q["question"])
    env.checks += 1
    if "error" in got:
        if exp.get("error") != got["error"]:
            raise ScenarioFailure(
                "query",
                f"expected {exp.get('error')}, got refusal {got['error']} "
                f"({got['detail']})",
            )
        return
    if "error" in exp:
        raise ScenarioFailure(
            "query", f"expected refusal {exp['error']}, got an answer"
        )
    answer: dict[str, Any] = dict(got)
    e = exp.get("answer") or {}

    def diff(name: str, x: Any, y: Any) -> None:
        if canon(x) != canon(y):
            raise ScenarioFailure(
                "answer", f"answer {name}: expected {canon(y)}, got {canon(x)}"
            )
        env.checks += 1

    # Scalars (profile, k, suppressed_rows, ...) compare exactly.
    for key, want in e.items():
        if key not in ("rows", "suppressed", "partial"):
            diff(key, answer.get(key), want)
    for key in ("rows", "suppressed", "partial"):
        if key in e:
            diff(key, _multiset(answer[key]), _multiset(e[key]))


def _run_step(st: dict[str, Any], env: _Env) -> None:
    if "collect" in st:
        _collect(st, env)
    elif "query" in st:
        _check_query(st, env)
    elif "run" in st:
        # The core has no per-job entry point: `run_jobs` runs rollup, day
        # close and retention in that order, each under its lease.
        env.zw.run_jobs()
    elif "configure" in st:
        _configure(st, env)
    elif "view" in st:
        _view(st, env)
    elif "track" in st:
        t = st["track"]
        for w in _whoes(st, env.s):
            env.zw.track(t["name"], t.get("props"), request=_request(w))
    elif "scan" in st:
        _check_only_own_tables(env)
        env.checks += scan_tables(env.db, st["scan"]["forbid"])
    else:
        exp = st["expect"]
        if "tables" in exp:
            _check_tables(exp["tables"], env)
        got, env.warnings[:] = list(env.warnings), []
        if "warnings" in exp:
            env.checks += 1
            if canon(sorted(got)) != canon(sorted(exp["warnings"])):
                raise ScenarioFailure(
                    "warnings",
                    f"warnings: expected {canon(exp['warnings'])}, got {canon(got)}",
                )
        if "meta" in exp:
            _check_meta(exp["meta"], env)


def first_at(s: dict[str, Any]) -> str:
    return next((st["at"] for st in s["steps"] if "at" in st), _DEFAULT_START)


def run_scenario(s: dict[str, Any], profile: Any, backend: str) -> int:
    """Runs one scenario for one profile on one backend and returns how many
    checks it made. Raises `ScenarioFailure` naming the step, and a failure
    when nothing was asserted."""
    where = f"{s['id']} {profile_name(profile)} {backend}"
    with BACKENDS[backend]() as db:
        warnings: list[str] = []
        clock = Clock(iso_ms(first_at(s)))
        base = _base_config(s, profile, db, clock, warnings)
        with Zaehlwerk(base) as zw:
            env = _Env(s, db, base, zw, warnings)
            zw.idle()  # the scheduler's first catch-up run
            for i, st in enumerate(s["steps"]):
                try:
                    if "at" in st:
                        clock.ms = iso_ms(st["at"])
                    _run_step(st, env)
                    zw.idle()
                except ScenarioFailure as f:
                    f.step = i + 1
                    f.args = (f"{where}, step {i + 1}: {f}",)
                    raise
                except Exception as e:
                    f2 = ScenarioFailure("error", f"{where}, step {i + 1}: {e!r}")
                    f2.step = i + 1
                    raise f2 from e
            _check_only_own_tables(env)
            if env.checks == 0:
                raise ScenarioFailure("none", f"{where}: the scenario asserted nothing")
            return env.checks

"""The core: configuration, store and ingestion behind one object.

Port of the ingestion half of `ts/packages/zaehlwerk/src/core/zaehlwerk.ts`.
The jobs, the query layer and the HTTP handler follow in later tasks, so
`Zaehlwerk` has no `ask`, `run_jobs` or `handler` yet.
"""

from __future__ import annotations

import contextvars
import logging
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from types import TracebackType
from typing import Any, Literal

from .config import ResolvedConfig, ZaehlwerkConfigError, resolve_config
from .db import to_executor
from .ingest import (
    CountryLookup,
    DayClosedError,
    EventRow,
    IngestContext,
    TrackInput,
    ViewInput,
    ingest,
)
from .request import (
    RecordInput,
    RequestContext,
    client_ip,
    header,
    is_bot,
    is_excluded,
    is_view,
    recorded_route,
)
from .store import Store

__all__ = ["RecordResult", "ZwWarning", "Zaehlwerk"]

_log = logging.getLogger("zaehlwerk")

NotRecorded = Literal[
    "not_a_view", "no_route", "catch_all", "excluded", "bot", "day_closed"
]


@dataclass(frozen=True)
class RecordResult:
    recorded: bool
    #: Why nothing was recorded; None when it was.
    reason: NotRecorded | None = None


@dataclass(frozen=True)
class ZwWarning:
    code: Literal[
        "day_close_overdue", "job_failed", "forwarded_for_ignored", "record_failed"
    ]
    message: str
    #: `day_close_overdue`: the last closed day, or None if none.
    last_day_close: str | None = None
    #: `job_failed`, `record_failed`: what was raised.
    error: BaseException | None = None


def _default_warning(w: ZwWarning) -> None:
    _log.warning("%s", w.message)


def _clock(host: Callable[[], int] | None) -> Callable[[], int]:
    """The host's clock, checked on every read, or the system clock."""
    if host is None:
        return lambda: time.time_ns() // 1_000_000

    def read() -> int:
        t = host()
        if not isinstance(t, int) or isinstance(t, bool) or t < 0:
            raise TypeError("zaehlwerk: now() must return integer milliseconds UTC")
        return t

    return read


def _open_store(cfg: ResolvedConfig, now: Callable[[], int]) -> Store:
    try:
        return Store(to_executor(cfg.database), prefix=cfg.table_prefix, clock=now)
    except TypeError as e:
        raise ZaehlwerkConfigError("database", str(e)) from e


class Zaehlwerk:
    """Sets Zählwerk up with one call. Validates the configuration (raising
    `ZaehlwerkConfigError` naming the setting) and runs the migrations.

    `jobs` is validated but nothing runs yet: day close, rollup and
    retention come with the jobs task.
    """

    def __init__(self, config: Mapping[str, Any]) -> None:
        cfg = resolve_config(config)
        self._cfg = cfg
        self._now = _clock(cfg.now)
        self._store = _open_store(cfg, self._now)
        self._on_warning: Callable[[ZwWarning], None] = (
            cfg.on_warning or _default_warning
        )
        lookup = cfg.country
        self._ingest_ctx = IngestContext(
            profile=cfg.profile,
            app=cfg.app,
            props=cfg.props,
            salts=self._store.salts,
            country=None
            if lookup is None
            else CountryLookup(enabled=True, lookup=lambda ip: lookup(ip) or None),
        )
        self._without_person = frozenset(cfg.events_without_person)
        self._current: contextvars.ContextVar[RequestContext | None] = (
            contextvars.ContextVar("zaehlwerk_request", default=None)
        )
        self._warned_forwarded = False
        self._closed = False
        self._store.migrate()

    @property
    def store(self) -> Store:
        return self._store

    def warn(self, warning: ZwWarning) -> None:
        """Passes a warning to the configured `onWarning`; never raises."""
        with suppress(Exception):
            self._on_warning(warning)

    def _begin(self) -> None:
        if self._closed:
            raise RuntimeError("zaehlwerk: closed")

    def _identity(self, ctx: RequestContext | None) -> dict[str, str | None]:
        cfg = self._cfg
        if ctx is None:
            return {}
        forwarded = header(ctx.headers, "x-forwarded-for")
        if (
            forwarded is not None
            and cfg.trust_proxy is False
            and not self._warned_forwarded
        ):
            self._warned_forwarded = True
            self.warn(
                ZwWarning(
                    code="forwarded_for_ignored",
                    message=(
                        "Zählwerk: an X-Forwarded-For header arrived but trustProxy is "
                        "off; every client behind the proxy counts as the proxy. Set "
                        "trustProxy to the number of proxy hops or their addresses."
                    ),
                )
            )
        user_id = None
        if cfg.identify is not None and "user_id" in cfg.profile.visitor_identity:
            user_id = cfg.identify(ctx.request)
        return {
            "ip": client_ip(forwarded, ctx.remote_address, cfg.trust_proxy),
            "user_agent": header(ctx.headers, "user-agent"),
            "user_id": user_id,
        }

    def _ingest_open(
        self, input_: ViewInput | TrackInput
    ) -> EventRow | None | Literal["day_closed"]:
        """Ingests, or reports that the event's day is closed."""
        try:
            return ingest(input_, self._ingest_ctx)
        except DayClosedError:
            return "day_closed"

    def _insert(self, row: EventRow | None) -> bool:
        if row is None:
            return False
        self._store.insert_event(row)
        return True

    def _view(
        self,
        template: str | None,
        ctx: RequestContext,
        referrer: str | None,
        at: int,
    ) -> RecordResult:
        """The view rules after the method and status checks (spec order)."""
        if template is None or template == "":
            return RecordResult(False, "no_route")
        route = recorded_route(template)
        if route is None:
            return RecordResult(False, "catch_all")
        if is_excluded(route, self._cfg.exclude):
            return RecordResult(False, "excluded")
        if is_bot(header(ctx.headers, "user-agent")):
            return RecordResult(False, "bot")
        ident = self._identity(ctx)
        row = self._ingest_open(
            ViewInput(
                route=route,
                at=at,
                referrer=referrer,
                ip=ident.get("ip"),
                user_agent=ident.get("user_agent"),
                user_id=ident.get("user_id"),
            )
        )
        if row == "day_closed":
            return RecordResult(False, "day_closed")
        return (
            RecordResult(True) if self._insert(row) else RecordResult(False, "no_route")
        )

    def record(self, request: RecordInput) -> RecordResult:
        """The one entry for server views; adapters call it per finished
        request."""
        self._begin()
        if not is_view(request, self._cfg.views):
            return RecordResult(False, "not_a_view")
        return self._view(
            request.route,
            request,
            header(request.headers, "referer"),
            request.at if request.at is not None else self._now(),
        )

    def track(
        self,
        name: str,
        props: Mapping[str, object] | None = None,
        *,
        request: RequestContext | None = None,
    ) -> None:
        """A custom event; props are filtered by the `props` allow-list. The
        request behind it is `request`, or the one of `with_request`."""
        self._begin()
        # No person is behind a declared name: the request is not read.
        ident = (
            {}
            if name in self._without_person
            else self._identity(request or self._current.get())
        )
        row = self._ingest_open(
            TrackInput(
                name=name,
                at=self._now(),
                props=props,
                ip=ident.get("ip"),
                user_agent=ident.get("user_agent"),
                user_id=ident.get("user_id"),
            )
        )
        if row != "day_closed":
            self._insert(row)

    @contextmanager
    def with_request(self, request: RequestContext) -> Iterator[None]:
        """Runs the block with `request` as the current request for `track()`."""
        token = self._current.set(request)
        try:
            yield
        finally:
            self._current.reset(token)

    def close(self) -> None:
        """Stops the core; the host's database stays open."""
        self._closed = True

    def __enter__(self) -> Zaehlwerk:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.close()

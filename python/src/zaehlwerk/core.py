"""The core: configuration, store and ingestion behind one object.

Port of `ts/packages/zaehlwerk/src/core/zaehlwerk.ts`: ingestion, the jobs,
the query layer and the HTTP handler (`handle`).
"""

from __future__ import annotations

import contextvars
import logging
import time
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from types import TracebackType
from typing import Any, Literal

from .config import ResolvedConfig, ZaehlwerkConfigError, resolve_config
from .db import to_executor
from .http.collect import Collector
from .http.handler import Handler
from .http.types import (
    HandlerContext,
    HttpRequest,
    HttpResponse,
    merge_headers,
    normalize_method,
)
from .ingest import (
    CountryLookup,
    DayClosedError,
    EventRow,
    IngestContext,
    TrackInput,
    ViewInput,
    ingest,
)
from .jobs import JobRunner, JobStatus, RunReport
from .query import Answer, Query, QueryConfig, Refusal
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

    With `jobs: "auto"` (the default) a background thread runs the jobs
    (rollup, day close, retention) now and then; with `"manual"` the host
    calls `run_jobs()`. `record` and `track` start day close in the
    background when it is overdue, whatever `jobs` says. `close()` stops the
    thread. A connection used by the thread must allow it: for `sqlite3`,
    open it with `check_same_thread=False`.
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
        self._runner = JobRunner(
            store=self._store,
            profile=cfg.profile,
            clock=self._now,
            warn=self._job_warning,
            props=cfg.props,
            modules_depth=cfg.modules_depth,
            retention_overrides=cfg.retention,
            jobs=cfg.jobs,
        )
        self._query = Query(
            QueryConfig(
                profile_id=cfg.profile_id,
                profile=cfg.profile,
                app=cfg.app,
                store=self._store,
                k=cfg.k,
                props=cfg.props,
                events_without_person=cfg.events_without_person,
                country=cfg.country is not None,
                module_depth=cfg.modules_depth,
                access_log=cfg.access_log,
                on_access=cfg.on_access,
                now=self._now,
            )
        )
        self._rejected_key = f"collector_rejected/{cfg.app}"
        collector = cfg.collector
        self._collect = (
            None
            if collector is None
            else Collector(
                collector,
                # The page's own Referer header is the raw URL of the page:
                # only the beacon's `referrer` field (the external referrer)
                # is used.
                record=lambda beacon, request, ctx: self._view(
                    beacon["route"],
                    RequestContext(
                        headers=request.headers,
                        remote_address=ctx.remote_address,
                        request=request if ctx.request is None else ctx.request,
                    ),
                    beacon.get("referrer"),
                    self._now(),
                ),
                reject=lambda _reason: self._store.jobs.bump_meta(
                    self._rejected_key, 1, self._now()
                ),
                client=lambda request, ctx: (
                    client_ip(
                        request.header("x-forwarded-for"),
                        ctx.remote_address,
                        cfg.trust_proxy,
                    )
                    or ""
                ),
                trust_proxy=cfg.trust_proxy is not False,
                fail=self._record_failed,
                now=self._now,
            )
        )
        self._handler = Handler(
            cfg=cfg,
            query=self._query,
            store=self._store,
            status=self._runner.status,
            begin=self._begin,
            is_closed=lambda: self._closed,
            collect=self._collect,
            rejected=self._rejected,
            now=self._now,
        )
        self._store.migrate()
        self._runner.start()

    def _rejected(self) -> int:
        raw = self._store.jobs.get_meta(self._rejected_key)
        try:
            return int(float(raw)) if raw is not None else 0
        except ValueError:
            return 0

    def _record_failed(self, error: BaseException) -> None:
        self.warn(
            ZwWarning(
                code="record_failed",
                message=f"Zählwerk: a beacon could not be recorded: {error}",
                error=error,
            )
        )

    @property
    def base_path(self) -> str:
        """`basePath`, without a trailing slash; `/` for the root."""
        return self._cfg.base_path

    def handle(
        self,
        method: str,
        path: str,
        query: str = "",
        headers: Iterable[tuple[str, str]] | Mapping[str, str] | None = None,
        body: bytes = b"",
        *,
        remote_address: str | None = None,
        request: Any = None,
        actor: str | None = None,
    ) -> HttpResponse:
        """Answers one HTTP request: the API under `basePath`
        (`/api/v1/meta`, `/stats`, `/access-log`), the collector
        (`POST /collect`) and the dashboard's files (spec "Query layer and
        API", "Collector", "Dashboard"). `path` is the path as sent,
        `query` the query string without `?`, `headers` the header lines as
        `(name, value)` pairs (names in any case; lines of one name are
        joined with `, `) and `body` the request body (only the collector
        reads it).

        `request` is the framework's own request object, handed to
        `authorize`, `identify` and `collector.rateLimitKey`; without it they
        get an `HttpRequest`. `actor` names the actor in the access log
        (default `identify(request)`, else `anonymous`). `remote_address` is
        the connection's address; the collector needs it. Without
        `trust_proxy`, `X-Forwarded-For` is never read.

        Never raises: a failure is a 500, and a closed core answers 503."""
        return self._handler(
            HttpRequest(
                method=normalize_method(method),
                path=path,
                query=query.removeprefix("?"),
                headers=merge_headers(headers),
                body=body,
            ),
            HandlerContext(request=request, actor=actor, remote_address=remote_address),
        )

    def _job_warning(
        self,
        code: Any,
        message: str,
        error: BaseException | None,
        last_day_close: str | None,
    ) -> None:
        self.warn(
            ZwWarning(
                code=code,
                message=message,
                last_day_close=last_day_close,
                error=error,
            )
        )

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
        self._runner.nudge()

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

    def ask(self, actor: str, question: Mapping[str, Any]) -> Answer | Refusal:
        """Answers one question for `actor` with the profile's rules applied
        (spec "Query layer and API"), or refuses it with
        `{"error": ..., "detail": ...}`. The question is written to the access
        log and handed to `onAccess` first; if either fails, the error
        propagates and nothing is answered."""
        self._begin()
        return self._query.ask(actor, question)

    @contextmanager
    def with_request(self, request: RequestContext) -> Iterator[None]:
        """Runs the block with `request` as the current request for `track()`."""
        token = self._current.set(request)
        try:
            yield
        finally:
            self._current.reset(token)

    def run_jobs(self, at: int | None = None) -> RunReport:
        """Runs rollup, day close and retention in this order, each under its
        own lease (`jobs: "manual"` hosts call this from their cron). A job
        that raises releases its lease and the following jobs still run; the
        first error is then raised. `at` is the time, integer ms UTC; default
        now."""
        if self._closed:
            raise RuntimeError("zaehlwerk: closed")
        return self._runner.run_jobs(at)

    def status(self) -> JobStatus:
        """The last closed day (`last_day_close`) and whether day close is
        overdue (`day_close_overdue`)."""
        return self._runner.status()

    def idle(self, timeout: float | None = None) -> bool:
        """Waits until no background job run is in flight (one started by the
        scheduler or by the overdue check); False on timeout."""
        return self._runner.idle(timeout)

    def close(self) -> None:
        """Stops the core and its scheduler, waiting for a job run in
        flight; the host's database stays open."""
        self._closed = True
        self._runner.close()

    def __enter__(self) -> Zaehlwerk:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.close()

"""Zählwerk: embedded, privacy-first usage analytics."""

__version__ = "0.1.0.dev0"

from .compliance import (  # noqa: E402
    ComplianceLocale,
    canonical_json,
    describe_configuration,
    render_compliance,
)
from .config import ZaehlwerkConfigError, resolve_config  # noqa: E402
from .core import RecordResult, Zaehlwerk, ZwWarning  # noqa: E402
from .db import PostgresExecutor, SqliteExecutor, StoreError  # noqa: E402
from .errors import ZaehlwerkError
from .http import HandlerContext, HttpRequest, HttpResponse  # noqa: E402
from .ingest import DayClosedError  # noqa: E402
from .jobs import JobResult, JobStatus, RunReport  # noqa: E402
from .profiles import ProfileError, Profiles, load_profiles  # noqa: E402
from .request import RecordInput, RequestContext  # noqa: E402

__all__ = [
    "ComplianceLocale",
    "DayClosedError",
    "HandlerContext",
    "HttpRequest",
    "HttpResponse",
    "JobResult",
    "JobStatus",
    "PostgresExecutor",
    "ProfileError",
    "Profiles",
    "RecordInput",
    "RecordResult",
    "RequestContext",
    "RunReport",
    "SqliteExecutor",
    "StoreError",
    "ZaehlwerkConfigError",
    "Zaehlwerk",
    "ZaehlwerkError",
    "ZwWarning",
    "__version__",
    "canonical_json",
    "describe_configuration",
    "load_profiles",
    "render_compliance",
    "resolve_config",
]

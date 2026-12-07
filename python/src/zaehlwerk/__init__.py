"""Zählwerk: embedded, privacy-first usage analytics."""

__version__ = "0.1.0.dev0"

from .compliance import (  # noqa: E402
    ComplianceLocale,
    canonical_json,
    describe_configuration,
    render_compliance,
)
from .config import ZaehlwerkConfigError, resolve_config  # noqa: E402
from .errors import ZaehlwerkError
from .profiles import ProfileError, Profiles, load_profiles  # noqa: E402

__all__ = [
    "ComplianceLocale",
    "ProfileError",
    "Profiles",
    "ZaehlwerkConfigError",
    "ZaehlwerkError",
    "__version__",
    "canonical_json",
    "describe_configuration",
    "load_profiles",
    "render_compliance",
    "resolve_config",
]

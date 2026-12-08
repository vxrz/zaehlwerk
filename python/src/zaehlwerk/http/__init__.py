"""The HTTP API, the collector and the dashboard (spec "Query layer and
API", "Collector", "Dashboard"), as a framework-neutral handler.

`Zaehlwerk.handle` is the entry point; `zaehlwerk.http.gateway` has the
WSGI and ASGI wrappers.
"""

from .collect import is_route_template
from .types import HandlerContext, HttpRequest, HttpResponse, merge_headers

__all__ = [
    "HandlerContext",
    "HttpRequest",
    "HttpResponse",
    "is_route_template",
    "merge_headers",
]

"""The query layer (spec "Query layer and API"): every reader goes through
`Query.ask`, and the profile's rules are applied there."""

from .ask import Query, QueryConfig
from .plan import QueryRefusal
from .types import AccessEntry, Answer, Refusal, RefusalCode, SuppressionReason

__all__ = [
    "AccessEntry",
    "Answer",
    "Query",
    "QueryConfig",
    "QueryRefusal",
    "Refusal",
    "RefusalCode",
    "SuppressionReason",
]

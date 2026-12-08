"""The shapes of questions, answers and access-log entries (port of
`query/types.ts`). Questions and answers are plain dicts with the keys of
the HTTP API's JSON, so they pass through `json` unchanged."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, TypedDict, final

__all__ = [
    "AccessEntry",
    "Answer",
    "Refusal",
    "RefusalCode",
    "SuppressedCell",
    "SuppressionReason",
]

SuppressionReason = Literal["below_k", "complementary"]
RefusalCode = Literal["not_allowed_by_profile", "invalid_question"]


class SuppressedCell(TypedDict):
    cell: dict[str, str]
    reason: SuppressionReason


class PartialCell(TypedDict):
    cell: dict[str, str]


@final
class Answer(TypedDict):
    """An answer. `rows` hold the dimension values, `bucket` (an ISO time,
    for granularity `day` or `hour`) and one key per metric; a suppressed
    row's metrics are None. With `suppressed_rows` `hide` (decision 0007),
    suppressed rows are left out and `suppressed` and `partial` are empty:
    a missing row means "none, or fewer than k", never 0."""

    #: The built-in id, or the custom profile's own id.
    profile: str
    suppressed_rows: str
    k: int
    rows: list[dict[str, Any]]
    suppressed: list[SuppressedCell]
    partial: list[PartialCell]


@final
class Refusal(TypedDict):
    error: RefusalCode
    detail: str


@dataclass(frozen=True)
class AccessEntry:
    """What the access log records: the question's shape, never its answer."""

    #: Integer milliseconds UTC.
    at: int
    app: str
    actor: str
    action: Literal["stats", "access_log"]
    #: The question as JSON values (dicts, lists, str, int, float, bool, None).
    question: Any
    #: `answered` or the refusal code.
    outcome: str

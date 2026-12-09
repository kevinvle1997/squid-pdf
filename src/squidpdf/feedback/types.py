from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, TypedDict

Screen = Literal["landing", "editor"]


@dataclass(frozen=True, slots=True)
class Feedback:
    """What the reader wrote, and what the browser sends with it: never the document."""

    text: str
    reply_to: str | None
    screen: Screen
    source_code: str
    request_ids: list[str]


class FeedbackLimits(TypedDict):
    max_chars: int


class FeedbackSent(TypedDict):
    sentence: str

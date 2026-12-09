from __future__ import annotations

from typing import Literal, TypedDict

Screen = Literal["landing", "editor"]


class FeedbackState(TypedDict):
    offered: bool


class FeedbackSent(TypedDict):
    sentence: str

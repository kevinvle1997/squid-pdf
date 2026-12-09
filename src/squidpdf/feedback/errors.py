from __future__ import annotations

from squidpdf.core import Problem


class NoFeedback(Problem):
    type = "no_feedback"
    status = 404


class FeedbackTooLong(Problem):
    type = "feedback_too_long"
    status = 422

    def __init__(self, *, chars: int) -> None:
        super().__init__(chars=chars)

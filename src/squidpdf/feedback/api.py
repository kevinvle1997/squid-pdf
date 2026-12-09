from __future__ import annotations

import time
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Request, Response

from squidpdf.api import constants as limits, rate
from squidpdf.api.language import ReaderLanguage
from squidpdf.api.rate import RecentStarts
from squidpdf.api.routing import response_of
from squidpdf.feedback.errors import FeedbackLimitReached
from squidpdf.feedback.sending import FeedbackController, limits_of
from squidpdf.feedback.types import Feedback, FeedbackLimits, FeedbackSent

_PREFIX = "/api/feedback"
router = APIRouter(prefix=_PREFIX)
# Apart, so the app asks who's invited of the one that sends: a limit says nothing of anyone.
limits_router = APIRouter(prefix=_PREFIX)

_JSON = "application/json"
# Counted beside the addresses, none of which reads so.
_FROM_ALL = "everyone"


def _feedback_controller(request: Request) -> FeedbackController:
    return FeedbackController(request.app.state.accounts)


async def _admit_feedback(request: Request) -> None:
    """Async, so two at once never count as one."""
    recent: RecentStarts = request.app.state.recent_feedback
    now = time.monotonic()
    from_here = recent.admit(rate.address_of(request), now=now, limit=limits.FEEDBACK_PER_HOUR)
    if not from_here or not recent.admit(
        _FROM_ALL, now=now, limit=limits.FEEDBACK_PER_HOUR_FROM_ALL
    ):
        raise FeedbackLimitReached()


@limits_router.get("")
async def feedback_limits(request: Request) -> FeedbackLimits | None:
    return limits_of(request.app.state.accounts)


@router.post("", response_model=FeedbackSent, dependencies=[Depends(_admit_feedback)])
async def send_feedback(
    feedback: Feedback,
    feedback_controller: Annotated[FeedbackController, Depends(_feedback_controller)],
    language: ReaderLanguage,
    *,
    user_agent: Annotated[str | None, Header()] = None,
) -> Response:
    reply = await feedback_controller.send(feedback, browser=user_agent, language=language)
    return response_of(reply, media_type=_JSON)

from __future__ import annotations

import time
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import BaseModel, Field

from squidpdf.accounts.deployment import Accounts
from squidpdf.accounts.errors import MailLimitReached
from squidpdf.api import constants as limits, rate
from squidpdf.api.language import ReaderLanguage
from squidpdf.api.rate import RecentStarts
from squidpdf.api.routing import response_of
from squidpdf.feedback.errors import NoFeedback
from squidpdf.feedback.sending import FeedbackController, feedback_state_of
from squidpdf.feedback.types import FeedbackSent, FeedbackState, Screen

# The state is read by anyone, as the terms are; sending is behind the invite (`api/app.py`).
state_router = APIRouter(prefix="/api/feedback")
router = APIRouter(prefix="/api/feedback")

_JSON = "application/json"
# A commit, as `git rev-parse HEAD` prints it, or none for a build that wasn't told its own.
_COMMIT = r"^[0-9a-f]{0,40}$"
# As the server writes a request id.
_REQUEST_ID = r"^[0-9a-f]{1,32}$"


class FeedbackBody(BaseModel):
    written: str
    reply_to: str | None = None
    screen: Screen
    build: Annotated[str, Field(pattern=_COMMIT)]
    request_ids: Annotated[
        list[Annotated[str, Field(pattern=_REQUEST_ID)]],
        Field(max_length=limits.FEEDBACK_REQUEST_IDS),
    ]


def _accounts_of(request: Request) -> Accounts | None:
    return request.app.state.accounts


def _offered_accounts(accounts: Annotated[Accounts | None, Depends(_accounts_of)]) -> Accounts:
    if accounts is None or accounts.feedback_to is None:
        raise NoFeedback()
    return accounts


def _feedback_controller(
    accounts: Annotated[Accounts, Depends(_offered_accounts)],
) -> FeedbackController:
    return FeedbackController(accounts)


def _feedback_body(body: FeedbackBody) -> FeedbackBody:
    return body


async def _admit_from_anyone(
    request: Request, _body: Annotated[FeedbackBody, Depends(_feedback_body)]
) -> None:
    """Async, so two at once never count as one; after the body, so none refused counts."""
    sent_this_hour: RecentStarts = request.app.state.feedback_this_hour
    if not sent_this_hour.admit("", now=time.monotonic(), limit=limits.FEEDBACK_PER_HOUR):
        raise MailLimitReached()


@state_router.get("")
async def feedback(
    accounts: Annotated[Accounts | None, Depends(_accounts_of)],
) -> FeedbackState:
    return feedback_state_of(accounts)


@router.post(
    "",
    response_model=FeedbackSent,
    dependencies=[
        Depends(_offered_accounts),
        Depends(rate.admit_feedback),
        Depends(_admit_from_anyone),
    ],
)
async def send_feedback(
    *,
    body: Annotated[FeedbackBody, Depends(_feedback_body)],
    feedback_controller: Annotated[FeedbackController, Depends(_feedback_controller)],
    language: ReaderLanguage,
    user_agent: Annotated[str | None, Header()] = None,
) -> Response:
    reply = await feedback_controller.send(
        body.written,
        reply_to=body.reply_to,
        screen=body.screen,
        build=body.build,
        request_ids=body.request_ids,
        browser=user_agent,
        language=language,
    )
    return response_of(reply, media_type=_JSON)

from __future__ import annotations

from dataclasses import dataclass
from functools import partial
from http import HTTPStatus

from squidpdf.accounts.deployment import Accounts
from squidpdf.accounts.users import checked_email
from squidpdf.core import Message, Reply, words
from squidpdf.feedback import constants
from squidpdf.feedback.errors import FeedbackTooLong, NoFeedback
from squidpdf.feedback.types import FeedbackSent, FeedbackState, Screen


@dataclass(frozen=True, slots=True, eq=False)
class FeedbackController:
    """Awaits the mail, so one not sent is said in the reply rather than lost."""

    accounts: Accounts

    async def send(
        self,
        written: str,
        *,
        reply_to: str | None,
        screen: Screen,
        build: str,
        request_ids: list[str],
        browser: str | None,
        language: str,
    ) -> Reply[FeedbackSent]:
        to = self.accounts.feedback_to
        if to is None:
            raise NoFeedback()
        if len(written) > constants.MOST_CHARS:
            raise FeedbackTooLong(chars=constants.MOST_CHARS)
        sending = partial(
            self.accounts.mail.send_feedback,
            written,
            to=to,
            reply_to=checked_email(reply_to) if reply_to else None,
            screen=screen,
            build=build,
            browser=browser,
            request_ids=request_ids,
        )
        await self.accounts.send_mail(sending)
        sentence = words.render(Message("feedback_sent"), language)
        return Reply(
            FeedbackSent(sentence=sentence), words.language_headers(language), HTTPStatus.OK
        )


def feedback_state_of(accounts: Accounts | None) -> FeedbackState:
    return {"offered": accounts is not None and accounts.feedback_to is not None}

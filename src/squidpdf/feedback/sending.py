from __future__ import annotations

from dataclasses import dataclass
from functools import partial
from http import HTTPStatus

from squidpdf.accounts.deployment import Accounts
from squidpdf.accounts.errors import MailLimitReached, MailNotSent, NotAnEmail
from squidpdf.accounts.mail import Letter, MailController
from squidpdf.accounts.users import checked_email
from squidpdf.core import InvalidRequest, Message, Reply, words
from squidpdf.feedback import constants
from squidpdf.feedback.errors import (
    FeedbackNotSent,
    FeedbackTooLong,
    NoFeedback,
    NotAReplyAddress,
)
from squidpdf.feedback.types import Feedback, FeedbackLimits, FeedbackSent


def limits_of(accounts: Accounts | None) -> FeedbackLimits | None:
    if accounts is None or accounts.feedback_to is None:
        return None
    return FeedbackLimits(max_chars=constants.MAX_FEEDBACK_CHARS)


@dataclass(frozen=True, slots=True, eq=False)
class FeedbackController:
    accounts: Accounts | None

    async def send(
        self, feedback: Feedback, *, browser: str | None, language: str
    ) -> Reply[FeedbackSent]:
        accounts = self.accounts
        if accounts is None or accounts.feedback_to is None:
            raise NoFeedback()
        letter = _letter_to(accounts.feedback_to, feedback, browser=browser)
        await accounts.send_mail(partial(_send, accounts.mail, letter))
        sentence = words.render(Message("feedback_sent"), language)
        return Reply(
            FeedbackSent(sentence=sentence), words.language_headers(language), HTTPStatus.OK
        )


def _letter_to(to: str, feedback: Feedback, *, browser: str | None) -> Letter:
    text = feedback.text.strip()
    _check(feedback, text)
    reply_to = _reply_address_in(feedback)
    not_given = words.sentence("feedback_not_given")
    start = " ".join(text.split())[: constants.SUBJECT_START_CHARS]
    body = words.render(
        Message(
            "feedback_letter",
            {
                "text": text,
                "reply_to": reply_to or not_given,
                "screen": feedback.screen,
                "browser": (browser or not_given)[: constants.MAX_SENT_WITH_CHARS],
                "source_code": feedback.source_code or not_given,
                "request_ids": feedback.request_ids or [not_given],
            },
        )
    )
    subject = words.render(Message("feedback_subject", {"start": start}))
    return Letter(to, subject=subject, body=body, reply_to=reply_to)


def _check(feedback: Feedback, text: str) -> None:
    if len(text) > constants.MAX_FEEDBACK_CHARS:
        raise FeedbackTooLong(chars=constants.MAX_FEEDBACK_CHARS)
    # From here on the browser's own code prevents each, so each is said as its bug is.
    if not text:
        raise InvalidRequest(debug="no feedback in it")
    if len(feedback.request_ids) > constants.MAX_REQUEST_IDS:
        raise InvalidRequest(debug=f"{len(feedback.request_ids)} request ids")
    sent_with = [feedback.source_code, *feedback.request_ids]
    if any(len(part) > constants.MAX_SENT_WITH_CHARS for part in sent_with):
        raise InvalidRequest(debug="more sent with the feedback than a browser sends")
    if not all(part.isprintable() for part in sent_with):
        raise InvalidRequest(debug="sent with the feedback, something no browser sends")


def _reply_address_in(feedback: Feedback) -> str | None:
    typed = (feedback.reply_to or "").strip()
    if not typed:
        return None
    try:
        return checked_email(typed)
    except NotAnEmail as refused:
        raise NotAReplyAddress(debug=refused.debug) from None


def _send(mail: MailController, letter: Letter) -> None:
    try:
        mail.send_to_deployer(letter)
    except (MailNotSent, MailLimitReached) as refused:
        raise FeedbackNotSent(debug=refused.debug) from refused

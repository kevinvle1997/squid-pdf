from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

from squidpdf.accounts.users import UserStore
from squidpdf.core import LogController, LogEvent, Message, words

_log = LogController.for_module(__name__)


@dataclass(frozen=True, slots=True)
class Letter:
    to: str
    subject: str
    body: str
    reply_to: str | None = None


class Mailer(Protocol):
    def send(self, letter: Letter) -> None: ...


@dataclass(frozen=True, slots=True, eq=False)
class MailController:
    """None goes to an address that bounced for good: each bounce counts against the sender."""

    mailer: Mailer
    users: UserStore
    secret: bytes = field(repr=False)

    def send_sign_in_link(self, email: str, *, link: str, minutes: int, language: str) -> None:
        # Said as any address is, so no one learns which bounced; the log keeps it.
        if self._has_bounced(email):
            _log.write(LogEvent.MAIL_TO_BOUNCED_SKIPPED)
            return
        subject = words.render(Message("sign_in_subject"), language)
        body = words.render(
            Message("sign_in_letter", {"link": link, "minutes": minutes}), language
        )
        self.mailer.send(Letter(email, subject=subject, body=body))

    def send_feedback(
        self,
        written: str,
        *,
        to: str,
        reply_to: str | None,
        screen: str,
        build: str,
        browser: str | None,
        request_ids: list[str],
    ) -> None:
        """In English, the deployment's; never bounce-checked, as the address is its own."""
        none = words.render(Message("feedback_none"))
        subject = words.render(Message("feedback_subject", {"screen": screen}))
        body = words.render(
            Message(
                "feedback_letter",
                {
                    "written": written,
                    "reply_to": reply_to or none,
                    "screen": screen,
                    "build": build,
                    "browser": browser or none,
                    "request_ids": request_ids or none,
                },
            )
        )
        self.mailer.send(Letter(to, subject=subject, body=body, reply_to=reply_to))

    def _has_bounced(self, email: str) -> bool:
        return self.users.has_bounced(email, secret=self.secret)

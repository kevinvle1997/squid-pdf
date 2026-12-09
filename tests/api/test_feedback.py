from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from squidpdf.accounts.deployment import Accounts
from squidpdf.accounts.errors import MailNotSent
from squidpdf.accounts.mail import Letter, MailController, Mailer, brevo_mailer
from squidpdf.accounts.users import open_users
from squidpdf.feedback import constants
from tests.api.conftest import ONE_ADDRESS, OTHER_ADDRESS, OwnApp, browser_on
from tests.helpers import assert_equal, assert_in, assert_problem

_SECRET = b"a test's secret, long enough to sign with"
_DEPLOYER = "deployer@example.com"
_READER = "reader@example.com"
_BROWSER = "A browser's name, as it sends it"
_FEEDBACK: dict[str, object] = {
    "text": "  The last line of page 2\nmoved when I fixed a word.  ",
    "reply_to": f" {_READER.upper()} ",
    "screen": "editor",
    "source_code": "https://example.com/squid-pdf/tree/0123abc",
    "request_ids": ["0a1b2c3d", "4e5f6a7b"],
}


@dataclass(slots=True)
class _NotedMail:
    letters: list[Letter] = field(default_factory=list)

    def send(self, letter: Letter) -> None:
        self.letters.append(letter)


class _NoMail:
    def send(self, letter: Letter) -> None:
        raise MailNotSent(debug="the mail server is down")


def _accounts(
    tmp_path, mailer: Mailer, *, feedback_to: str | None = _DEPLOYER, invite_only: bool = False
) -> Accounts:
    users = open_users(tmp_path / "users.sqlite3")
    return Accounts(
        users,
        MailController(mailer, users, secret=_SECRET),
        secret=_SECRET,
        site="https://pdf.example.com",
        invite_only=invite_only,
        allowance=None,
        webhook_token=None,
        billing=None,
        feedback_to=feedback_to,
    )


@pytest.fixture
def mail(app: FastAPI, tmp_path, monkeypatch) -> _NotedMail:
    noted = _NotedMail()
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, noted))
    return noted


def test_feedback_is_emailed_to_the_deployments_address_to_be_answered_by_a_reply(
    mail, browser: Callable[[], TestClient]
):
    reader = browser()
    assert_equal(
        reader.get("/api/feedback").json(),
        {"max_chars": constants.MAX_FEEDBACK_CHARS},
        "feedback is offered, up to a length",
    )
    sent = reader.post("/api/feedback", json=_FEEDBACK, headers={"User-Agent": _BROWSER})
    assert_equal(sent.status_code, 200, "sent")
    assert_equal(sent.json(), {"sentence": "Sent. Thank you."}, "what the reader is told")
    [letter] = mail.letters
    assert_equal(letter.to, _DEPLOYER, "to the deployment's own address")
    assert_equal(letter.reply_to, _READER, "a reply goes to the reader, trimmed, lower case")
    assert_equal(
        letter.subject,
        "squid-pdf feedback: The last line of page 2 moved when I fixed a word.",
        "the subject starts as the feedback does, on one line",
    )
    assert_equal(
        letter.body,
        "The last line of page 2\nmoved when I fixed a word.\n\n"
        f"Reply to: {_READER}\nSent from: editor\nBrowser: {_BROWSER}\n"
        "Source code: https://example.com/squid-pdf/tree/0123abc\n"
        "Requests: 0a1b2c3d 4e5f6a7b",
        "the feedback, then what the browser sent with it",
    )


def test_feedback_with_no_reply_address_or_requests_says_so_in_its_email(
    mail, browser: Callable[[], TestClient]
):
    bare = _FEEDBACK | {"reply_to": None, "request_ids": [], "source_code": ""}
    sent = browser().post("/api/feedback", json=bare, headers={"User-Agent": ""})
    assert_equal(sent.status_code, 200, "sent")
    [letter] = mail.letters
    assert_equal(letter.reply_to, None, "no reply address")
    assert_in("Reply to: not given\n", letter.body, "said, in the email")
    assert_in("Requests: not given", letter.body, "said of the requests too")


@pytest.mark.parametrize(
    ("changed", "said", "status"),
    [
        ({"text": "a" * (constants.MAX_FEEDBACK_CHARS + 1)}, "feedback_too_long", 422),
        ({"reply_to": "reader at example.com"}, "not_a_reply_address", 422),
        ({"reply_to": f"{_READER}\nBcc: {_DEPLOYER}"}, "not_a_reply_address", 422),
        ({"text": " \n "}, "invalid_request", 400),
        ({"screen": "elsewhere"}, "invalid_request", 400),
        (
            {"request_ids": ["0a"] * (constants.MAX_REQUEST_IDS + 1)},
            "invalid_request",
            400,
        ),
        ({"request_ids": ["0a\nBcc: someone"]}, "invalid_request", 400),
        ({"source_code": "h" * (constants.MAX_SENT_WITH_CHARS + 1)}, "invalid_request", 400),
    ],
    ids=[
        "longer than feedback may be",
        "a reply address that isn't one",
        "a reply address with a second header after it",
        "nothing written",
        "a screen the app hasn't",
        "more request ids than a browser keeps",
        "a request id with a line break",
        "a source link longer than any",
    ],
)
def test_feedback_that_cannot_be_sent_as_it_is_says_why_and_is_not_sent(
    mail, browser: Callable[[], TestClient], changed, said, status
):
    assert_problem(browser().post("/api/feedback", json=_FEEDBACK | changed), said, status)
    assert_equal(mail.letters, [], "emails sent")


def test_a_copy_with_no_address_for_feedback_offers_none_and_takes_none(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    reader = browser()
    assert_equal(reader.get("/api/feedback").json(), None, "with no accounts")
    assert_problem(reader.post("/api/feedback", json=_FEEDBACK), "no_feedback", 404)
    noted = _NotedMail()
    accounts = _accounts(tmp_path, noted, feedback_to=None)
    monkeypatch.setattr(app.state, "accounts", accounts)
    assert_equal(reader.get("/api/feedback").json(), None, "with accounts and no address")
    assert_problem(reader.post("/api/feedback", json=_FEEDBACK), "no_feedback", 404)
    assert_equal(noted.letters, [], "emails sent")


def test_feedback_the_mailer_cannot_send_says_so(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, _NoMail()))
    assert_problem(browser().post("/api/feedback", json=_FEEDBACK), "feedback_not_sent", 503)


def test_feedback_through_brevo_names_the_reply_address_as_its_api_asks(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    asked: list[httpx.Request] = []

    def brevo(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(201, json={"messageId": "<1@smtp-relay.mailin.fr>"})

    mailer = brevo_mailer(
        "a-brevo-key", sender="sign-in@example.com", transport=httpx.MockTransport(brevo)
    )
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, mailer))
    reader = browser()
    assert_equal(reader.post("/api/feedback", json=_FEEDBACK).status_code, 200, "sent")
    no_address = _FEEDBACK | {"reply_to": ""}
    assert_equal(reader.post("/api/feedback", json=no_address).status_code, 200, "sent")
    with_address, without = (json.loads(request.content) for request in asked)
    assert_equal(with_address["to"], [{"email": _DEPLOYER}], "to")
    assert_equal(with_address["replyTo"], {"email": _READER}, "a reply's address")
    assert_equal("replyTo" in without, False, "a reply address, where none was given")


def test_feedback_is_taken_only_from_the_invited_where_only_they_get_in(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    noted = _NotedMail()
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, noted, invite_only=True))
    stranger = browser()
    assert_problem(stranger.post("/api/feedback", json=_FEEDBACK), "invited_only", 401)
    assert_equal(noted.letters, [], "emails sent")
    assert_equal(
        stranger.get("/api/feedback").json(),
        {"max_chars": constants.MAX_FEEDBACK_CHARS},
        "what the sign-in page may ask before anyone is signed in",
    )


def _taking_feedback(own_app: OwnApp, tmp_path) -> _NotedMail:
    noted = _NotedMail()
    own_app.monkeypatch.setattr(own_app.app.state, "accounts", _accounts(tmp_path, noted))
    return noted


def test_an_address_past_its_feedback_an_hour_is_told_to_wait_and_others_are_not(
    own_app: OwnApp, tmp_path
):
    noted = _taking_feedback(own_app, tmp_path)
    with own_app.started(FEEDBACK_PER_HOUR=1) as server:
        first = browser_on(server, client=(ONE_ADDRESS, 1))
        other = browser_on(server, client=(OTHER_ADDRESS, 1))
        assert_equal(first.post("/api/feedback", json=_FEEDBACK).status_code, 200, "one")
        refused = first.post("/api/feedback", json=_FEEDBACK)
        assert_problem(refused, "feedback_limit_reached", 429)
        assert_equal(other.post("/api/feedback", json=_FEEDBACK).status_code, 200, "another's")
    assert_equal(len(noted.letters), 2, "emails sent")


def test_feedback_from_everyone_stops_at_its_hourly_limit_whoever_sends_it(
    own_app: OwnApp, tmp_path
):
    noted = _taking_feedback(own_app, tmp_path)
    with own_app.started(FEEDBACK_PER_HOUR_FROM_ALL=1) as server:
        first = browser_on(server, client=(ONE_ADDRESS, 1))
        other = browser_on(server, client=(OTHER_ADDRESS, 1))
        assert_equal(first.post("/api/feedback", json=_FEEDBACK).status_code, 200, "one")
        refused = other.post("/api/feedback", json=_FEEDBACK)
        assert_problem(refused, "feedback_limit_reached", 429)
    assert_equal(len(noted.letters), 1, "emails sent")

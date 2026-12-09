from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from squidpdf.accounts.deployment import Accounts
from squidpdf.accounts.mail import Letter, MailController, Mailer, SmtpMailer, brevo_mailer
from squidpdf.accounts.users import open_users
from squidpdf.api.app import create_app
from squidpdf.feedback import constants
from tests.api.conftest import BASE_URL, ONE_ADDRESS, OTHER_ADDRESS, browser_on, upload
from tests.helpers import assert_equal, assert_in, assert_problem, assert_true

_SECRET = b"a test's secret, long enough to sign with"
_INBOX = "inbox@example.com"
_READER = "reader@example.com"
_COMMIT = "0123456789abcdef0123456789abcdef01234567"
_BROWSER = "Mozilla/5.0 (a test's browser)"


@dataclass(slots=True)
class _NotedMail:
    letters: list[Letter] = field(default_factory=list)

    def send(self, letter: Letter) -> None:
        self.letters.append(letter)


def _accounts(
    tmp_path, mailer: Mailer, *, feedback_to: str | None = _INBOX, invite_only: bool = False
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


def _feedback(**more: object) -> dict:
    return {
        "written": "The date on page 2 came out in the wrong font.",
        "reply_to": None,
        "screen": "editor",
        "build": _COMMIT,
        "request_ids": ["0a1b2c3d", "4e5f6a7b"],
    } | more


def test_feedback_arrives_with_its_reply_address_and_the_facts_that_find_its_log_lines(
    mail, browser: Callable[[], TestClient]
):
    reader = browser()
    assert_equal(reader.get("/api/feedback").json(), {"offered": True}, "offered")
    sent = reader.post(
        "/api/feedback",
        json=_feedback(reply_to=f" {_READER.upper()} "),
        headers={"User-Agent": _BROWSER},
    )
    assert_equal(sent.status_code, 200, "sent, and waited for")
    assert_equal(sent.json(), {"sentence": "Sent. Thank you."}, "said in the dialog")
    [letter] = mail.letters
    assert_equal(letter.to, _INBOX, "to the deployment's own inbox")
    assert_equal(letter.reply_to, _READER, "Reply answers the address typed")
    assert_in("editor", letter.subject, "the subject says where it came from")
    for said in ("The date on page 2", _COMMIT, _BROWSER, "0a1b2c3d, 4e5f6a7b"):
        assert_in(said, letter.body, "the letter")
    reader.post("/api/feedback", json=_feedback(screen="landing", request_ids=[]))
    unsigned = mail.letters[-1]
    assert_equal(unsigned.reply_to, None, "no address given, none to reply to")
    assert_in("Reply to: none", unsigned.body, "the letter says there's none")


def test_feedback_from_a_browser_with_a_document_open_carries_nothing_of_it(
    mail, browser: Callable[[], TestClient], pdf_bytes
):
    reader = browser()
    doc = upload(reader, pdf_bytes).json()
    reader.post("/api/feedback", json=_feedback())
    [letter] = mail.letters
    for span in doc["spans"]:
        if len(span["text"].strip()) > 3:
            assert_true(span["text"] not in letter.body, f"a span's text: {span['text']!r}")
    assert_true(doc["id"] not in letter.body + letter.subject, "the document's id")


def test_feedback_a_mail_server_cannot_take_says_so_and_brevo_honours_the_reply_address(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    # Nothing listens on port 1 of this machine: the connection is refused at once.
    unreachable = SmtpMailer(
        "127.0.0.1", 1, security="starttls", user="u", password="p", sender="from@example.com"
    )
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, unreachable))
    assert_problem(browser().post("/api/feedback", json=_feedback()), "mail_not_sent", 503)
    asked: list[httpx.Request] = []

    def brevo(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(201, json={"messageId": "<1@smtp-relay.mailin.fr>"})

    mailer = brevo_mailer(
        "a-brevo-key",
        sender="squid-pdf <from@example.com>",
        transport=httpx.MockTransport(brevo),
    )
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, mailer))
    browser().post("/api/feedback", json=_feedback(reply_to=_READER))
    [request] = asked
    body = json.loads(request.content)
    assert_equal(body["to"], [{"email": _INBOX}], "to")
    assert_equal(body["replyTo"], {"email": _READER}, "Reply answers the address typed")


def test_feedback_too_long_or_to_no_address_is_refused_and_nothing_is_sent(
    mail, browser: Callable[[], TestClient]
):
    reader = browser()
    too_long = _feedback(written="x" * (constants.MOST_CHARS + 1))
    assert_problem(reader.post("/api/feedback", json=too_long), "feedback_too_long", 422)
    not_an_address = _feedback(reply_to="two words@example.com")
    assert_problem(reader.post("/api/feedback", json=not_an_address), "not_an_email", 422)
    for forged in (
        {"build": "not a commit"},
        {"request_ids": ["0a1b2c3d"] * 11},
        {"screen": "the crash screen"},
    ):
        refused = reader.post("/api/feedback", json=_feedback(**forged))
        assert_problem(refused, "invalid_request", 400)
    assert_equal(mail.letters, [], "nothing went")
    at_most = reader.post("/api/feedback", json=_feedback(written="x" * constants.MOST_CHARS))
    assert_equal(at_most.status_code, 200, "at the limit, sent")


def test_feedback_past_an_address_a_minute_or_the_whole_server_an_hour_is_told_to_wait(
    tmp_path, own_app
):
    noted = _NotedMail()
    own_app.app.state.accounts = _accounts(tmp_path, noted)
    with own_app.started(FEEDBACK_PER_MINUTE=1, FEEDBACK_PER_HOUR=2) as server:
        reader = browser_on(server, client=(ONE_ADDRESS, 1))
        neighbour = browser_on(server, client=(OTHER_ADDRESS, 1))
        far_off = browser_on(server, client=("192.0.2.7", 1))
        assert_equal(reader.post("/api/feedback", json=_feedback()).status_code, 200, "first")
        again = reader.post("/api/feedback", json=_feedback())
        assert_problem(again, "rate_limited", 429)
        assert_equal(neighbour.post("/api/feedback", json=_feedback()).status_code, 200, "two")
        everyone = far_off.post("/api/feedback", json=_feedback())
        assert_problem(everyone, "mail_limit_reached", 503)
    assert_equal(len(noted.letters), 2, "sent, of the server's two an hour")


def test_invite_only_a_stranger_cannot_send_feedback(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    noted = _NotedMail()
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, noted, invite_only=True))
    stranger = browser()
    assert_equal(stranger.get("/api/feedback").json(), {"offered": True}, "read by anyone")
    assert_problem(stranger.post("/api/feedback", json=_feedback()), "invited_only", 401)
    assert_equal(noted.letters, [], "nothing went")


def test_a_server_with_no_feedback_inbox_offers_none(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    reader = browser()
    assert_equal(reader.get("/api/feedback").json(), {"offered": False}, "no accounts")
    assert_problem(reader.post("/api/feedback", json=_feedback()), "no_feedback", 404)
    noted = _NotedMail()
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, noted, feedback_to=None))
    assert_equal(reader.get("/api/feedback").json(), {"offered": False}, "no inbox named")
    assert_problem(reader.post("/api/feedback", json=_feedback()), "no_feedback", 404)


def test_a_feedback_inbox_named_in_the_environment_is_offered(tmp_path, monkeypatch):
    deployed = {
        "SQUIDPDF_DATABASE": str(tmp_path / "users.sqlite3"),
        "SQUIDPDF_SECRET": _SECRET.decode(),
        "SQUIDPDF_SITE": "https://pdf.example.com",
        "SQUIDPDF_MAIL_FROM": "squid-pdf <from@example.com>",
        "SQUIDPDF_BREVO_KEY": "a-brevo-key",
        "SQUIDPDF_FEEDBACK_TO": f" {_INBOX.upper()} ",
    }
    for name, value in deployed.items():
        monkeypatch.setenv(name, value)
    app = create_app()
    assert_equal(app.state.accounts.feedback_to, _INBOX, "read, trimmed and in lower case")
    offered = TestClient(app, base_url=BASE_URL).get("/api/feedback").json()
    assert_equal(offered, {"offered": True}, "offered")

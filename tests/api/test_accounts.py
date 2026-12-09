from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import Callable
from concurrent.futures import Executor, Future, ThreadPoolExecutor
from dataclasses import dataclass, field

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from squidpdf.accounts.deployment import Accounts, AccountsUnset, Allowance
from squidpdf.accounts.errors import MonthlyDocumentsUsed
from squidpdf.accounts.mail import Letter, MailController, Mailer, SmtpMailer, brevo_mailer
from squidpdf.accounts.metering import AccountMeters
from squidpdf.accounts.signed import signed
from squidpdf.accounts.users import open_users
from squidpdf.api.app import create_app
from tests.api.conftest import BASE_URL, ONE_ADDRESS, OTHER_ADDRESS, browser_on, upload
from tests.helpers import assert_equal, assert_in, assert_problem, assert_true

_SECRET = b"a test's secret, long enough to sign with"
_SITE = "https://pdf.example.com"
_EMAIL = "reader@example.com"
_WEBHOOK_TOKEN = b"the token Brevo's webhook sends, long enough"
_BREVOS_TOKEN = {"Authorization": f"Bearer {_WEBHOOK_TOKEN.decode()}"}


@dataclass(slots=True)
class _NotedMail:
    letters: list[Letter] = field(default_factory=list)

    def send(self, letter: Letter) -> None:
        self.letters.append(letter)


class _RightAway(Executor):
    """An invite-only link goes out after its reply; run at once, it's noted first."""

    def submit[T](self, fn: Callable[..., T], /, *args: object, **kwargs: object) -> Future[T]:
        done: Future[T] = Future()
        try:
            done.set_result(fn(*args, **kwargs))
        except Exception as failed:  # noqa: BLE001 (handed back, as a thread's future would)
            done.set_exception(failed)
        return done


def _accounts(
    tmp_path,
    mailer: Mailer,
    *,
    invite_only: bool = False,
    allowance: Allowance | None = None,
    mail_threads: Executor | None = None,
) -> Accounts:
    users = open_users(tmp_path / "users.sqlite3")
    return Accounts(
        users,
        MailController(mailer, users, secret=_SECRET),
        secret=_SECRET,
        site=_SITE,
        invite_only=invite_only,
        allowance=allowance,
        webhook_token=_WEBHOOK_TOKEN,
        billing=None,
        feedback_to=None,
        mail_threads=_RightAway() if mail_threads is None else mail_threads,
    )


def _keeping_accounts(
    app: FastAPI,
    tmp_path,
    monkeypatch,
    *,
    invite_only: bool,
    allowance: Allowance | None = None,
) -> _NotedMail:
    noted = _NotedMail()
    accounts = _accounts(tmp_path, noted, invite_only=invite_only, allowance=allowance)
    monkeypatch.setattr(app.state, "accounts", accounts)
    if allowance is not None:
        monkeypatch.setattr(app.state, "meters", AccountMeters(accounts, allowance))
    return noted


@pytest.fixture
def mail(app: FastAPI, tmp_path, monkeypatch) -> _NotedMail:
    return _keeping_accounts(app, tmp_path, monkeypatch, invite_only=False)


@pytest.fixture
def invited_mail(app: FastAPI, tmp_path, monkeypatch) -> _NotedMail:
    return _keeping_accounts(app, tmp_path, monkeypatch, invite_only=True)


def _token_in(letter: Letter) -> str:
    link = next(line for line in letter.body.splitlines() if line.startswith(_SITE))
    assert_true(
        link.startswith(f"{_SITE}/sign-in#"), f"the link opens the sign-in page: {link}"
    )
    return link.partition("#")[2]


def test_a_link_by_email_signs_a_browser_in_and_makes_its_account(
    mail, browser: Callable[[], TestClient]
):
    reader, other = browser(), browser()
    assert_equal(
        reader.get("/api/account").json(),
        {"offered": True, "invite_only": False, "takes_payment": False, "signed_in": None},
        "before",
    )
    sent = reader.post("/api/account/link", json={"email": f"  {_EMAIL.upper()} "})
    assert_equal(sent.status_code, 202, "the link is on its way")
    assert_in(_EMAIL, sent.json()["sentence"], "the sentence names where it went")
    [letter] = mail.letters
    assert_equal(letter.to, _EMAIL, "the address, trimmed and in lower case")
    signed_in = reader.post("/api/account/sign-in", json={"token": _token_in(letter)})
    expected = {
        "offered": True,
        "invite_only": False,
        "takes_payment": False,
        "signed_in": {
            "email": _EMAIL,
            "is_unlimited": False,
            "paid_until": None,
            "has_billing": False,
            "documents_left": None,
        },
    }
    assert_equal(signed_in.json(), expected, "signed in")
    assert_in("HttpOnly", signed_in.headers["set-cookie"], "script never reads the cookie")
    assert_in("SameSite=Strict", signed_in.headers["set-cookie"], "no other site sends it")
    assert_equal(reader.get("/api/account").json(), expected, "still signed in")
    assert_equal(other.get("/api/account").json()["signed_in"], None, "another browser isn't")
    signed_out = reader.post("/api/account/sign-out")
    assert_equal(signed_out.json()["signed_in"], None, "signed out")
    assert_equal(reader.get("/api/account").json()["signed_in"], None, "and stays out")


def test_a_link_signs_in_once_and_one_past_its_time_altered_or_sent_before_it_signs_no_one_in(
    mail, browser: Callable[[], TestClient]
):
    reader, other = browser(), browser()
    past = signed(_EMAIL, purpose="link", until=1, secret=_SECRET)
    cookie = signed(_EMAIL, purpose="signed_in", until=2**40, secret=_SECRET)
    earlier = signed(_EMAIL, purpose="link", until=int(time.time()) + 100, secret=_SECRET)
    reader.post("/api/account/link", json={"email": _EMAIL})
    whole = _token_in(mail.letters[0])
    altered = whole[:-2] + ("AA" if not whole.endswith("AA") else "BB")
    for token in (past, cookie, altered, "not a token", "a.\u00e9"):
        refused = reader.post("/api/account/sign-in", json={"token": token})
        assert_problem(refused, "link_expired", 400)
    assert_equal(reader.get("/api/account").json()["signed_in"], None, "nobody signed in")
    reader.cookies.set("__Host-signed-in", "a.\u00e9", domain="testserver")
    assert_equal(reader.get("/api/account").json()["signed_in"], None, "a forged cookie")
    signed_in = reader.post("/api/account/sign-in", json={"token": whole})
    assert_equal(signed_in.status_code, 200, "the link, used once")
    for token in (whole, earlier):
        assert_problem(
            other.post("/api/account/sign-in", json={"token": token}), "link_expired", 400
        )
    assert_equal(other.get("/api/account").json()["signed_in"], None, "the second browser")


def test_a_link_sent_through_brevo_goes_as_its_api_asks(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    asked: list[httpx.Request] = []

    def brevo(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(201, json={"messageId": "<1@smtp-relay.mailin.fr>"})

    mailer = brevo_mailer(
        "a-brevo-key",
        sender="squid-pdf <sign-in@example.com>",
        transport=httpx.MockTransport(brevo),
    )
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, mailer))
    sent = browser().post("/api/account/link", json={"email": _EMAIL})
    assert_equal(sent.status_code, 202, "the link is on its way")
    [request] = asked
    assert_equal(str(request.url), "https://api.brevo.com/v3/smtp/email", "where it went")
    assert_equal(request.headers["api-key"], "a-brevo-key", "the account's key")
    body = json.loads(request.content)
    assert_equal(body["sender"], {"name": "squid-pdf", "email": "sign-in@example.com"}, "from")
    assert_equal(body["to"], [{"email": _EMAIL}], "to")
    assert_in(f"{_SITE}/sign-in#", body["textContent"], "the link, in the letter")


def _brevo_past_its_limit() -> Mailer:
    def brevo(request: httpx.Request) -> httpx.Response:
        return httpx.Response(402, json={"code": "not_enough_credits"})

    return brevo_mailer("k", sender="sign-in@example.com", transport=httpx.MockTransport(brevo))


def _smtp_nobody_listens_on() -> Mailer:
    # Nothing listens on port 1 of this machine: the connection is refused at once.
    return SmtpMailer(
        "127.0.0.1", 1, security="starttls", user="u", password="p", sender="from@example.com"
    )


@pytest.mark.parametrize(
    ("mailer", "said"),
    [(_smtp_nobody_listens_on, "mail_not_sent"), (_brevo_past_its_limit, "mail_limit_reached")],
    ids=["a mail server that can't be reached", "Brevo past its sending limit"],
)
def test_a_link_that_cannot_be_sent_says_whether_to_wait(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient], mailer, said
):
    monkeypatch.setattr(app.state, "accounts", _accounts(tmp_path, mailer()))
    assert_problem(browser().post("/api/account/link", json={"email": _EMAIL}), said, 503)


_SET_WRONG: dict[str, tuple[dict[str, str | None], str]] = {
    "no secret": ({"SQUIDPDF_SECRET": None}, "SQUIDPDF_SECRET"),
    "a sender that is not one address": (
        {"SQUIDPDF_MAIL_FROM": "squid-pdf sign-in@example.com"},
        "not one address",
    ),
    "Brevo beside a mail server": (
        {"SQUIDPDF_SMTP_HOST": "mail.example.com"},
        "both name a way to send mail",
    ),
    "an allowance with no accounts": (
        {"SQUIDPDF_DATABASE": None, "SQUIDPDF_FREE_DOCUMENTS": "1"},
        "SQUIDPDF_DATABASE",
    ),
    "one number of an allowance's two": ({"SQUIDPDF_FREE_DOCUMENTS": "1"}, "neither"),
    "feedback with no accounts": (
        {"SQUIDPDF_DATABASE": None, "SQUIDPDF_FEEDBACK_TO": "inbox@example.com"},
        "SQUIDPDF_DATABASE",
    ),
    "feedback to more than one address": (
        {"SQUIDPDF_FEEDBACK_TO": "inbox@example.com, other@example.com"},
        "not one address",
    ),
}


def test_accounts_set_up_whole_are_offered_and_set_up_wrong_stop_the_start(
    tmp_path, monkeypatch
):
    whole = {
        "SQUIDPDF_DATABASE": str(tmp_path / "users.sqlite3"),
        "SQUIDPDF_SECRET": _SECRET.decode(),
        "SQUIDPDF_SITE": _SITE,
        "SQUIDPDF_MAIL_FROM": "squid-pdf <sign-in@example.com>",
        "SQUIDPDF_BREVO_KEY": "a-brevo-key",
    }
    for name, value in whole.items():
        monkeypatch.setenv(name, value)
    assert_equal(
        TestClient(create_app(), base_url=BASE_URL).get("/api/account").json()["offered"],
        True,
        "with a Brevo key and no mail server",
    )
    for changed, refused_for in _SET_WRONG.values():
        with monkeypatch.context() as setting:
            for changed_name, changed_value in changed.items():
                if changed_value is None:
                    setting.delenv(changed_name)
                else:
                    setting.setenv(changed_name, changed_value)
            with pytest.raises(AccountsUnset, match=refused_for):
                create_app()


def test_a_hard_bounce_stops_links_to_the_address_until_it_is_invited_again(
    invited_mail, app: FastAPI, browser: Callable[[], TestClient]
):
    users = app.state.accounts.users
    users.invite(_EMAIL, now=0, is_unlimited=False, secret=_SECRET)
    reader, brevo = browser(), browser()
    bounced = {"event": "hard_bounce", "email": _EMAIL.upper(), "reason": "no such mailbox"}
    for stranger in ({}, {"Authorization": "Bearer a guess"}):
        for body in (bounced, {"not": "an event"}):
            refused = brevo.post("/api/account/mail-events", json=body, headers=stranger)
            assert_problem(refused, "not_found", 404)
    delivered = {"event": "delivered", "email": _EMAIL}
    noted = brevo.post("/api/account/mail-events", json=delivered, headers=_BREVOS_TOKEN)
    assert_equal(noted.status_code, 204, "heard, and no news")
    reader.post("/api/account/link", json={"email": _EMAIL})
    assert_equal(len(invited_mail.letters), 1, "a delivered letter stops nothing")
    # Batched, as Brevo's webhook may send them.
    noted = brevo.post(
        "/api/account/mail-events", json=[delivered, bounced], headers=_BREVOS_TOKEN
    )
    assert_equal(noted.status_code, 204, "noted")
    sent = reader.post("/api/account/link", json={"email": _EMAIL})
    assert_equal(sent.status_code, 202, "said the same as any address")
    assert_equal(len(invited_mail.letters), 1, "nothing more went to a bounced address")
    users.invite(_EMAIL, now=1, is_unlimited=False, secret=_SECRET)
    reader.post("/api/account/link", json={"email": _EMAIL})
    assert_equal(len(invited_mail.letters), 2, "invited again, links go to it again")


def test_a_table_made_before_bounces_used_links_and_billing_were_kept_opens_with_none(tmp_path):
    path = tmp_path / "users.sqlite3"
    with sqlite3.connect(path) as old:
        old.execute(
            "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL,"
            " created_at INTEGER NOT NULL, is_unlimited BOOLEAN NOT NULL,"
            " month TEXT, counted TEXT NOT NULL)"
        )
        old.execute("INSERT INTO users VALUES ('an-id', ?, 0, 0, NULL, '')", (_EMAIL,))
    old.close()
    kept = open_users(path).find(_EMAIL)
    assert_equal(kept is None, False, "the account is kept")
    assert_equal(None if kept is None else kept.bounced_at, None, "never bounced")
    assert_equal(None if kept is None else kept.paid_until, None, "never paid")
    assert_true(open_users(path).spend_link(_EMAIL, until=1), "its first link is unused")
    open_users(path)


def test_a_server_with_no_database_offers_no_accounts(browser: Callable[[], TestClient]):
    reader = browser()
    assert_equal(
        reader.get("/api/account").json(),
        {"offered": False, "invite_only": False, "takes_payment": False, "signed_in": None},
        "state",
    )
    assert_problem(reader.post("/api/account/link", json={"email": _EMAIL}), "no_accounts", 404)
    assert_problem(reader.post("/api/account/sign-in", json={"token": "x"}), "no_accounts", 404)


def test_an_address_past_its_links_a_minute_or_an_inbox_past_its_own_is_told_to_wait(
    tmp_path, own_app
):
    noted = _NotedMail()
    own_app.app.state.accounts = _accounts(tmp_path, noted)
    with own_app.started(LINKS_PER_MINUTE=2, LINKS_PER_INBOX=1) as server:
        reader = browser_on(server, client=(ONE_ADDRESS, 1))
        neighbour = browser_on(server, client=(OTHER_ADDRESS, 1))
        typo = browser_on(server, client=("192.0.2.7", 1))
        for not_one_address in ("two words@example.com", "a@b.com,c@d.com"):
            refused = typo.post("/api/account/link", json={"email": not_one_address})
            assert_problem(refused, "not_an_email", 422)
        for email in (_EMAIL, "other@example.com"):
            sent = reader.post("/api/account/link", json={"email": email})
            assert_equal(sent.status_code, 202, email)
        again = reader.post("/api/account/link", json={"email": "third@example.com"})
        assert_problem(again, "rate_limited", 429)
        same_inbox = neighbour.post("/api/account/link", json={"email": _EMAIL.upper()})
        assert_problem(same_inbox, "rate_limited", 429)
        another = neighbour.post("/api/account/link", json={"email": "another@example.com"})
        assert_equal(another.status_code, 202, "another inbox, from another address")
    sent_to = [letter.to for letter in noted.letters]
    assert_equal(sent_to, [_EMAIL, "other@example.com", "another@example.com"], "sent")


def test_invite_only_a_stranger_opens_nothing_until_invited_and_signed_in(
    invited_mail, app: FastAPI, browser: Callable[[], TestClient], pdf_bytes
):
    reader = browser()
    state = reader.get("/api/account").json()
    assert_equal(state["invite_only"], True, "the landing knows to ask for a sign-in")
    assert_problem(upload(reader, pdf_bytes), "invited_only", 401)
    assert_problem(reader.get("/api/fonts"), "invited_only", 401)
    for open_path in ("/api/health", "/api/terms", "/api/account"):
        assert_equal(reader.get(open_path).status_code, 200, open_path)
    app.state.accounts.users.invite(_EMAIL, now=0, is_unlimited=False, secret=_SECRET)
    reader.post("/api/account/link", json={"email": _EMAIL})
    reader.post("/api/account/sign-in", json={"token": _token_in(invited_mail.letters[0])})
    assert_equal(upload(reader, pdf_bytes).status_code, 201, "signed in, the upload is read")
    reader.post("/api/account/sign-out")
    assert_problem(upload(reader, pdf_bytes), "invited_only", 401)


def test_invite_only_an_address_no_one_invited_gets_no_link_and_hears_what_the_invited_do(
    invited_mail, app: FastAPI, browser: Callable[[], TestClient]
):
    app.state.accounts.users.invite(_EMAIL, now=0, is_unlimited=False, secret=_SECRET)
    stranger = browser().post("/api/account/link", json={"email": "stranger@example.com"})
    invited = browser().post("/api/account/link", json={"email": _EMAIL})
    for sent in (stranger, invited):
        assert_equal(sent.status_code, 202, "the same reply")
        assert_in("If ", sent.json()["sentence"], "said as a condition")
    assert_equal([letter.to for letter in invited_mail.letters], [_EMAIL], "letters sent")
    token = signed("stranger@example.com", purpose="link", until=2**40, secret=_SECRET)
    refused = browser().post("/api/account/sign-in", json={"token": token})
    assert_problem(refused, "not_invited", 403)


@dataclass(slots=True)
class _HeldMail:
    open: threading.Event = field(default_factory=threading.Event)
    letters: list[Letter] = field(default_factory=list)

    def send(self, letter: Letter) -> None:
        self.open.wait(timeout=10)
        self.letters.append(letter)


def test_invite_only_a_link_is_answered_before_its_mail_goes_so_the_wait_tells_nothing(
    app: FastAPI, tmp_path, monkeypatch, browser: Callable[[], TestClient]
):
    held = _HeldMail()
    with ThreadPoolExecutor(1) as mail_threads:
        accounts = _accounts(tmp_path, held, invite_only=True, mail_threads=mail_threads)
        accounts.users.invite(_EMAIL, now=0, is_unlimited=False, secret=_SECRET)
        monkeypatch.setattr(app.state, "accounts", accounts)
        sent = browser().post("/api/account/link", json={"email": _EMAIL})
        assert_equal(sent.status_code, 202, "answered, the mail server still holding it")
        assert_equal(held.letters, [], "the letter, as the reply came")
        held.open.set()
    assert_equal([letter.to for letter in held.letters], [_EMAIL], "sent after it")


@pytest.fixture
def metered_mail(app: FastAPI, tmp_path, monkeypatch) -> _NotedMail:
    allowance = Allowance(free=2, monthly=3)
    return _keeping_accounts(app, tmp_path, monkeypatch, invite_only=False, allowance=allowance)


def _documents_left(reader: TestClient) -> dict[str, int] | None:
    return reader.get("/api/account").json()["signed_in"]["documents_left"]


def _files(pdf_bytes: bytes, count: int) -> list[bytes]:
    return [pdf_bytes + f"\n% file {number}\n".encode() for number in range(count)]


def _sign_in(reader: TestClient, mail: _NotedMail, email: str = _EMAIL) -> None:
    reader.post("/api/account/link", json={"email": email})
    signed_in = reader.post("/api/account/sign-in", json={"token": _token_in(mail.letters[-1])})
    assert_equal(signed_in.status_code, 200, "signed in")


def _sign_in_a_moment_later(reader: TestClient, email: str = _EMAIL) -> None:
    """Asked for in the same second, it would be the very same link, and used already."""
    later = signed(email, purpose="link", until=int(time.time()) + 1000, secret=_SECRET)
    signed_in = reader.post("/api/account/sign-in", json={"token": later})
    assert_equal(signed_in.status_code, 200, "signed in")


def test_with_no_account_a_browser_opens_its_free_documents_once_each_then_must_sign_in(
    metered_mail, browser: Callable[[], TestClient], pdf_bytes
):
    reader = browser()
    first, second, third = _files(pdf_bytes, 3)
    damaged = b"%PDF-1.7\nnot a PDF past its first line\n"
    assert_equal(upload(reader, damaged).status_code // 100, 4, "costs none of the allowance")
    for opened in (first, first, second, first):
        assert_equal(upload(reader, opened).status_code, 201, "opened")
    refused = upload(reader, third)
    assert_problem(refused, "free_documents_used", 403)
    assert_in("opens 3 a month", refused.json()["detail"], "says what an account opens")
    assert_equal(upload(browser(), third).status_code, 201, "another browser has its own")


def test_signed_in_an_account_opens_its_months_documents_starting_fresh(
    metered_mail, browser: Callable[[], TestClient], pdf_bytes
):
    reader = browser()
    files = _files(pdf_bytes, 6)
    for opened in files[:2]:
        upload(reader, opened)
    _sign_in(reader, metered_mail)
    assert_equal(_documents_left(reader), {"left": 3, "monthly": 3}, "said, before any")
    for opened in (*files[:2], files[2]):
        assert_equal(upload(reader, opened).status_code, 201, "this month's three")
    assert_equal(upload(reader, files[0]).status_code, 201, "one counted, opened again")
    assert_problem(upload(reader, files[3]), "monthly_documents_used", 403)
    assert_equal(_documents_left(reader), {"left": 0, "monthly": 3}, "said, once used")
    elsewhere = browser()
    _sign_in_a_moment_later(elsewhere)
    assert_problem(upload(elsewhere, files[4]), "monthly_documents_used", 403)


def test_an_unlimited_friend_opens_as_many_as_they_like(
    metered_mail, app: FastAPI, browser: Callable[[], TestClient], pdf_bytes
):
    app.state.accounts.users.invite(_EMAIL, now=0, is_unlimited=True, secret=_SECRET)
    reader = browser()
    _sign_in(reader, metered_mail)
    for opened in _files(pdf_bytes, 5):
        assert_equal(upload(reader, opened).status_code, 201, "past the month's three")
    assert_equal(_documents_left(reader), None, "no count where no limit applies")


def test_a_months_count_refuses_a_new_file_past_the_limit_and_starts_afresh_in_the_next(
    tmp_path,
):
    users = open_users(tmp_path / "users.sqlite3")
    user = users.joined(_EMAIL, now=0)
    users.count(user.id, "a", month="2026-10", limit=2)
    users.count(user.id, "b", month="2026-10", limit=2)
    # Refused by the count itself, so two uploads at once can't both pass.
    with pytest.raises(MonthlyDocumentsUsed):
        users.count(user.id, "c", month="2026-10", limit=2)
    users.count(user.id, "a", month="2026-10", limit=2)
    assert_equal(users.counted_in(user.id, month="2026-10"), {"a", "b"}, "October's")
    assert_equal(users.counted_in(user.id, month="2026-11"), set(), "November's, before any")
    users.count(user.id, "c", month="2026-11", limit=2)
    assert_equal(users.counted_in(user.id, month="2026-11"), {"c"}, "November's, after one")


def test_invite_only_a_removed_friend_is_let_go_from_every_browser_at_once(
    invited_mail, app: FastAPI, browser: Callable[[], TestClient], pdf_bytes
):
    users = app.state.accounts.users
    users.invite(_EMAIL, now=0, is_unlimited=False, secret=_SECRET)
    laptop, phone = browser(), browser()
    _sign_in(laptop, invited_mail)
    _sign_in_a_moment_later(phone)
    for signed_in in (laptop, phone):
        assert_equal(upload(signed_in, pdf_bytes).status_code, 201, "in, before removal")
    assert_equal(
        users.remove(_EMAIL, now=0, secret=_SECRET),
        "removed",
        "the account was there to remove",
    )
    for signed_in in (laptop, phone):
        assert_problem(upload(signed_in, pdf_bytes), "invited_only", 401)
        assert_equal(signed_in.get("/api/account").json()["signed_in"], None, "signed out")
    laptop.post("/api/account/link", json={"email": _EMAIL})
    assert_equal(len(invited_mail.letters), 1, "no link for an address no longer invited")


def test_a_removed_address_is_gone_from_the_file_not_only_the_table(tmp_path):
    database = tmp_path / "users.sqlite3"
    users = open_users(database)
    users.invite("secret-person@example.com", now=0, is_unlimited=False, secret=_SECRET)
    users.remove("secret-person@example.com", now=0, secret=_SECRET)
    kept = b"".join(path.read_bytes() for path in tmp_path.iterdir() if path.is_file())
    assert_equal(b"secret-person@example.com" in kept, False, "the address on disk")

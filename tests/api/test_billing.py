from __future__ import annotations

import hashlib
import hmac
import itertools
import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from squidpdf.accounts import constants
from squidpdf.accounts.billing.removal import remove_account
from squidpdf.accounts.billing.stripe_api import stripe_api
from squidpdf.accounts.billing.webhook import resync
from squidpdf.accounts.cookies import SIGNED_IN
from squidpdf.accounts.deployment import Accounts, AccountsUnset, Allowance, Billing
from squidpdf.accounts.mail import Letter, MailController
from squidpdf.accounts.metering import AccountMeters
from squidpdf.accounts.signed import signed
from squidpdf.accounts.types import BillingEvent
from squidpdf.accounts.users import UserStore, open_users
from squidpdf.api.app import create_app
from tests.api.conftest import upload
from tests.helpers import assert_close, assert_equal, assert_in, assert_problem

_SECRET = b"a test's secret, long enough to sign with"
_EMAIL = "payer@example.com"
_WEBHOOK_SECRET = b"whsec_a test's signing secret"
_CUSTOMER = "cus_test"
_PRICE = "price_monthly"
_MONTH_S = 30 * 24 * 60 * 60
_SITE = "https://pdf.example.com"
_MADE = {
    "/v1/customers": {"id": "cus_made"},
    "/v1/checkout/sessions": {"url": "https://checkout.stripe.com/c/pay/cs_test"},
    "/v1/billing_portal/sessions": {"url": "https://billing.stripe.com/p/session/test"},
}
_STRIPE = {
    "SQUIDPDF_STRIPE_KEY": "sk_test_key",
    "SQUIDPDF_STRIPE_WEBHOOK_SECRET": "whsec_x",
    "SQUIDPDF_STRIPE_PRICE": "price_monthly",
}


class _NoMail:
    def send(self, letter: Letter) -> None:
        raise AssertionError(f"no email in these tests, but one to {letter.to}")


@dataclass(slots=True)
class _Stripe:
    subscriptions: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    asked: list[httpx.Request] = field(default_factory=list)
    troubles: list[httpx.Response | Exception] = field(default_factory=list)
    charges: dict[str, str] = field(default_factory=dict)

    def answer(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request)
        if self.troubles:
            trouble = self.troubles.pop(0)
            if isinstance(trouble, Exception):
                raise trouble
            return trouble
        named = request.url.path.rsplit("/", 1)[-1]
        if request.method == "DELETE":
            return self._cancelled(named)
        if request.url.path.startswith("/v1/charges/"):
            return httpx.Response(200, json={"id": named, "customer": self.charges[named]})
        if request.method == "POST":
            return httpx.Response(200, json=_MADE[request.url.path])
        customer = request.url.params["customer"]
        listed = self.subscriptions.get(customer, [])
        return httpx.Response(200, json={"object": "list", "data": listed, "has_more": False})

    def _cancelled(self, subscription: str) -> httpx.Response:
        for each in itertools.chain.from_iterable(self.subscriptions.values()):
            if each["id"] == subscription and each["status"] != "canceled":
                each["status"] = "canceled"
                return httpx.Response(200, json=each)
        missing = {"type": "invalid_request_error", "code": "resource_missing"}
        return httpx.Response(404, json={"error": missing})

    def cancelled(self) -> list[tuple[str, dict[str, list[str]]]]:
        return [
            (each.url.path.rsplit("/", 1)[-1], parse_qs(each.content.decode()))
            for each in self.asked
            if each.method == "DELETE"
        ]

    def posted(self) -> list[tuple[str, dict[str, list[str]], str]]:
        return [
            (each.url.path, parse_qs(each.content.decode()), each.headers["Idempotency-Key"])
            for each in self.asked
            if each.method == "POST"
        ]


def _keeping_accounts(
    app: FastAPI, tmp_path, monkeypatch, *, billing: Billing | None
) -> UserStore:
    allowance = Allowance(free=1, monthly=1)
    store = open_users(tmp_path / "users.sqlite3")
    accounts = Accounts(
        store,
        MailController(_NoMail(), store, secret=_SECRET),
        secret=_SECRET,
        site=_SITE,
        invite_only=False,
        allowance=allowance,
        webhook_token=None,
        billing=billing,
        feedback_to=None,
    )
    monkeypatch.setattr(app.state, "accounts", accounts)
    monkeypatch.setattr(app.state, "meters", AccountMeters(accounts, allowance))
    return store


@pytest.fixture
def users(app: FastAPI, tmp_path, monkeypatch) -> UserStore:
    return _keeping_accounts(app, tmp_path, monkeypatch, billing=None)


@pytest.fixture
def stripe() -> _Stripe:
    return _Stripe()


@pytest.fixture
def paying(app: FastAPI, tmp_path, monkeypatch, stripe: _Stripe) -> UserStore:
    monkeypatch.setattr(constants, "STRIPE_FIRST_WAIT_S", 0)
    api = stripe_api("sk_test_key", transport=httpx.MockTransport(stripe.answer))
    billing = Billing(api, webhook_secret=_WEBHOOK_SECRET, price=_PRICE)
    return _keeping_accounts(app, tmp_path, monkeypatch, billing=billing)


def _webhook(
    reader: TestClient,
    event: str,
    *,
    kind: str = "customer.subscription.updated",
    customer: str | None = _CUSTOMER,
    charge: str | None = None,
    signed_at: int | None = None,
    secret: bytes = _WEBHOOK_SECRET,
) -> httpx.Response:
    at = int(time.time()) if signed_at is None else signed_at
    named = {"customer": customer, "charge": charge}
    about = {key: value for key, value in named.items() if value is not None}
    said = {"id": event, "type": kind, "created": at, "data": {"object": about}}
    payload = json.dumps(said).encode()
    signature = hmac.new(secret, f"{at}.".encode() + payload, hashlib.sha256).hexdigest()
    headers = {"Stripe-Signature": f"t={at},v1={signature}"}
    return reader.post("/api/account/billing-events", content=payload, headers=headers)


def _dispute_event(reader: TestClient, event: str) -> httpx.Response:
    kind = "charge.dispute.created"
    return _webhook(reader, event, kind=kind, customer=None, charge="ch_disputed")


def _subscription(
    status: str, *, until: int, account: str, subscription: str = "sub_test", created: int = 0
) -> dict[str, Any]:
    return {
        "id": subscription,
        "created": created,
        "status": status,
        "metadata": {"account": account},
        "items": {"data": [{"current_period_end": until}]},
    }


def _signed_in_as(reader: TestClient, users: UserStore, email: str = _EMAIL) -> str:
    user = users.joined(email, now=0)
    cookie = signed(user.id, purpose="signed_in", until=2**40, secret=_SECRET)
    reader.cookies.set(SIGNED_IN, cookie)
    return user.id


def _signed_in_customer(reader: TestClient, users: UserStore) -> str:
    account = _signed_in_as(reader, users)
    users.keep_customer(account, _CUSTOMER)
    return account


def _paid(account: str, *, event: str, until: int | None, paid_read_at: int) -> BillingEvent:
    return BillingEvent(
        event,
        type="customer.subscription.updated",
        created=0,
        customer="cus_test",
        account=account,
        outcome="applied",
        paid_until=until,
        paid_read_at=paid_read_at,
    )


def _files(pdf_bytes: bytes, count: int) -> list[bytes]:
    return [pdf_bytes + f"\n% file {number}\n".encode() for number in range(count)]


def test_a_paid_month_lifts_the_limit_until_paid_time_and_the_renewals_leeway_run_out(
    users, browser: Callable[[], TestClient], pdf_bytes
):
    reader = browser()
    account = _signed_in_as(reader, users)
    files = _files(pdf_bytes, 5)
    assert_equal(upload(reader, files[0]).status_code, 201, "the month's one")
    assert_problem(upload(reader, files[1]), "monthly_documents_used", 403)
    now = int(time.time())
    users.apply_billing(
        _paid(account, event="evt_paid", until=now + 3600, paid_read_at=1), now=now
    )
    assert_equal(upload(reader, files[1]).status_code, 201, "paid: past the month's one")
    signed_in = reader.get("/api/account").json()["signed_in"]
    assert_equal(signed_in["documents_left"], None, "no count while no limit applies")
    renewing = _paid(account, event="evt_renewing", until=now - 60, paid_read_at=2)
    users.apply_billing(renewing, now=now)
    assert_equal(upload(reader, files[2]).status_code, 201, "within the renewal's leeway")
    ran_out = now - constants.RENEWAL_LEEWAY_S - 60
    users.apply_billing(
        _paid(account, event="evt_unpaid", until=ran_out, paid_read_at=3), now=now
    )
    assert_problem(upload(reader, files[3]), "monthly_documents_used", 403)
    paid_again = _paid(account, event="evt_paid", until=now + 3600, paid_read_at=4)
    assert_equal(users.apply_billing(paid_again, now=now), None, "sent again, Stripe read anew")
    late = _paid(account, event="evt_late", until=now + 3600, paid_read_at=2)
    assert_equal(users.apply_billing(late, now=now), "superseded", "kept, not applied")
    assert_problem(upload(reader, files[4]), "monthly_documents_used", 403)


def test_a_subscription_stripe_tells_of_lifts_the_limit_and_a_failed_renewal_brings_it_back(
    paying, stripe, browser: Callable[[], TestClient], pdf_bytes
):
    reader = browser()
    account = _signed_in_customer(reader, paying)
    files = _files(pdf_bytes, 3)
    upload(reader, files[0])
    assert_problem(upload(reader, files[1]), "monthly_documents_used", 403)
    now = int(time.time())
    stripe.subscriptions[_CUSTOMER] = [
        _subscription("active", until=now + _MONTH_S, account=account)
    ]
    paid = _webhook(reader, "evt_paid", kind="checkout.session.completed")
    assert_equal(paid.status_code, 204, "heard")
    assert_equal(upload(reader, files[1]).status_code, 201, "past the month's one")
    [asked] = stripe.asked
    assert_equal(asked.headers["Authorization"], "Bearer sk_test_key", "the key")
    assert_equal(asked.headers["Stripe-Version"], constants.STRIPE_API_VERSION, "pinned")
    stripe.subscriptions[_CUSTOMER] = [
        _subscription("past_due", until=now + 2 * _MONTH_S, account=account)
    ]
    _webhook(reader, "evt_failed", kind="invoice.payment_failed")
    assert_problem(upload(reader, files[2]), "monthly_documents_used", 403)
    ledger = [(each.id, each.outcome, each.paid_until) for each in paying.ledger_of(account)]
    expected = [("evt_paid", "applied", now + _MONTH_S), ("evt_failed", "applied", None)]
    assert_equal(ledger, expected, "the ledger")


def test_an_event_not_signed_by_stripe_lately_is_not_found_and_changes_nothing(
    paying, browser: Callable[[], TestClient]
):
    reader = browser()
    account = _signed_in_customer(reader, paying)
    stale = int(time.time()) - constants.STRIPE_SIGNATURE_AGE_S - 60
    refused = [
        _webhook(reader, "evt_forged", secret=b"whsec_someone else's"),
        _webhook(reader, "evt_replayed", signed_at=stale),
        reader.post("/api/account/billing-events", content=b"{}"),
        # A time too long to be one, which Python's int refuses to read.
        reader.post(
            "/api/account/billing-events",
            content=b"{}",
            headers={"Stripe-Signature": f"t={'9' * 5000},v1=x"},
        ),
    ]
    good = _webhook(reader, "evt_good")
    altered = good.request.content.replace(b"evt_good", b"evt_bad")
    refused.append(
        reader.post(
            "/api/account/billing-events",
            content=altered,
            headers={"Stripe-Signature": good.request.headers["Stripe-Signature"]},
        )
    )
    for each in refused:
        assert_problem(each, "not_found", 404)
    assert_equal([each.id for each in paying.ledger_of(account)], ["evt_good"], "kept")


def test_stripe_failing_for_a_moment_is_asked_again_and_down_past_every_try_leaves_the_event(
    paying, stripe, browser: Callable[[], TestClient]
):
    reader = browser()
    account = _signed_in_customer(reader, paying)
    until = int(time.time()) + _MONTH_S
    stripe.subscriptions[_CUSTOMER] = [_subscription("active", until=until, account=account)]
    stripe.troubles = [httpx.Response(503)] * constants.STRIPE_ATTEMPTS
    assert_problem(_webhook(reader, "evt_paid"), "payments_unavailable", 503)
    assert_equal(paying.ledger_of(account), [], "nothing kept, for Stripe to send again")
    stripe.asked.clear()
    stripe.troubles = [httpx.ConnectError("no route to Stripe"), httpx.Response(500)]
    assert_equal(_webhook(reader, "evt_paid").status_code, 204, "heard, at the third try")
    assert_equal(len({str(each.url) for each in stripe.asked}), 1, "one request, sent again")
    assert_equal(len(stripe.asked), 3, "tries")
    assert_equal(paying.ledger_of(account)[0].paid_until, until, "set")
    assert_equal(_webhook(reader, "evt_paid").status_code, 204, "sent again, once kept")
    assert_equal(len(stripe.asked), 3, "Stripe asked of an event kept already")
    assert_equal(len(paying.ledger_of(account)), 1, "kept once")


def test_only_the_accounts_own_subscription_still_collected_lifts_the_limit(
    paying, stripe, browser: Callable[[], TestClient], caplog
):
    reader = browser()
    account = _signed_in_customer(reader, paying)
    until = int(time.time()) + _MONTH_S
    paused = _subscription("active", until=until, account=account) | {
        "pause_collection": {"behavior": "void"}
    }
    stripe.subscriptions[_CUSTOMER] = [
        _subscription("active", until=until, account="another account"),
        paused,
    ]
    with caplog.at_level(logging.WARNING, logger="squidpdf.accounts"):
        assert_equal(_webhook(reader, "evt_paid").status_code, 204, "heard")
    assert_equal(paying.ledger_of(account)[0].paid_until, None, "no paid time")
    assert_in("billing_subscribed_twice", caplog.text, "two billing at once, said")


def test_a_dispute_ends_the_accounts_own_subscription_at_once_and_brings_its_limit_back(
    paying, stripe, browser: Callable[[], TestClient], pdf_bytes
):
    reader = browser()
    account = _signed_in_customer(reader, paying)
    until = int(time.time()) + _MONTH_S
    own = _subscription("active", until=until, account=account, subscription="sub_own")
    other = _subscription("active", until=until, account="another", subscription="sub_other")
    stripe.subscriptions[_CUSTOMER] = [own, other]
    stripe.charges["ch_disputed"] = _CUSTOMER
    files = _files(pdf_bytes, 3)
    _webhook(reader, "evt_paid")
    upload(reader, files[0])
    assert_equal(upload(reader, files[1]).status_code, 201, "paid: past the month's one")
    assert_equal(_dispute_event(reader, "evt_disputed").status_code, 204, "heard")
    [(cancelled, form)] = stripe.cancelled()
    assert_equal(cancelled, "sub_own", "the account's own, cancelled")
    assert_in("evt_disputed", form["cancellation_details[comment]"][0], "why, kept in Stripe")
    assert_equal(other["status"], "active", "another's, left to whoever runs the server")
    assert_problem(upload(reader, files[2]), "monthly_documents_used", 403)
    kept = paying.ledger_of(account)[-1]
    assert_equal((kept.customer, kept.paid_until), (_CUSTOMER, None), "kept, with its customer")
    assert_equal(_dispute_event(reader, "evt_disputed").status_code, 204, "sent again")
    assert_equal(len(stripe.cancelled()), 1, "kept already: nothing cancelled again")


def test_an_account_stripe_bills_still_is_kept_and_one_it_bills_nothing_removed(
    paying, stripe, app: FastAPI
):
    billing = app.state.accounts.billing
    account = paying.invite(_EMAIL, now=0, is_unlimited=False, secret=_SECRET).id
    paying.keep_customer(account, _CUSTOMER)
    until = int(time.time()) + _MONTH_S
    stripe.subscriptions[_CUSTOMER] = [_subscription("past_due", until=until, account=account)]
    stripe_here = lambda: billing  # noqa: E731 (the server's Stripe, as the CLI would find it)
    assert_equal(
        remove_account(paying, _EMAIL, secret=_SECRET, billing_here=stripe_here),
        "paying",
        "billed",
    )
    stripe.subscriptions[_CUSTOMER] = [_subscription("canceled", until=until, account=account)]
    assert_equal(
        remove_account(paying, _EMAIL, secret=_SECRET, billing_here=stripe_here),
        "removed",
        "not",
    )


def test_a_resync_asks_stripe_again_and_keeps_its_answer_in_the_ledger(
    paying, stripe, app: FastAPI, browser: Callable[[], TestClient]
):
    reader = browser()
    account = _signed_in_customer(reader, paying)
    _webhook(reader, "evt_paid")
    until = int(time.time()) + _MONTH_S
    stripe.subscriptions[_CUSTOMER] = [_subscription("active", until=until, account=account)]
    user = paying.joined(_EMAIL, now=0)
    kept = resync(paying, app.state.accounts.billing, user, customer=_CUSTOMER)
    assert_equal(kept, "applied", "what the resync did")
    ledger = paying.ledger_of(account)
    kinds = [each.type for each in ledger]
    assert_equal(kinds, ["customer.subscription.updated", "squidpdf.resync"], "kept, in order")
    assert_equal(ledger[-1].paid_until, until, "the paid time Stripe said")


def test_payments_set_half_with_the_wrong_keys_or_nothing_to_lift_stop_the_start(
    tmp_path, monkeypatch
):
    accounts = {
        "SQUIDPDF_DATABASE": str(tmp_path / "users.sqlite3"),
        "SQUIDPDF_SECRET": _SECRET.decode(),
        "SQUIDPDF_SITE": _SITE,
        "SQUIDPDF_MAIL_FROM": "sign-in@example.com",
        "SQUIDPDF_BREVO_KEY": "a-brevo-key",
    }
    allowance = {"SQUIDPDF_FREE_DOCUMENTS": "1", "SQUIDPDF_DOCUMENTS_A_MONTH": "1"}
    for named, refused_for in (
        (accounts | allowance | {"SQUIDPDF_STRIPE_KEY": "sk_test_key"}, "all of"),
        (
            accounts | allowance | _STRIPE | {"SQUIDPDF_STRIPE_KEY": "pk_x"},
            "no Stripe secret key",
        ),
        (accounts | _STRIPE, "payment lifts a limit"),
        (_STRIPE, "an account is what pays"),
    ):
        with monkeypatch.context() as setting:
            setting.delenv("SQUIDPDF_DATABASE", raising=False)
            for name, value in named.items():
                setting.setenv(name, value)
            with pytest.raises(AccountsUnset, match=refused_for) as refused:
                create_app()
            assert_equal("sk_test_key" in str(refused.value), False, "the key in what's said")


def test_an_account_goes_to_stripes_checkout_its_customer_made_once(
    paying, stripe, browser: Callable[[], TestClient]
):
    reader = browser()
    for path in ("/api/account/checkout", "/api/account/billing-portal"):
        assert_problem(reader.post(path), "sign_in_to_pay", 401)
    account = _signed_in_as(reader, paying)
    stripe.troubles = [httpx.ReadTimeout("Stripe was slow to answer")]
    went = reader.post("/api/account/checkout")
    assert_equal(went.json(), {"url": _MADE["/v1/checkout/sessions"]["url"]}, "Stripe's page")
    tried, retried, (paid, paid_form, first_key) = stripe.posted()
    assert_equal(tried, retried, "a call with no answer, sent again with its key")
    made, made_form, made_key = tried
    assert_equal(made, "/v1/customers", "a customer first")
    assert_equal(made_form["email"], [_EMAIL], "their address, for receipts")
    assert_equal(made_key.startswith("squidpdf-customer-"), True, "a key of the call's own")
    assert_equal(made_form["metadata[account]"], [account], "the account it's for")
    assert_equal(paid, "/v1/checkout/sessions", "then the checkout")
    for name, value in {
        "customer": "cus_made",
        "mode": "subscription",
        "line_items[0][price]": _PRICE,
        "automatic_tax[enabled]": "true",
        "success_url": f"{_SITE}/?billing=paid",
        "subscription_data[metadata][account]": account,
    }.items():
        assert_equal(paid_form[name], [value], name)
    expires_in = int(paid_form["expires_at"][0]) - time.time()
    assert_close(
        expires_in, constants.CHECKOUT_VALID_S, within=60, label="an old tab can't pay"
    )
    reader.post("/api/account/checkout")
    *_, (again, _again_form, second_key) = stripe.posted()
    assert_equal(len(stripe.posted()), 4, "no second customer")
    assert_equal(second_key == first_key, False, "a checkout asked for again is a new one")
    state = reader.get("/api/account").json()
    assert_equal(state["takes_payment"], True, "the browser offers payment")
    assert_equal(state["signed_in"]["has_billing"], True, "and billing to manage")


def test_paying_again_or_for_an_unlimited_friend_is_refused(
    paying, stripe, browser: Callable[[], TestClient]
):
    friend = browser()
    paying.invite("friend@example.com", now=0, is_unlimited=True, secret=_SECRET)
    _signed_in_as(friend, paying, "friend@example.com")
    assert_problem(friend.post("/api/account/checkout"), "already_unlimited", 409)
    payer = browser()
    account = _signed_in_as(payer, paying)
    now = int(time.time())
    paying.apply_billing(
        _paid(account, event="evt_paid", until=now + _MONTH_S, paid_read_at=1), now=now
    )
    assert_problem(payer.post("/api/account/checkout"), "already_unlimited", 409)
    assert_equal(
        payer.get("/api/account").json()["signed_in"]["paid_until"],
        now + _MONTH_S,
        "when the payer's paid time ends",
    )
    assert_equal(stripe.asked, [], "Stripe asked")
    billed = browser()
    billed_account = _signed_in_as(billed, paying, "billed@example.com")
    paying.keep_customer(billed_account, _CUSTOMER)
    stripe.subscriptions[_CUSTOMER] = [
        _subscription("past_due", until=now + _MONTH_S, account=billed_account)
    ]
    assert_problem(billed.post("/api/account/checkout"), "already_subscribed", 409)
    assert_equal(stripe.posted(), [], "no checkout made for an account Stripe bills already")


def test_a_server_that_takes_no_payment_says_so(users, browser: Callable[[], TestClient]):
    reader = browser()
    _signed_in_as(reader, users)
    for path in ("/api/account/checkout", "/api/account/billing-portal"):
        assert_problem(reader.post(path), "no_payments", 404)
    assert_problem(_webhook(reader, "evt_any"), "not_found", 404)
    assert_equal(reader.get("/api/account").json()["takes_payment"], False, "offered")


def test_the_portal_opens_for_an_account_that_went_to_pay_and_not_one_that_never_did(
    paying, stripe, browser: Callable[[], TestClient]
):
    reader = browser()
    account = _signed_in_as(reader, paying)
    assert_problem(reader.post("/api/account/billing-portal"), "no_billing", 404)
    paying.keep_customer(account, _CUSTOMER)
    opened = reader.post("/api/account/billing-portal")
    assert_equal(opened.json(), {"url": _MADE["/v1/billing_portal/sessions"]["url"]}, "portal")
    [(path, form, key)] = stripe.posted()
    assert_equal((path, form["customer"]), ("/v1/billing_portal/sessions", [_CUSTOMER]), "for")
    assert_equal(form["return_url"], [f"{_SITE}/"], "back to the app")
    assert_equal(key.startswith("squidpdf-portal-"), True, "its own key")

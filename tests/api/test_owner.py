from __future__ import annotations

from tests.api.conftest import upload
from tests.helpers import assert_equal, assert_in, assert_problem

_UNKNOWN = "A" * 22


def test_another_browsers_document_is_not_found_exactly_like_an_unknown_one(browser, pdf_bytes):
    mine, theirs = browser(), browser()
    uploaded = upload(mine, pdf_bytes)
    doc = uploaded.json()
    base = f"/api/documents/{doc['id']}"

    attempts = [
        theirs.get(base),
        theirs.get(f"{base}/pages/0", params={"scale": 1, "build": doc["build"]}),
        theirs.post(f"{base}/render", json={"edits": [], "scale": 1, "regions": [{"page": 0}]}),
        theirs.post(f"{base}/export", json={"edits": []}),
        theirs.delete(base),
        # The router refuses its slashes before the store sees them.
        theirs.get("/api/documents/..%2F..%2Fetc"),
    ]
    upload(theirs, pdf_bytes)
    with_own_cookie = theirs.get(base)
    attempts.append(with_own_cookie)
    unknown = theirs.get(f"/api/documents/{_UNKNOWN}")

    for attempt in attempts:
        assert_problem(attempt, "not_found", 404)
    assert_equal(
        with_own_cookie.json(), unknown.json(), "someone else's id beside an unknown one"
    )
    assert_equal(mine.get(base).status_code, 200, "the uploader reading it after all that")
    cookie = uploaded.headers["set-cookie"]
    for attribute in ("__Host-owner=", "HttpOnly", "Secure", "SameSite=strict", "Path=/"):
        assert_in(attribute, cookie, "the owner cookie, hidden from scripts and other sites")

from __future__ import annotations

import logging

from fastapi.testclient import TestClient

from squidpdf.api.app import create_app
from squidpdf.api.errors import ServerError
from squidpdf.core import NotFound, Problem, words
from squidpdf.documents.errors import Gone
from tests.api.conftest import BASE_URL, DOCUMENT_ID, LOGGED_PATH, SERVER_PATH, upload
from tests.helpers import assert_equal, assert_in, assert_not_in, assert_problem


def test_a_request_the_api_cannot_take_is_a_problem_in_one_plain_line(browser, pdf_bytes):
    mine = browser()
    assert_problem(mine.get("/api/nothing-here"), "not_found", 404)
    wrong_method = mine.put("/api/documents")
    assert_problem(wrong_method, "method_not_allowed", 405)
    assert_equal(wrong_method.headers.get("allow"), "POST", "the methods it takes")
    doc = upload(mine, pdf_bytes).json()
    params = {"scale": 9, "build": doc["build"]}
    response = mine.get(f"/api/documents/{doc['id']}/pages/0", params=params)
    assert_problem(response, "invalid_request", 400)
    assert_equal(
        response.json()["detail"], words.sentence("invalid_request"), "what the user reads"
    )
    assert_equal(
        response.json()["debug"],
        "scale: Input should be less than or equal to 4",
        "what a developer reads",
    )


def test_a_server_error_logs_its_debug_and_never_sends_it(browser, caplog):
    with caplog.at_level(logging.WARNING, logger="squidpdf.api"):
        response = browser().get("/api/crash-naming-a-path")
    assert_problem(response, "server_error", 500)
    assert_not_in("debug", response.json(), "what a server error sends")
    assert_not_in(SERVER_PATH, response.text, "the body of a server error")
    assert_in(LOGGED_PATH, caplog.text, "what the server's log says of it")
    assert_not_in(DOCUMENT_ID, caplog.text, "the document's id, in the log")
    assert_in("server_error", caplog.text, "the type the log gives it")


def _every(cls: type[Problem]) -> list[type[Problem]]:
    return [cls, *(sub for child in cls.__subclasses__() for sub in _every(child))]


def _ours() -> list[type[Problem]]:
    # `create_app`'s module imports every feature, so every Problem subclass is defined by now.
    return [cls for cls in _every(Problem) if cls.__module__.startswith("squidpdf.")]


def test_every_problem_has_its_own_wire_type_and_an_english_sentence():
    shared = {Gone: NotFound, ServerError: Problem}
    seen: dict[str, type[Problem]] = {}
    for cls in _ours():
        said = f"the catalog's sentence for {cls.__name__}"
        assert_in(cls.type, words.CATALOGS[words.ENGLISH], said)
        owner = seen.setdefault(cls.type, cls)
        if owner is not cls:
            assert_equal(shared.get(cls), owner, f"{cls.__name__} reuses {cls.type!r}")


def test_every_route_says_it_can_answer_with_a_problem_the_browser_can_branch_on():
    # A fresh app, not the fixture's: that one has a test-only route.
    spec = TestClient(create_app(), base_url=BASE_URL).get("/api/openapi.json").json()
    problem = spec["components"]["schemas"]["ProblemInfo"]
    assert_equal(
        sorted(problem["required"]),
        ["code", "detail", "params", "status", "type"],
        "what every Problem carries",
    )
    for cls in _ours():
        listed = problem["properties"]["type"]["enum"]
        assert_in(cls.type, listed, f"the wire types the browser knows, for {cls.__name__}")
    for path, methods in spec["paths"].items():
        for method, operation in methods.items():
            listed = operation["responses"].get("default", {})
            schema = listed.get("content", {}).get("application/problem+json", {}).get("schema")
            assert_equal(
                schema,
                {"$ref": "#/components/schemas/ProblemInfo"},
                f"{method.upper()} {path} answers a Problem",
            )
            assert_not_in("422", operation["responses"], f"{method.upper()} {path}'s 422")

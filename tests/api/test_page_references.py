from __future__ import annotations

import pytest

from tests.helpers import assert_equal, assert_problem

_SCALE = 2
_PAST_THE_END = 2


def _insert(page: int) -> dict:
    return {"kind": "insert", "page": page, "origin": [72, 700], "text": "Signed", "size": 12}


_EDITS = {
    "an insert": _insert,
    "a move's place": lambda page: {"kind": "move_page", "page": 0, "before": page},
}


@pytest.mark.parametrize(
    ("names_it", "page"),
    [
        ("an insert", _PAST_THE_END),
        ("a move's place", -1),
        ("a region", _PAST_THE_END),
        ("the pages to export", -1),
    ],
)
def test_a_page_the_document_lacks_is_skipped_in_an_edit_and_refused_in_a_request(
    mine, doc, names_it, page
):
    render = f"/api/documents/{doc['id']}/render"
    export = f"/api/documents/{doc['id']}/export"

    if names_it in _EDITS:
        body = {"edits": [_EDITS[names_it](page)], "scale": _SCALE, "regions": []}
        skipped = mine.post(render, json=body).json()["skipped"]
        got = [(s["edit"], s["type"], s["code"]) for s in skipped]
        assert_equal(got, [(0, "bad_reference", "no_page")], "the edits left out")
        return
    if names_it == "a region":
        body = {"edits": [], "scale": _SCALE, "regions": [{"page": page}]}
        assert_problem(mine.post(render, json=body), "no_such_page", 422)
        return
    assert_problem(mine.post(export, json={"edits": [], "pages": [page]}), "no_such_page", 422)

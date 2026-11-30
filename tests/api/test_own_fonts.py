from __future__ import annotations

from pathlib import Path
from urllib.parse import quote

import pymupdf
import pytest
from fastapi.testclient import TestClient
from httpx import Response

from squidpdf.core.fonts.catalog import FACES, face_bytes
from squidpdf.documents import constants, store
from tests.api.conftest import upload
from tests.conftest import (
    POPPINS,
    POPPINS_TEXT,
    named_only,
    named_with_widths,
)
from tests.helpers import (
    assert_at_least,
    assert_at_most,
    assert_equal,
    assert_false,
    assert_in,
    assert_problem,
    assert_true,
)

_WANTED = "Yearly Hello"
_ARIAL_TEXT = "Hello there"


def _font_url(doc: dict, font_name: str) -> str:
    return f"/api/documents/{doc['id']}/fonts/{quote(font_name, safe='')}"


def _attach(client: TestClient, doc: dict, font_name: str, font_file: bytes) -> Response:
    return client.put(_font_url(doc, font_name), content=font_file)


def _only_font(doc: dict) -> dict:
    [font] = doc["fonts"]
    return font


def _fit(client: TestClient, doc: dict, text: str) -> dict:
    [span] = doc["spans"]
    body = {
        "edits": [{"kind": "replace", "span_id": span["id"], "text": text}],
        "regions": [{"page": 0}],
        "scale": 1,
    }
    rendered = client.post(f"/api/documents/{doc['id']}/render", json=body).json()
    return rendered["fits"][span["id"]]


def _kept_fonts(doc: dict) -> list[Path]:
    return sorted((store.root() / doc["id"] / "fonts").glob("[!.]*"))


@pytest.fixture
def poppins_doc(mine: TestClient, poppins_subset: str) -> dict:
    return upload(mine, Path(poppins_subset).read_bytes()).json()


@pytest.fixture
def arial_doc(mine: TestClient, tmp_path: Path) -> dict:
    path = named_with_widths(
        str(tmp_path / "arial.pdf"), "Liberation Sans Regular", base_font="Arial"
    )
    return upload(mine, Path(path).read_bytes()).json()


def test_an_attached_copy_with_the_same_widths_lends_the_letters_the_file_lacks(
    mine, poppins_doc, tmp_path
):
    font = _only_font(poppins_doc)
    before = _fit(mine, poppins_doc, _WANTED)

    attached = _attach(mine, poppins_doc, font["name"], POPPINS.read_bytes())
    after = _fit(mine, poppins_doc, _WANTED)
    [span] = poppins_doc["spans"]
    edit = {"kind": "replace", "span_id": span["id"], "text": _WANTED}
    exported = mine.post(f"/api/documents/{poppins_doc['id']}/export", json={"edits": [edit]})
    saved = tmp_path / "exported.pdf"
    saved.write_bytes(exported.content)
    page = pymupdf.open(saved)[0]
    stored = [
        len(pymupdf.open(saved).extract_font(font_object)[3])
        for font_object, *_ in page.get_fonts(full=True)
    ]

    assert_equal(before["missing"], ["Y", "a", "y"], "letters missing before it's attached")
    assert_equal(attached.status_code, 200, "status of an attach")
    assert_true(_only_font(attached.json())["attached"], "the font, said attached")
    lines = [span["text"] for span in attached.json()["spans"]]
    assert_equal(lines, [POPPINS_TEXT], "the document's lines, as they were")
    assert_equal(after["missing"], [], "letters missing once it's attached")
    assert_equal(exported.status_code, 200, "export status")
    assert_in(_WANTED, page.get_text(), "the line read back from the saved file")
    assert_at_most(
        max(stored), len(POPPINS.read_bytes()) // 2, "bytes of the largest font kept"
    )


def test_a_copy_with_other_widths_is_refused_and_nothing_is_kept(mine, poppins_doc):
    font = _only_font(poppins_doc)

    refused = _attach(mine, poppins_doc, font["name"], face_bytes(FACES["Carlito Regular"]))
    read = mine.get(f"/api/documents/{poppins_doc['id']}").json()

    assert_problem(refused, "font_mismatch", 422)
    assert_false(_only_font(read)["attached"], "the font, said attached after a refusal")
    assert_equal(_kept_fonts(poppins_doc), [], "font files kept after a refusal")


def test_removing_the_copy_judges_every_span_again(mine, poppins_doc):
    font = _only_font(poppins_doc)
    _attach(mine, poppins_doc, font["name"], POPPINS.read_bytes())

    removed = mine.delete(_font_url(poppins_doc, font["name"]))
    after = _fit(mine, poppins_doc, _WANTED)

    assert_equal(removed.status_code, 200, "status of a removal")
    assert_false(_only_font(removed.json())["attached"], "the font, said attached once removed")
    assert_equal(after["missing"], ["Y", "a", "y"], "letters missing once it's removed")
    assert_equal(_kept_fonts(poppins_doc), [], "font files kept once removed")


def test_a_font_the_file_only_names_takes_the_users_copy_as_its_own(mine, arial_doc):
    [span] = arial_doc["spans"]
    font = _only_font(arial_doc)

    attached = _attach(
        mine, arial_doc, font["name"], face_bytes(FACES["Liberation Sans Regular"])
    ).json()
    [span_after] = attached["spans"]

    assert_equal(span["fidelity"], "substitute", "the line's fidelity with nothing attached")
    assert_equal(font["why_code"], "font_not_in_file", "why, with nothing attached")
    assert_equal(span_after["fidelity"], "exact", "the line's fidelity with the copy attached")
    assert_equal(span_after["text"], _ARIAL_TEXT, "the line, unchanged")


def test_a_font_only_named_without_a_width_list_is_refused(mine, tmp_path):
    path = named_only(str(tmp_path / "named.pdf"), "Arial")
    doc = upload(mine, Path(path).read_bytes()).json()

    refused = _attach(mine, doc, "Arial", face_bytes(FACES["Liberation Sans Regular"]))

    assert_problem(refused, "font_unchecked", 422)


def test_a_font_over_the_size_limit_is_refused_and_no_piece_of_it_kept(
    mine, poppins_doc, monkeypatch
):
    monkeypatch.setattr(constants, "MAX_FONT_BYTES", 1000)
    font = _only_font(poppins_doc)

    refused = _attach(mine, poppins_doc, font["name"], POPPINS.read_bytes())

    assert_problem(refused, "too_large", 413)
    assert_equal(
        sorted((store.root() / poppins_doc["id"] / "fonts").glob("*")),
        [],
        "font files, or pieces of one, left in the document's folder",
    )


def test_a_file_that_isnt_a_font_or_a_font_the_document_doesnt_use_is_refused(
    mine, poppins_doc
):
    font = _only_font(poppins_doc)

    refused = _attach(mine, poppins_doc, font["name"], b"not a font, only some words")
    unused = _attach(mine, poppins_doc, "Calibri", face_bytes(FACES["Carlito Regular"]))

    assert_problem(refused, "not_a_font", 422)
    assert_problem(unused, "no_such_font", 422)
    assert_equal(_kept_fonts(poppins_doc), [], "font files kept after a refusal")


def test_a_font_only_named_by_a_long_name_takes_and_gives_up_the_users_copy(mine, tmp_path):
    # A PDF's names run to 127 bytes; MuPDF keeps 31.
    long_name = "Arial" + "X" * 122
    path = named_with_widths(
        str(tmp_path / "long.pdf"), "Liberation Sans Regular", base_font=long_name
    )
    doc = upload(mine, Path(path).read_bytes()).json()
    font = _only_font(doc)

    attached = _attach(mine, doc, font["name"], face_bytes(FACES["Liberation Sans Regular"]))
    removed = mine.delete(_font_url(doc, font["name"]))

    assert_at_least(len(font["name"]), 32, "letters in the font's name, past what MuPDF keeps")
    assert_equal(attached.status_code, 200, "status of the attach")
    assert_true(_only_font(attached.json())["attached"], "the font, said attached")
    assert_false(_only_font(removed.json())["attached"], "the font, said attached once removed")
    assert_equal(_kept_fonts(doc), [], "font files kept once removed")

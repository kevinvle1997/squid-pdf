from __future__ import annotations

import json

import pymupdf

from squidpdf.core import words
from tests.api.conftest import around, span_starting, upload
from tests.conftest import FORM_FIELD_VALUE, FORM_HINT, FORM_LINE
from tests.helpers import assert_equal

_SCALE = 2
_INLINE_NAME = "Ada Quill"


def _said(notices: list[dict]) -> list[tuple[str, str, bool, str, str]]:
    return [
        (n["kind"], n["span_id"], n["edit_left_out"], n["code"], n["detail"]) for n in notices
    ]


def test_a_form_field_is_marked_before_any_edit_and_a_replace_in_it_is_left_out_and_said(
    mine, form
):
    doc = upload(mine, form).json()
    marked = {span["text"]: span["form_field"] for span in doc["spans"]}
    in_a_field = {FORM_LINE: False, FORM_FIELD_VALUE: True, FORM_HINT: False}
    assert_equal(marked, in_a_field, "spans a form field draws, at upload")
    field, line = span_starting(doc, 0, "SSN"), span_starting(doc, 0, "Name")
    hint = span_starting(doc, 0, FORM_HINT)
    edits = [
        {"kind": "replace", "span_id": field["id"], "text": "SSN on file"},
        {"kind": "replace", "span_id": line["id"], "text": "Name: Ada Lovelace"},
        {"kind": "replace", "span_id": hint["id"], "text": "DD/MM/YYYY"},
    ]
    regions = [around(field), around(line), around(hint)]
    body = {"edits": edits, "scale": _SCALE, "regions": regions}

    rendered = mine.post(f"/api/documents/{doc['id']}/render", json=body).json()
    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})

    key = "form_field_not_edited"
    assert_equal(doc["sentences"][key], words.sentence(key), "what the browser says of one")
    expected = [("span", field["id"], True, key, words.sentence(key))]
    assert_equal(_said(rendered["notices"]), expected, "what render tells the user")
    in_header = json.loads(exported.headers["Squid-Notices"])
    assert_equal(_said(in_header), expected, "what export says isn't in the file")
    lines = pymupdf.open(stream=exported.content, filetype="pdf")[0].get_text().splitlines()
    expected_lines = ["Name: Ada Lovelace", FORM_FIELD_VALUE, "DD/MM/YYYY"]
    assert_equal(sorted(lines), sorted(expected_lines), "the file's lines")


def test_a_redaction_in_a_form_field_takes_its_words_out_of_the_field(mine, form):
    doc = upload(mine, form).json()
    field = span_starting(doc, 0, "SSN")
    edits = [{"kind": "redact", "span_id": field["id"]}]
    body = {"edits": edits, "scale": _SCALE, "regions": [around(field)]}

    rendered = mine.post(f"/api/documents/{doc['id']}/render", json=body).json()
    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})

    assert_equal(_said(rendered["notices"]), [], "what render tells the user")
    saved = pymupdf.open(stream=exported.content, filetype="pdf")
    assert_equal([widget.field_value for widget in saved[0].widgets()], ["", ""], "the values")
    assert_equal(saved[0].get_text().splitlines(), [FORM_LINE, FORM_HINT], "the page's lines")


def _inline_fields() -> bytes:
    """Inline, as some producers write them, so both share object number 0."""
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 100), _INLINE_NAME, fontname="helv", fontsize=12)
    fields = " ".join(
        f"<</Type/Annot/Subtype/Widget/FT/Tx/T({name})/V({_INLINE_NAME})"
        f"/Rect[300 {top} 500 {top + 20}]/P {page.xref} 0 R>>"
        for name, top in (("one", 400), ("two", 450))
    )
    doc.xref_set_key(page.xref, "Annots", f"[{fields}]")
    doc.xref_set_key(doc.pdf_catalog(), "AcroForm", "<</Fields[]>>")
    return doc.tobytes()


def test_a_redaction_takes_its_words_out_of_every_field_written_inline(mine):
    doc = upload(mine, _inline_fields()).json()
    name = next(span for span in doc["spans"] if span["text"] == _INLINE_NAME)
    edits = [{"kind": "redact", "span_id": name["id"]}]

    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})

    assert_equal(exported.status_code, 200, "the export's status")
    saved = pymupdf.open(stream=exported.content, filetype="pdf")
    assert_equal([widget.field_value for widget in saved[0].widgets()], ["", ""], "the values")

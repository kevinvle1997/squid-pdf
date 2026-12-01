from __future__ import annotations

import pymupdf
import pytest

from squidpdf.core import Message, words
from tests.api.conftest import around, span_starting, upload
from tests.helpers import assert_at_least, assert_close, assert_equal

_SIZE = 10
_LEADING = 14
_PROSE = (
    "A paragraph set ragged right, its first line the longest of the three",
    "Second line",
    "and its last",
)
_JUSTIFIED = (
    "Justified text ends every line but its last at one edge, and a line made longer may "
    "still run past it into the white space beside it, as far as the page's rightmost "
    "text, since it overlaps nothing on the way there."
)
_FAR_X = 480
_LABEL, _VALUE = "Delivery", "$12.00"
_CELL = ("Large widget,", "boxed")
_ROW_VALUE = "1"
_BOXED = "Boxed in"
_BOX_X = 200
_AFTER_X = 330
_VALUE_X = 300


def _room_page() -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    for row, line in enumerate(_PROSE):
        page.insert_text((72, 100 + row * _LEADING), line, fontsize=_SIZE)
    page.insert_text((_FAR_X, 100), _VALUE, fontsize=_SIZE)
    page.insert_textbox(
        pymupdf.Rect(72, 160, 400, 260),
        _JUSTIFIED,
        fontsize=_SIZE,
        align=pymupdf.TEXT_ALIGN_JUSTIFY,
    )
    page.insert_text((72, 300), _LABEL, fontsize=_SIZE)
    page.insert_text((_VALUE_X, 300), _VALUE, fontsize=_SIZE)
    page.insert_text((72, 340), _CELL[0], fontsize=_SIZE)
    page.insert_text((72, 358), _CELL[1], fontsize=_SIZE)
    page.insert_text((_VALUE_X, 349), _ROW_VALUE, fontsize=_SIZE)
    page.insert_text((72, 400), _BOXED, fontsize=_SIZE)
    page.insert_text((_AFTER_X, 400), _VALUE, fontsize=_SIZE)
    page.draw_rect(
        pymupdf.Rect(_BOX_X, 388, _BOX_X + 100, 404), color=None, fill=(0.9, 0.9, 0.9)
    )
    return doc.tobytes()


@pytest.fixture
def room_doc(mine) -> dict:
    return upload(mine, _room_page()).json()


def _room_to(x: float, span: dict) -> float:
    return x - span["bbox"]["x1"]


def _margin_of(doc: dict, page: int) -> float:
    return max(span["bbox"]["x1"] for span in doc["spans"] if span["page"] == page)


def test_each_line_has_the_room_the_page_leaves_it(room_doc):
    first, second, _last = (span_starting(room_doc, 0, line) for line in _PROSE)
    label, *cell, boxed = (span_starting(room_doc, 0, s) for s in (_LABEL, *_CELL, _BOXED))
    justified = [s for s in room_doc["spans"] if s["page"] == 0 and 150 < s["bbox"]["y0"] < 260]
    margin = _margin_of(room_doc, 0)
    rooms = {
        "a short line, past its paragraph's widest": (second, _room_to(margin, second)),
        "its widest line, up to the far column": (first, _room_to(_FAR_X, first)),
        "a label, up to its value": (label, _room_to(_VALUE_X, label)),
        "a cell's first line, up to the row's value": (cell[0], _room_to(_VALUE_X, cell[0])),
        "a cell's second line": (cell[1], _room_to(_VALUE_X, cell[1])),
        "a line, up to a box before the text after it": (boxed, _room_to(_BOX_X, boxed)),
    }

    for what, (span, room) in rooms.items():
        assert_close(span["room_pt"], room, 0.01, what)
    assert_at_least(len(justified), 3, "lines in the justified paragraph")
    for line in justified:
        assert_close(line["room_pt"], _room_to(margin, line), 0.01, "a justified line")


def test_an_edit_into_its_room_fits_and_one_past_it_says_how_far_past(mine, room_doc):
    span = span_starting(room_doc, 0, _PROSE[1])
    url = f"/api/documents/{room_doc['id']}/render"

    def fit_of(text: str) -> dict:
        edit = {"kind": "replace", "span_id": span["id"], "text": text}
        body = {"edits": [edit], "scale": 2, "regions": [around(span)]}
        return mine.post(url, json=body).json()["fits"][span["id"]]

    fits_in_room = fit_of(
        span["text"] + " runs on past its paragraph's widest line, into the space"
    )
    runs_past = fit_of(
        span["text"]
        + " runs on past its paragraph's widest line, and on past the far column at "
        "the right of the page too, as far as the edge of the paper and beyond it"
    )

    said = (fits_in_room["message"], fits_in_room["options"])
    assert_equal(said, (None, []), "an edit into its room")
    [part] = runs_past["message_parts"]
    percent = part["params"]["percent"]
    too_long = words.render(Message("too_long", {"percent": percent}))
    assert_equal(runs_past["message"], too_long, "an edit past its room")
    past_pt = runs_past["delta_pt"] - span["room_pt"]
    wide = span["bbox"]["x1"] - span["bbox"]["x0"]
    assert_close(percent, past_pt / wide * 100, 1, "how far past its room, as a share")

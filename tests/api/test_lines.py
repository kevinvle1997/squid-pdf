from __future__ import annotations

import pymupdf
import pytest

from tests.api.conftest import drawn_page, span_starting, upload
from tests.conftest import SENTENCE, write_runs
from tests.helpers import assert_at_least, assert_close, assert_equal

_SIZE = 10
_LEFT = 72
_FAR_X = 480
_CELLS = ("Apples", "12")
_CELL_X = 300
_UNDERLINED = (
    ("Please read ", "helv"),
    ("the", "hebo"),
    ("terms", "heit"),
    (" today.", "helv"),
)
_LINKED = (("Please see ", "helv"), ("our", "hebo"), ("site", "heit"), (" for more.", "helv"))
_SQUARED = ("E = mc", "2")
_TWICE = "Total"  # drawn twice, a little apart, as a bold the font doesn't have is faked
_DUE = " due"
_BIG, _SMALL = ("BIG", 20), (" small", 8)
_BOX_X = 300
# Each space in a font of its own, as Chrome writes a web font it can't embed whole.
_SPACED_APART = (
    ("Pay", "helv"),
    (" ", "tiro"),
    ("now", "helv"),
    (" ", "tiro"),
    ("please", "helv"),
)
_ROW = ("2", "$450.00", "$900.00")
_COLUMN_GAP_EM = 0.6  # past a word space, short of where MuPDF itself starts a new line
_KERNED_APART = "[(Pay) -600 (now)] TJ"  # one string, its words set apart by a kern alone
_BOXED_ROW = ("12,000.00", "13,500.00", "9,250.00")
_TIGHT_GAP_EM = 0.3  # under a word space, the least MuPDF reads a space into
_PHRASE = ("Pay", "now")


def _lines_page() -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    write_runs(page, SENTENCE, origin=(_LEFT, 100), size=_SIZE)
    page.insert_text((_FAR_X, 100), "far", fontsize=_SIZE)
    page.insert_text((_LEFT, 140), _CELLS[0], fontsize=_SIZE)
    page.insert_text((_CELL_X, 140), _CELLS[1], fontsize=_SIZE, fontname="hebo")
    underlined = write_runs(page, _UNDERLINED, origin=(_LEFT, 180), size=_SIZE)
    page.draw_line((underlined[2], 181), (underlined[3], 181), width=0.5)
    linked = write_runs(page, _LINKED, origin=(_LEFT, 220), size=_SIZE)
    area = pymupdf.Rect(linked[2], 210, linked[3], 222)
    page.insert_link({"kind": pymupdf.LINK_URI, "from": area, "uri": "https://example.com/"})
    page.insert_text((_LEFT, 260), _SQUARED[0], fontsize=_SIZE)
    squared_x = _LEFT + pymupdf.get_text_length(_SQUARED[0], fontsize=_SIZE)
    page.insert_text((squared_x, 256), _SQUARED[1], fontsize=6)
    _write_twice(page, 300)
    _write_big_and_small(page, 360)
    write_runs(page, _SPACED_APART, origin=(_LEFT, 400), size=_SIZE)
    return doc.tobytes()


def _write_twice(page: pymupdf.Page, baseline: float) -> None:
    page.insert_text((_LEFT, baseline), _TWICE, fontsize=_SIZE, fontname="hebo")
    page.insert_text((_LEFT + 0.4, baseline), _TWICE, fontsize=_SIZE, fontname="hebo")
    after = _LEFT + 0.4 + pymupdf.get_text_length(_TWICE, fontname="hebo", fontsize=_SIZE)
    page.insert_text((after, baseline), _DUE, fontsize=_SIZE)


def _write_big_and_small(page: pymupdf.Page, baseline: float) -> None:
    """The box is level with the big word only, so the small one's room runs past it."""
    page.insert_text((_LEFT, baseline), _BIG[0], fontsize=_BIG[1])
    small_x = _LEFT + pymupdf.get_text_length(_BIG[0], fontsize=_BIG[1])
    page.insert_text((small_x, baseline), _SMALL[0], fontsize=_SMALL[1], fontname="hebo")
    box = pymupdf.Rect(_BOX_X, baseline - 16, _BOX_X + 40, baseline - 10)
    page.draw_rect(box, color=None, fill=(0.9, 0.9, 0.9))


def _row_page() -> bytes:
    """Each cell is a text object of its own with no space drawn, as a table's cells are."""
    cells, x = [], float(_LEFT)
    for cell in _ROW:
        cells.append(f"BT /F {_SIZE} Tf {x} 700 Td ({cell}) Tj ET")
        x += pymupdf.get_text_length(cell, fontsize=_SIZE) + _COLUMN_GAP_EM * _SIZE
    return drawn_page(" ".join([*cells, f"BT /F {_SIZE} Tf {_LEFT} 600 Td {_KERNED_APART} ET"]))


def _runs_drawn(texts: tuple[str, ...], *, at: float, x: float) -> tuple[str, list[float]]:
    """Each in a text object of its own, a tight gap apart: where a cell's border would fall."""
    drawn, edges = [], []
    for text in texts:
        drawn.append(f"BT /F {_SIZE} Tf {x} {at} Td ({text}) Tj ET")
        x += pymupdf.get_text_length(text, fontsize=_SIZE)
        edges.append(x + _TIGHT_GAP_EM * _SIZE / 2)
        x += _TIGHT_GAP_EM * _SIZE
    return " ".join(drawn), edges[:-1]


def _rule(x0: float, y0: float, x1: float, y1: float, width: float = 0.5) -> str:
    return f"{width} w {x0} {y0} m {x1} {y1} l S"


def _bordered_page() -> bytes:
    """A row of amounts with a border between each, and phrases the same gap apart with none."""
    cells, borders = _runs_drawn(_BOXED_ROW, at=700, x=_LEFT)
    phrase, _none = _runs_drawn(_PHRASE, at=600, x=_LEFT)
    drawing = [cells, phrase, *(_rule(x, 692, x, 714) for x in borders)]
    underlined, _none = _runs_drawn(_PHRASE, at=500, x=_LEFT)
    boxed, _none = _runs_drawn(_PHRASE, at=400, x=_LEFT)
    ruled_out, _none = _runs_drawn(_PHRASE, at=300, x=_LEFT)
    drawing += [underlined, _rule(_LEFT, 498, _LEFT + 50, 498)]
    drawing += [boxed, f"{_LEFT - 4} 394 60 18 re S"]
    drawing += [ruled_out, _rule(_LEFT - 20, 100, _LEFT - 20, 760)]
    return drawn_page(" ".join(drawing))


def _starts_of(pdf: pymupdf.Document) -> dict[str, float]:
    return {word: x0 for x0, _y0, _x1, _y1, word, *_place in pdf[0].get_text("words")}


@pytest.fixture
def lines_doc(mine) -> dict:
    return upload(mine, _lines_page()).json()


def _texts_of(doc: dict) -> list[list[str]]:
    text_of = {span["id"]: span["text"] for span in doc["spans"]}
    return [[text_of[span_id] for span_id in line["span_ids"]] for line in doc["lines"]]


def _line_with(doc: dict, text: str) -> dict:
    text_of = {span["id"]: span["text"] for span in doc["spans"]}
    return next(line for line in doc["lines"] if text in map(text_of.get, line["span_ids"]))


def test_spans_one_after_another_on_a_baseline_are_one_line_whatever_their_fonts(lines_doc):
    sentence = [text.strip() for text, _font in SENTENCE]
    spaced_apart = "".join(text for text, _font in _SPACED_APART)

    lines = _texts_of(lines_doc)

    assert_equal([text.strip() for text in lines[0]], sentence, "a sentence with a bold word")
    texts = ["".join(line) for line in lines]
    assert_equal(spaced_apart in texts, True, f"spaces in another font, among {texts}")


def test_a_line_is_cut_only_where_moving_a_span_would_leave_something_behind(lines_doc):
    lines = [[text.strip() for text in line] for line in _texts_of(lines_doc)]

    kept_apart = {
        "a table's cells": _CELLS[0],
        "an underlined word": "terms",
        "a linked word": "site",
        "a raised letter": _SQUARED[1],
        "a word drawn twice": _TWICE,
        "the word after one drawn twice": _DUE.strip(),
    }
    for what, text in kept_apart.items():
        assert_equal([line for line in lines if text in line], [], what)
    assert_equal(["Please read", "the"] in lines, True, "the words before an underlined one")
    assert_equal(["Please see", "our"] in lines, True, "the words before a linked one")


def test_cells_drawn_a_column_apart_are_each_their_own_text_and_an_edit_moves_no_other(mine):
    sent = _row_page()
    doc = upload(mine, sent).json()

    texts = [span["text"] for span in doc["spans"]]
    assert_equal(texts, [*_ROW, "Pay now"], "each cell, then the words a kern sets apart")
    assert_equal(doc["lines"], [], "the lines joining any of them")

    amount = span_starting(doc, 0, _ROW[2])
    edits = [{"kind": "replace", "span_id": amount["id"], "text": "$950.00"}]
    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})

    before = _starts_of(pymupdf.open(stream=sent))
    after = _starts_of(pymupdf.open(stream=exported.content))
    assert_equal(sorted(after), sorted(["2", "$450.00", "$950.00", "Pay", "now"]), "the words")
    for cell in _ROW[:2]:
        assert_close(after[cell], before[cell], 0.01, f"where {cell} starts")
    assert_close(after["$950.00"], before[_ROW[2]], 0.01, "where the edited cell starts")


def test_cells_a_border_stands_between_are_each_their_own_text_and_other_phrases_stay_one(mine):
    sent = _bordered_page()
    doc = upload(mine, sent).json()

    texts = [span["text"] for span in doc["spans"]]
    assert_equal(sorted(texts), sorted([*_BOXED_ROW, *([" ".join(_PHRASE)] * 4)]), "the texts")
    assert_equal(doc["lines"], [], "the lines joining cells, or splitting a phrase")

    amount = span_starting(doc, 0, _BOXED_ROW[1])
    edits = [{"kind": "replace", "span_id": amount["id"], "text": "13,900.00"}]
    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})

    before = _starts_of(pymupdf.open(stream=sent))
    after = _starts_of(pymupdf.open(stream=exported.content))
    for cell in (_BOXED_ROW[0], _BOXED_ROW[2]):
        assert_close(after[cell], before[cell], 0.01, f"where {cell} starts")


_PACKED_GAP_EM = 0.25  # so tight that MuPDF reads both cells as one piece, a space between


def _packed_page() -> bytes:
    """Two amounts a border apart, and a phrase the same gap apart with no border."""
    drawing = []
    for text, at in (("18,250.50", 700), ("Pay", 600)):
        second = text if at == 700 else "now"
        width = pymupdf.get_text_length(text, fontsize=_SIZE)
        gap = _PACKED_GAP_EM * _SIZE
        drawing.append(f"BT /F {_SIZE} Tf {_LEFT} {at} Td ({text}) Tj ET")
        drawing.append(f"BT /F {_SIZE} Tf {_LEFT + width + gap} {at} Td ({second}) Tj ET")
        if at == 700:
            drawing.append(_rule(_LEFT + width + gap / 2, 692, _LEFT + width + gap / 2, 714))
    return drawn_page(" ".join(drawing))


def test_two_cells_a_border_stands_between_inside_one_piece_are_each_their_own_text(mine):
    sent = _packed_page()
    doc = upload(mine, sent).json()

    texts = [span["text"].strip() for span in doc["spans"]]
    assert_equal(sorted(texts), sorted(["18,250.50", "18,250.50", "Pay now"]), "the texts")

    amount = span_starting(doc, 0, "18,250.50")
    edits = [{"kind": "replace", "span_id": amount["id"], "text": "18,350.50"}]
    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})

    before = [x0 for x0, *_rest in pymupdf.open(stream=sent)[0].get_text("words")]
    after = [x0 for x0, *_rest in pymupdf.open(stream=exported.content)[0].get_text("words")]
    assert_close(after[1], before[1], 0.01, "where the amount after the border starts")


def test_a_lines_room_is_the_least_any_of_its_spans_has_with_the_line_moving_as_one(lines_doc):
    sentence = _line_with(lines_doc, "spans")
    last = span_starting(lines_doc, 0, SENTENCE[2][0])
    far = span_starting(lines_doc, 0, "far")
    big_line = _line_with(lines_doc, _BIG[0])
    big = span_starting(lines_doc, 0, _BIG[0])
    small = span_starting(lines_doc, 0, _SMALL[0])

    assert_close(sentence["room_pt"], far["bbox"]["x0"] - last["bbox"]["x1"], 0.01, "a line")
    assert_close(big_line["room_pt"], _BOX_X - big["bbox"]["x1"], 0.01, "up to the box")
    assert_at_least(small["room_pt"], _BOX_X - small["bbox"]["x1"] + 1, "the small word's own")

from __future__ import annotations

import random
from collections.abc import Iterator, Sequence

import pymupdf

from squidpdf.core import Rect, open_pdf
from tests.helpers import assert_equal

# Two fonts whose names differ only past the 31 bytes MuPDF keeps: an upright and its italic.
_CUT_ALIKE = ("ABCDEF+MyriadProX-SemiboldCondensed", "GHIJKL+MyriadProX-SemiboldCondensedIt")


def _named_font(doc: pymupdf.Document, name: str) -> int:
    font = doc.get_new_xref()
    widths = " ".join(["500"] * 95)
    doc.update_object(
        font,
        f"<</Type/Font/Subtype/TrueType/BaseFont/{name}/FirstChar 32/LastChar 126"
        f"/Widths[{widths}]/Encoding/WinAnsiEncoding>>",
    )
    return font


def _dense_page() -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    for row in range(48):
        size = (7, 9, 11)[row % 3]
        turned = 90 if row % 7 == 3 else 0
        page.insert_text(
            (40 + (row % 5) * 6, 30 + row * 16), _LINE_TEXT, fontsize=size, rotate=turned
        )
    courier = page.insert_font(fontname="cour")
    page.insert_text((39.5, _LAST_BASELINE), _NO_WIDTH, fontname="cour", fontsize=11)
    page.insert_text((40, _LAST_BASELINE), _LINE_TEXT, fontname="cour", fontsize=11)
    widths = " ".join("0" if code == ord(_NO_WIDTH) else "600" for code in _LISTED)
    doc.xref_set_key(courier, "FirstChar", str(_LISTED.start))
    doc.xref_set_key(courier, "LastChar", str(_LISTED.stop - 1))
    doc.xref_set_key(courier, "Widths", f"[{widths}]")
    return doc.tobytes()


_LINE_TEXT = "Delivery 14 March, invoice 0071, total 1,284.50 EUR"
_LAST_BASELINE = 30 + 48 * 16
_NO_WIDTH = "|"
_LISTED = range(0x20, 0x7F)


def _scanned(raw: dict, box: Rect) -> str:
    inside = []
    for char, _line in _each_letter_in_its_line(raw):
        x, y = _middle_of(char["bbox"])
        if box.x0 <= x <= box.x1 and box.y0 <= y <= box.y1:
            inside.append(char["c"])
    return "".join(inside)


def _each_letter_in_its_line(raw: dict) -> Iterator[tuple[dict, dict]]:
    for block in raw["blocks"]:
        for line in block["lines"]:
            for piece in line["spans"]:
                for char in piece["chars"]:
                    yield char, line


def _middle_of(bbox: Sequence[float]) -> tuple[float, float]:
    x0, y0, x1, y1 = bbox
    return (x0 + x1) / 2, (y0 + y1) / 2


def _boxes_on(raw: dict, chooser: random.Random) -> list[Rect]:
    boxes = [Rect(*line["bbox"]) for block in raw["blocks"] for line in block["lines"]]
    middles = [_middle_of(char["bbox"]) for char, _line in _each_letter_in_its_line(raw)]
    for _ in range(200):
        (xa, ya), (xb, yb) = chooser.sample(middles, 2)
        boxes.append(Rect(min(xa, xb), min(ya, yb), max(xa, xb), max(ya, yb)))
    return boxes


def test_a_boxs_letters_are_those_a_check_of_every_letter_finds(tmp_path):
    path = tmp_path / "dense.pdf"
    path.write_bytes(_dense_page())
    with pymupdf.open(path) as doc:
        raw = doc[0].get_text("rawdict")
    boxes = _boxes_on(raw, random.Random(0))

    with open_pdf(str(path)) as engine:
        read = engine.driver.text_in(0, boxes)

    assert_equal(read, [_scanned(raw, box) for box in boxes], "each box's letters")


def test_two_fonts_whose_names_mupdf_cuts_alike_are_neither_taken_for_the_other(tmp_path):
    doc = pymupdf.open()
    page = doc.new_page()
    fonts = [_named_font(doc, name) for name in _CUT_ALIKE]
    content = doc.get_new_xref()
    doc.update_object(content, "<<>>")
    doc.update_stream(
        content, b"BT /F1 14 Tf 72 700 Td (Upright) Tj ET BT /F2 14 Tf 72 650 Td (Italic) Tj ET"
    )
    doc.xref_set_key(
        page.xref, "Resources", f"<</Font<</F1 {fonts[0]} 0 R/F2 {fonts[1]} 0 R>>>>"
    )
    doc.xref_set_key(page.xref, "Contents", f"{content} 0 R")
    path = tmp_path / "cut.pdf"
    doc.save(path)
    with open_pdf(str(path)) as engine:
        named_by = [(span.font, span.font_object) for span in engine.index()]

    cut = "MyriadProX-SemiboldConde"
    assert_equal(
        named_by, [(cut, None), (cut, None)], "each span's font: its cut name, no object"
    )

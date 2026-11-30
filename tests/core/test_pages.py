from __future__ import annotations

import pymupdf
import pytest

from squidpdf.core import Page, open_pdf
from tests.helpers import assert_at_most, assert_equal

_A4_WIDTH, _A4_HEIGHT = 595.0, 842.0
_SCALE = 2
_INK = 128


@pytest.fixture
def turned(tmp_path) -> str:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 96), "Turned a quarter", fontname="tiro", fontsize=14)
    page.set_rotation(90)
    path = tmp_path / "turned.pdf"
    doc.save(path)
    return str(path)


def test_a_turned_page_stays_unrotated_says_its_turn_and_boxes_its_ink(turned):
    with open_pdf(turned) as engine:
        pages = engine.pages()
        page = pymupdf.Pixmap(engine.page_image(0, _SCALE))
        box = next(iter(engine.index())).bbox
        [png] = engine.box_images(0, _SCALE, [box])
        in_box = pymupdf.Pixmap(png)
    assert_equal(pages, [Page(_A4_WIDTH, _A4_HEIGHT, 90)], "a quarter-turned page")
    expected = (_A4_WIDTH * _SCALE, _A4_HEIGHT * _SCALE)
    assert_equal((page.width, page.height), expected, "pixels of a turned page, unrotated")
    darkest = min(in_box.samples)
    assert_at_most(darkest, _INK - 1, "the darkest channel inside the span box")

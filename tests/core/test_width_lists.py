from __future__ import annotations

from pathlib import Path

import pymupdf
import pytest

from squidpdf.core.pdf.mupdf import open_driver
from tests.conftest import POPPINS, inner_font_of
from tests.helpers import assert_at_most

_TWO_BYTE_CODES = 65536  # the most CIDs a two-byte font can have


def _two_byte_with(path: Path, w: str) -> tuple[str, int]:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_font(fontname="own", fontbuffer=POPPINS.read_bytes())
    page.insert_text((72, 96), "Hello there", fontname="own", fontsize=12)
    [(font_object, *_)] = page.get_fonts()
    doc.xref_set_key(inner_font_of(doc, font_object), "W", w)
    doc.save(path)
    return str(path), font_object


def test_a_run_past_every_code_a_font_can_have_stops_there(tmp_path):
    path, font_object = _two_byte_with(tmp_path / "run.pdf", "[0 4000000000 500]")

    widths = open_driver(path).listed_widths(font_object)

    if widths is None:
        pytest.fail("the long run was read as no list")
    assert_at_most(len(widths), _TWO_BYTE_CODES, "letters read from one long run")

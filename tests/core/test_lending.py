from __future__ import annotations

from dataclasses import dataclass
from functools import partial
from typing import Any, cast

import pymupdf

from squidpdf.core import FontSources, open_pdf
from squidpdf.core.fonts.google_files import GoogleFile
from squidpdf.core.pdf.driver import PdfDriver
from squidpdf.core.pdf.mupdf import open_driver
from squidpdf.core.types import PageFont
from tests.conftest import POPPINS
from tests.helpers import assert_equal, assert_in

_SIZE = 14.0

_TEXTS = ("Hello there", "Yearly quiz", "Hello Jim, three")


def _copy_per_page(path: str) -> str:
    joined = pymupdf.open()
    for text in _TEXTS:
        single = pymupdf.open()
        page = single.new_page()
        page.insert_font(fontname="own", fontbuffer=pymupdf.Font("tiro").buffer)
        page.insert_text((72, 96), text, fontname="own", fontsize=_SIZE)
        single.subset_fonts(verbose=False)
        joined.insert_pdf(pymupdf.open("pdf", single.tobytes()))
    joined.save(path)
    return path


@dataclass(frozen=True, slots=True, eq=False)
class _NotingDriver:
    driver: PdfDriver
    read_out: list[int]
    listed: list[int]

    def font_bytes(self, font_object: int) -> bytes:
        self.read_out.append(font_object)
        return self.driver.font_bytes(font_object)

    def fonts(self, page: int) -> list[PageFont]:
        self.listed.append(page)
        return self.driver.fonts(page)

    def __getattr__(self, name: str) -> Any:
        return getattr(self.driver, name)


def _noting_driver(path: str, *, read_out: list[int], listed: list[int]) -> PdfDriver:
    noting = _NotingDriver(open_driver(path), read_out=read_out, listed=listed)
    # A PdfDriver through __getattr__, which mypy reads and ty doesn't yet.
    return cast(PdfDriver, noting)


def _copies(path: str) -> list[int]:
    doc = pymupdf.open(path)
    return [
        font_object
        for number in range(doc.page_count)
        for font_object, *_ in doc[number].get_fonts()
    ]


def test_a_copy_a_line_doesnt_need_is_never_opened(tmp_path):
    path = _copy_per_page(str(tmp_path / "copies.pdf"))
    first, second, third = _copies(path)
    read_out: list[int] = []
    listed: list[int] = []
    noting = partial(_noting_driver, read_out=read_out, listed=listed)

    with open_pdf(path, driver_factory=noting) as engine:
        span = next(span for span in engine.index() if span.page == 0)
        read_out.clear()
        listed.clear()
        own_only = engine.fit.plan_for(span, "Hello other").missing
        after_own = (list(read_out), list(listed))
        borrowed = engine.fit.plan_for(span, "Yearly Hello").missing
        after_borrowing = (list(read_out), list(listed))
        widths = engine.widths(span)

    assert_equal(own_only, [], "letters page 0's copy lacks for its own words")
    looked_at = "copies read out, and pages listed"
    assert_equal(after_own, ([first], [0]), looked_at)
    assert_equal(borrowed, [], "letters no copy draws")
    assert_equal(after_borrowing, ([first, second], [0, 1]), looked_at)
    assert_in("J", widths, "letters the browser is told the pool draws")
    assert_in(third, read_out, "copies read out once the whole pool is asked for")


def test_the_users_copy_lends_before_googles_so_google_is_never_asked(poppins_subset):
    asked: list[GoogleFile] = []

    def fetch(file: GoogleFile) -> bytes:
        asked.append(file)
        return POPPINS.read_bytes()

    sources = FontSources(google=fetch, attached={"Poppins-Regular": POPPINS.read_bytes()})
    with open_pdf(poppins_subset, sources=sources) as engine:
        span = next(iter(engine.index()))
        missing = engine.fit.plan_for(span, "Yearly Hello").missing

    assert_equal(missing, [], "letters no copy draws")
    assert_equal(asked, [], "files asked of Google")

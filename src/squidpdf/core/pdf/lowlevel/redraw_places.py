"""A redraw added at the page's end reads last: to copy and paste, a screen reader, a search.

So before text is erased, the page's content gets a mark after each text object that drew
it, and the redraw goes there instead, where the original words were read.
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field

import pymupdf

from squidpdf.core.pdf.lowlevel.lexing import lexer_of, tokens_in
from squidpdf.core.pdf.lowlevel.objects import pdf_of
from squidpdf.core.pdf.lowlevel.pages import as_pymupdf_rect, to_pdf_matrix, unturned
from squidpdf.core.types import Rect

# A marked-content point (`MP`), which draws nothing and every reader skips.
_MARK = "/{name} MP"
_MARKS = re.compile(rb"/Redraw\d+ MP")
_MARK_NAME = re.compile(rb"/Redraw\d+")
_INLINE_IMAGE_END = re.compile(rb"EI(?=[\x00-\x20</]|\Z)")
_MATRIX_NUMBERS = 6
# A text object's settings outlast its ET: a redraw at its mark sets each back as a page starts.
_TEXT_SETTINGS_AT_START = b"100 Tz 0 Tc 0 Tw 0 Ts 0 Tr"
# MuPDF tests a point in single precision: so compared, a middle lands in the boxes it would.
_SINGLE_PRECISION_POINT = struct.Struct("2f")
_SINGLE_PRECISION_BOX = struct.Struct("4f")

type _Edges = tuple[float, float, float, float]  # x0, y0, x1, y1, in PDF space


@dataclass(frozen=True, slots=True)
class RedrawPlace:
    name: str
    box: Rect  # the erased box, on the page, that a redraw starting inside it belongs to


@dataclass(frozen=True, slots=True, eq=False)
class RedrawPlaces:
    doc: pymupdf.Document

    def mark(self, page: int, boxes: dict[str, Rect]) -> list[RedrawPlace]:
        """`boxes` by the name each mark takes; a box no text object draws in gets none."""
        mu = pymupdf.mupdf
        pdf = pdf_of(self.doc)
        in_pdf = to_pdf_matrix(self.doc, page)
        # A mark reaches the filter's output only as content run through it: each a stream.
        streams = {name: _stream_of(pdf, _MARK.format(name=name)) for name in boxes}
        marks = _Marks(
            unmarked={
                name: _edges_of(as_pymupdf_rect(box) * in_pdf) for name, box in boxes.items()
            },
            streams=streams,
        )
        options = mu.PdfFilterOptions()
        options.recurse = 0
        options.instance_forms = 0
        options.ascii = 1
        options.no_update = 0
        factory = _marking_factory(_marking_filter(marks))
        options.add_factory(factory.internal())
        try:
            with unturned(self.doc, page) as pdf_page:
                mu.pdf_filter_page_contents(pdf, pdf_page, options)
        finally:
            for stream in streams.values():
                mu.pdf_delete_object(pdf, mu.pdf_to_num(stream))
        return [RedrawPlace(name, box=boxes[name]) for name in sorted(marks.marked)]

    def back_to_page(self, page: int) -> dict[str, bytes]:
        """By each mark's name, what undoes the transform the page set before it."""
        streams = [self.doc.xref_stream(xref) for xref in self.doc[page].get_contents()]
        at_marks = _transforms_at_marks(b"\n".join(streams))
        return {name: _written(~transform) for name, transform in at_marks.items()}

    def put(
        self, page: int, place: RedrawPlace, drawing: bytes, *, back_to_page: bytes
    ) -> None:
        """Before its mark, which stays for the next redraw there; `back_to_page` is its own."""
        mark = _MARK.format(name=place.name).encode()
        for xref in self.doc[page].get_contents():
            written = self.doc.xref_stream(xref)
            if mark not in written:
                continue
            # A redraw is written in page space: what the page set before the mark is undone.
            undone = b"q " + back_to_page + b" cm " + _TEXT_SETTINGS_AT_START + b"\n"
            placed = undone + drawing + b"\nQ " + mark
            self.doc.update_stream(xref, written.replace(mark, placed, 1))
            return

    def unmark(self, page: int) -> None:
        for xref in self.doc[page].get_contents():
            written = self.doc.xref_stream(xref)
            if _MARKS.search(written):
                self.doc.update_stream(xref, _MARKS.sub(b"", written))


def mark_name(number: int) -> str:
    return f"Redraw{number}"


def _written(matrix: pymupdf.Matrix) -> bytes:
    values = (matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f)
    return " ".join(format(value, ".10g") for value in values).encode()


@dataclass(slots=True)
class _Marks:
    unmarked: dict[str, _Edges]  # the boxes no text object has drawn in yet
    streams: dict[str, pymupdf.mupdf.PdfObj] = field(repr=False)
    drew_in: set[str] = field(default_factory=set)  # the boxes the text object so far drew in
    marked: set[str] = field(default_factory=set)

    def note(self, letter: pymupdf.mupdf.fz_rect) -> None:
        """Plain numbers, not PyMuPDF's own test: it runs for each letter and each box."""
        # By its middle: a letter's box reaches into the lines above and below.
        middle = ((letter.x0 + letter.x1) / 2, (letter.y0 + letter.y1) / 2)
        x, y = _SINGLE_PRECISION_POINT.unpack(_SINGLE_PRECISION_POINT.pack(*middle))
        for name, (x0, y0, x1, y1) in self.unmarked.items():
            if x0 <= x < x1 and y0 <= y < y1:
                self.drew_in.add(name)

    def ended(self) -> list[pymupdf.mupdf.PdfObj]:
        """The marks the text object just ended takes: one per box, after its first."""
        names = sorted(self.drew_in)
        self.marked |= self.drew_in
        for name in names:
            del self.unmarked[name]
        self.drew_in = set()
        return [self.streams[name] for name in names]


def _marking_filter(marks: _Marks) -> pymupdf.mupdf.PdfSanitizeFilterOptions2:
    """MuPDF's own sanitizing filter, dropping nothing, marking the text objects in a box."""
    mu = pymupdf.mupdf

    class Marking(pymupdf.mupdf.PdfSanitizeFilterOptions2):
        def __init__(self) -> None:
            super().__init__()
            self.use_virtual_text_filter()
            self.use_virtual_after_text_object()

        def text_filter(
            self,
            _ctx: object,
            _ucs: object,
            _ucslen: int,
            trm: object,
            ctm: object,
            bbox: object,
            *_rest: object,
        ) -> int:
            # Every box marked: nothing a later letter draws in is left to learn.
            if marks.unmarked:
                marks.note(mu.ll_fz_transform_rect(bbox, mu.ll_fz_concat(trm, ctm)))
            return 0

        def after_text_object(
            self, _ctx: object, pdf: object, chain: object, _ctm: object
        ) -> None:
            for stream in marks.ended():
                mu.ll_pdf_process_raw_contents(chain, pdf, stream.m_internal, None)

    return Marking()


def _marking_factory(
    marking: pymupdf.mupdf.PdfSanitizeFilterOptions2,
) -> pymupdf.mupdf.PdfFilterFactory2:
    """As PyMuPDF makes its own: what MuPDF calls for a filter hands back ours."""
    mu = pymupdf.mupdf

    class Factory(pymupdf.mupdf.PdfFilterFactory2):
        def __init__(self) -> None:
            super().__init__()
            self.use_virtual_filter()

        def filter(  # noqa: PLR0917 (MuPDF's callback)
            self,
            _ctx: object,
            doc: object,
            chain: object,
            struct_parents: int,
            transform: object,
            options: object,
        ) -> object:
            return mu.ll_pdf_new_sanitize_filter(
                doc, chain, struct_parents, transform, options, marking.internal()
            )

    return Factory()


def _stream_of(pdf: pymupdf.mupdf.PdfDocument, content: str) -> pymupdf.mupdf.PdfObj:
    mu = pymupdf.mupdf
    return mu.pdf_add_stream(
        pdf, mu.fz_new_buffer_from_copied_data(content.encode()), mu.PdfObj(), 0
    )


def _edges_of(box: pymupdf.Rect) -> _Edges:
    in_single_precision = _SINGLE_PRECISION_BOX.pack(box.x0, box.y0, box.x1, box.y1)
    return _SINGLE_PRECISION_BOX.unpack(in_single_precision)


def _transforms_at_marks(written: bytes) -> dict[str, pymupdf.Matrix]:
    """Read, not the filter's: it writes a `cm` only before what draws, never before a mark."""
    mu = pymupdf.mupdf
    reader, lexbuf = lexer_of(written)
    state = _GraphicsStack()
    at_marks: dict[str, pymupdf.Matrix] = {}
    last_name = b""
    for start, token in tokens_in(reader, lexbuf):
        word = written[start : mu.fz_tell(reader)].strip()
        if token in {mu.PDF_TOK_INT, mu.PDF_TOK_REAL}:
            state.take(float(word))
            continue
        if token == mu.PDF_TOK_NAME:
            last_name = word
        if token != mu.PDF_TOK_KEYWORD:
            continue
        # An inline image's data isn't content: past it, at its EI.
        if word == b"ID":
            end = _INLINE_IMAGE_END.search(written, mu.fz_tell(reader))
            mu.fz_seek(reader, len(written) if end is None else end.end(), 0)
        if word == b"MP" and _MARK_NAME.fullmatch(last_name):
            at_marks[last_name.removeprefix(b"/").decode()] = state.transform
        state.read(word)
    return at_marks


def _page_space() -> pymupdf.Matrix:
    # Not `pymupdf.Matrix()`, which is all zeros.
    return pymupdf.Matrix(1, 0, 0, 1, 0, 0)


@dataclass(slots=True)
class _GraphicsStack:
    transform: pymupdf.Matrix = field(default_factory=_page_space)
    saved: list[pymupdf.Matrix] = field(default_factory=list)
    numbers: list[float] = field(default_factory=list)

    def take(self, number: float) -> None:
        self.numbers.append(number)

    def read(self, operator: bytes) -> None:
        if operator == b"q":
            self.saved.append(self.transform)
        if operator == b"Q" and self.saved:
            self.transform = self.saved.pop()
        if operator == b"cm" and len(self.numbers) >= _MATRIX_NUMBERS:
            self.transform = pymupdf.Matrix(*self.numbers[-_MATRIX_NUMBERS:]) * self.transform
        self.numbers = []
